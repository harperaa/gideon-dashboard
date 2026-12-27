// @vitest-environment jsdom
import fs from "node:fs/promises"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { unmaskYaml } from "@/lib/server/mask"

// Secrets in gideon.yaml never reach the browser, and no save from the browser can
// change or erase them.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/settings",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

const SECRET = "EXAMPLE-SECRET"
const REDACTED = "<redacted>"

/** Every secret setting: its path, the variable of the env fixture, a fake literal. */
const SECRETS = [
  { path: ["gideon-cloud", "auth-token"], env: "GIDEON_CLOUD_AUTH_TOKEN", literal: `${SECRET}-1` },
  { path: ["mcp-deploy", "auth-token"], env: "GIDEON_MCP_DEPLOY_AUTH_TOKEN", literal: `${SECRET}-2` },
  { path: ["analyst", "apiKey"], env: "GIDEON_ANALYST_API_KEY", literal: `${SECRET}-3` },
  { path: ["analyst", "chat", "bearerToken"], env: "GIDEON_ANALYST_TOKEN", literal: `${SECRET}-4` },
  { path: ["detonation", "api", "bearerToken"], env: "GIDEON_DETONATION_TOKEN", literal: `${SECRET}-5` },
  { path: ["tracings", "liveEvents", "bearerToken"], env: "GIDEON_LIVE_EVENTS_TOKEN", literal: `${SECRET}-6` },
  { path: ["tracings", "rabbit-mq", "uri"], env: "GIDEON_RABBITMQ_URI", literal: `amqp://user:${SECRET}-7@queue.example.com:5672/` },
  // Not in gideon's reference: found by key name, or by the URL's userinfo or query.
  { path: ["future", "webhookPassword"], env: "GIDEON_WEBHOOK_PASSWORD", literal: `${SECRET}-8` },
  { path: ["future", "endpoint"], env: "GIDEON_ENDPOINT", literal: `https://user:${SECRET}-9@api.example.com/` },
  { path: ["future", "callback"], env: "GIDEON_CALLBACK", literal: `https://api.example.com/?api_key=${SECRET}-10` },
]

const fixture = (value: (s: (typeof SECRETS)[number]) => string) => {
  const v = (i: number) => JSON.stringify(value(SECRETS[i]))
  return `# Core settings of the example host
core:
  logging:
    debug: false
    logsPath: ./logs # relative to the root
  tracings:
    rabbit-mq:
      enabled: true
      uri: ${v(6)} # queue
    # Live event stream
    liveEvents:
      enabled: false
      bearerToken: ${v(5)}
  prometheus:
    enabled: false
    path: "/metrics"
    port: ":2112"
  gideon-cloud:
    enabled: false
    auth-token: ${v(0)}
  mcp-deploy:
    auth-token: ${v(1)}
  analyst:
    host: "https://model.example.com/v1"
    apiKey: ${v(2)}
    maxResponseTokens: 2048
    chat:
      bearerToken: ${v(3)}
  detonation:
    api:
      bearerToken: ${v(4)}
  future:
    webhookPassword: ${v(7)}
    endpoint: ${v(8)}
    callback: ${v(9)}
    unknown: kept
extra-top-level: kept
`
}
const LITERAL = fixture((s) => s.literal)
const ENV = fixture((s) => `\${${s.env}}`)

type Tree = Record<string, unknown>
type Core = { core: Tree & { logging: Tree; tracings: Tree & { "rabbit-mq": Tree } } } & Tree
interface Body {
  config: Core
  raw: string
  error?: string
}

const at = (root: unknown, keys: string[]) => keys.reduce<unknown>((v, k) => (v as Tree | undefined)?.[k], root)
function put(root: Tree, keys: string[], value: unknown) {
  const parent = at(root, keys.slice(0, -1)) as Tree
  if (value === undefined) delete parent[keys.at(-1)!]
  else parent[keys.at(-1)!] = value
}

let dir: string
let file: string
let route: typeof import("@/app/api/config/core/route")

beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "core-secrets-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
beforeEach(async () => {
  file = path.join(dir, "gideon.yaml")
  vi.resetModules()
  vi.stubEnv("GIDEON_CORE_CONFIG", file)
  route = await import("@/app/api/config/core/route")
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function get(yaml: string) {
  await fs.writeFile(file, yaml)
  const res = await route.GET()
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) as Body }
}

async function save(body: unknown) {
  const req = new Request("http://localhost/api/config/core", {
    method: "PUT",
    headers: { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const res = await route.PUT(req as Parameters<typeof route.PUT>[0])
  const text = await res.text()
  const disk = await fs.readFile(file, "utf8")
  return {
    status: res.status,
    text,
    disk,
    get saved() {
      return YAML.parse(disk) as Core
    },
  }
}

function expectSecretsKept(saved: Core, before = LITERAL) {
  const original = YAML.parse(before)
  // The last two are secrets only by their literal URL; a reference there is an ordinary setting.
  const secrets = before === ENV ? SECRETS.slice(0, 8) : SECRETS
  for (const s of secrets) expect(at(saved.core, s.path), s.path.join(".")).toBe(at(original.core, s.path))
}

describe("GET /api/config/core", () => {
  it("never contains a literal secret, only that it is set", async () => {
    const { text, body } = await get(LITERAL)
    expect(text).not.toContain(SECRET)
    for (const s of SECRETS) {
      expect(at(body.config.core, s.path), s.path.join(".")).toEqual({ set: true, source: "literal" })
      expect(at(YAML.parse(body.raw).core, s.path)).toBe(REDACTED)
    }
  })

  it("names the variable of a ${VAR} reference and leaves the text alone, except for masks", async () => {
    const { body } = await get(ENV)
    expect(unmaskYaml(body.raw)).toBe(ENV)
    for (const s of SECRETS.slice(0, 8)) expect(at(body.config.core, s.path)).toEqual({ set: true, source: "env", var: s.env })
  })

  it("reports empty and missing secrets as not set", async () => {
    const { body } = await get("core:\n  gideon-cloud:\n    auth-token: \"\"\n  mcp-deploy:\n    enabled: false\n  analyst:\n    apiKey:\n")
    expect(at(body.config.core, ["gideon-cloud", "auth-token"])).toEqual({ set: false })
    expect(at(body.config.core, ["mcp-deploy", "auth-token"])).toEqual({ set: false })
    expect(at(body.config.core, ["analyst", "apiKey"])).toEqual({ set: false })
    expect(at(body.config.core, ["tracings", "rabbit-mq", "uri"])).toEqual({ set: false })
  })

  it("keeps comments and ordinary settings", async () => {
    const { body } = await get(LITERAL)
    for (const c of ["# Core settings of the example host", "# relative to the root", "# queue", "# Live event stream"]) {
      expect(body.raw).toContain(c)
    }
    expect(at(body.config.core, ["analyst", "maxResponseTokens"])).toBe(2048)
    expect(at(body.config.core, ["analyst", "host"])).toMatch(/^‹0\w{9}›https:\/\/model\.example\.com$/)
  })

  it.each([
    ["a default inside a reference", `core:\n  analyst:\n    apiKey: "\${KEY:-${SECRET}-1}"\n`],
    ["an unquoted number", "core:\n  future:\n    password: 1234567890123\n", "1234567890123"],
    ["a list", `core:\n  future:\n    tokens:\n      - ${SECRET}-1\n`],
    ["a block scalar", `core:\n  analyst:\n    apiKey: |\n      ${SECRET}-1\n`],
    ["an anchor under another key", `shared: &s ${SECRET}-1\nother: *s\ncore:\n  analyst:\n    apiKey: *s\n`],
    ["an aliased section", `shared: &s\n  apiKey: ${SECRET}-1\ncore:\n  analyst: *s\n`],
    ["a commented-out setting", `core:\n  analyst:\n    # apiKey: ${SECRET}-1\n    apiKey: ""\n`],
    ["a comment repeating the value", `core:\n  analyst:\n    apiKey: ${SECRET}-1 # was ${SECRET}-1\n`],
    ["a URL in a comment", `# amqp://user:${SECRET}-1@queue.example.com/\ncore: {}\n`],
  ])("hides a secret written as %s", async (_, yaml, needle = SECRET) => {
    const { status, text } = await get(yaml)
    expect(status).toBe(200)
    expect(text).not.toContain(needle)
  })

  it("does not quote a broken file in the error, nor overwrite it", async () => {
    const broken = `core:\n  analyst:\n    apiKey: "${SECRET}-1\n  x: [\n`
    const { status, text } = await get(broken)
    expect(status).toBe(500)
    expect(text).not.toContain(SECRET)
    const r = await save({ raw: "core: {}\n" })
    expect(r.status).toBe(400)
    expect(r.text).not.toContain(SECRET)
    expect(r.disk).toBe(broken)
  })
})

describe("PUT /api/config/core", () => {
  const SUBMITTED: [string, unknown][] = [
    ["the placeholder", REDACTED],
    ["a status object", { set: true, source: "literal" }],
    ["a not-set status", { set: false }],
    ["nothing", undefined],
    ["an empty value", ""],
    ["a changed value", "EXAMPLE-CHANGED"],
  ]

  describe.each([
    ["literal", LITERAL],
    ["${VAR}", ENV],
  ])("with %s secrets on disk", (_, before) => {
    it.each(SUBMITTED)("form save with %s keeps them", async (_, value) => {
      const { body } = await get(before)
      for (const s of SECRETS) put(body.config.core, s.path, value)
      body.config.core.logging.debug = true
      const r = await save({ config: body.config })
      expect(r.status).toBe(200)
      expect(r.text).not.toContain(SECRET)
      expectSecretsKept(r.saved, before)
      expect(r.saved.core.logging.debug).toBe(true)
      expect(at(r.saved.core, ["future", "unknown"])).toBe("kept")
      expect(r.saved["extra-top-level"]).toBe("kept")
    })

    it.each(SUBMITTED)("raw save with %s keeps them", async (_, value) => {
      const { body } = await get(before)
      const doc = YAML.parseDocument(body.raw)
      for (const s of SECRETS) {
        if (value === undefined) doc.deleteIn(["core", ...s.path])
        else doc.setIn(["core", ...s.path], doc.createNode(value))
      }
      doc.setIn(["core", "logging", "debug"], true)
      const r = await save({ raw: doc.toString() })
      expect(r.status).toBe(200)
      expect(r.text).not.toContain(SECRET)
      expectSecretsKept(r.saved, before)
      expect(r.saved.core.logging.debug).toBe(true)
      expect(r.saved["extra-top-level"]).toBe("kept")
      expect(r.disk).toContain("# Live event stream")
    })
  })

  it("writes the same file back when the redacted text is saved unchanged", async () => {
    const yaml = LITERAL.replace("    enabled: false\n    auth-token", `    # auth-token: ${SECRET}-old\n    enabled: false\n    auth-token`)
    const { body } = await get(yaml)
    expect(body.raw).not.toContain(SECRET)
    const r = await save({ raw: body.raw })
    expect(YAML.parse(r.disk)).toEqual(YAML.parse(yaml))
    expect(r.disk).toContain(`# auth-token: ${SECRET}-old`)
    expect(r.disk).not.toContain(REDACTED)
  })

  it("keeps secrets when whole sections are removed or emptied", async () => {
    await get(LITERAL)
    for (const raw of ["", "core:\n", "core:\n  analyst:\n  logging:\n    debug: true\n"]) {
      await fs.writeFile(file, LITERAL)
      const r = await save({ raw })
      expect(r.status).toBe(200)
      expectSecretsKept(r.saved)
    }
  })

  it("does not add a secret, placeholder or status that is not on disk", async () => {
    await get("core:\n  analyst:\n    host: https://model.example.com/v1\n")
    for (const value of ["EXAMPLE-NEW", REDACTED, { set: false }]) {
      const config = { core: { analyst: { host: "https://user:EXAMPLE-NEW@model.example.com/v1", apiKey: value } } }
      for (const body of [{ config }, { raw: YAML.stringify(config) }]) {
        const r = await save(body)
        expect(r.status).toBe(200)
        expect(at(r.saved.core, ["analyst"])).toEqual({ host: "https://model.example.com/v1" })
      }
    }
  })

  it("never moves a list secret to another entry", async () => {
    const yaml = `core:\n  sinks:\n    - host: a.example.com\n      token: ${SECRET}-1\n    - host: b.example.com\n      token: ${SECRET}-2\n`
    const { body } = await get(yaml)
    const doc = YAML.parseDocument(body.raw)
    doc.deleteIn(["core", "sinks", 0])
    const r = await save({ raw: doc.toString() })
    expect(r.saved).toEqual(YAML.parse(yaml))
  })

  it("keeps aliased secrets in both kinds of save", async () => {
    const yaml = `shared: &s ${SECRET}-1\ncore:\n  analyst:\n    apiKey: *s\n`
    for (const kind of ["raw", "config"] as const) {
      const { body } = await get(yaml)
      const r = await save({ [kind]: body[kind] })
      expect(r.status).toBe(200)
      expect(r.saved.shared).toBe(`${SECRET}-1`)
      expect(at(r.saved.core, ["analyst", "apiKey"])).toBe(`${SECRET}-1`)
    }
  })
})

describe("settings page", () => {
  async function renderPage(yaml: string) {
    await fs.writeFile(file, yaml)
    const sent: string[] = []
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!String(url).startsWith("/api/config/core")) return new Response("{}", { status: 503 })
      if (init?.method !== "PUT") return route.GET()
      sent.push(String(init.body))
      const headers = { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" }
      return route.PUT(new Request("http://localhost/api/config/core", { ...init, headers }) as Parameters<typeof route.PUT>[0])
    })
    const { default: SettingsPage } = await import("@/app/settings/page")
    // Imported after resetModules, so page and providers share the same contexts.
    const { SidebarProvider } = await import("@/components/ui/sidebar")
    const { TooltipProvider } = await import("@/components/ui/tooltip")
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    const { container } = render(
      <TooltipProvider>
        <SidebarProvider>
          <SettingsPage />
        </SidebarProvider>
      </TooltipProvider>,
    )
    await screen.findByText("Connection URI")
    return { container, sent }
  }

  /** Text of the field with this YAML key; fails when it holds an input. */
  function statusLine(key: string) {
    const field = screen.getByText(key, { selector: "code" }).parentElement!.parentElement!
    expect(field.querySelector("input, textarea, button")).toBeNull()
    return field.textContent
  }
  const input = (key: string) =>
    screen.getByText(key, { selector: "code" }).parentElement!.parentElement!.querySelector("input") as HTMLInputElement
  const saveButton = () => screen.getAllByRole("button", { name: "Save" })[0]

  it.each([
    ["both variables", `ABUSEIPDB_API_KEY=${SECRET}-11\nexport GREYNOISE_API_KEY="${SECRET}-12"\n`, true, true],
    ["one empty variable", `ABUSEIPDB_API_KEY=${SECRET}-11\nGREYNOISE_API_KEY=""\n# GREYNOISE_API_KEY=${SECRET}-12\n`, true, false],
    ["no variable", "OTHER=1\n", false, false],
    ["no env file", null, null, null],
  ])("shows only whether the env-only keys are defined: %s", async (_, env, abuse, grey) => {
    const envFile = path.join(dir, "gideon.env")
    if (env === null) await fs.rm(envFile, { force: true })
    else await fs.writeFile(envFile, env)
    vi.stubEnv("GIDEON_ENV_FILE", envFile)
    vi.resetModules()
    route = await import("@/app/api/config/core/route")

    const { text, body } = await get("core: {}\n")
    expect(text).not.toContain(SECRET)
    expect((body as unknown as { envKeys: unknown }).envKeys).toEqual(
      env === null ? null : { ABUSEIPDB_API_KEY: abuse, GREYNOISE_API_KEY: grey },
    )
    const { container } = await renderPage("core: {}\n")
    const expected = (name: string, on: boolean | null) =>
      on === null ? "Configured on the server" : on ? `Set via env \${${name}}` : "Not set"
    expect(statusLine("ABUSEIPDB_API_KEY")).toContain(expected("ABUSEIPDB_API_KEY", abuse))
    expect(statusLine("GREYNOISE_API_KEY")).toContain(expected("GREYNOISE_API_KEY", grey))
    expect(container.innerHTML).not.toContain(SECRET)
  })

  it("enables a feature, edits and clears its settings, and keeps everything else", async () => {
    const { sent } = await renderPage(LITERAL)
    expect(screen.queryByText("artifacts.queueSize")).toBeNull()
    fireEvent.click(screen.getByText("artifacts.enabled", { selector: "code" }))
    fireEvent.click(screen.getByText("analyst.enabled", { selector: "code" }))
    fireEvent.change(input("artifacts.queueSize"), { target: { value: "128" } })
    fireEvent.change(input("analyst.maxResponseTokens"), { target: { value: "" } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent).toHaveLength(1))
    await waitFor(async () => expect(YAML.parse(await fs.readFile(file, "utf8")).core.artifacts).toEqual({ enabled: true, queueSize: 128 }))
    const saved = YAML.parse(await fs.readFile(file, "utf8")) as Core
    expect(at(saved.core, ["analyst", "enabled"])).toBe(true)
    expect(at(saved.core, ["analyst"])).not.toHaveProperty("maxResponseTokens")
    expect(at(saved.core, ["future", "unknown"])).toBe("kept")
    expect(saved["extra-top-level"]).toBe("kept")
    expectSecretsKept(saved)
    expect(sent.join()).not.toContain(SECRET)
  })

  it("does not send a value that is out of range or a URL with credentials", async () => {
    const { sent } = await renderPage("core:\n  analyst:\n    enabled: true\n")
    fireEvent.change(input("analyst.maxPromptBytes"), { target: { value: "1000" } })
    expect(screen.getByText(/from 1024 to 262144/)).toBeTruthy()
    fireEvent.click(saveButton())
    fireEvent.change(input("analyst.maxPromptBytes"), { target: { value: "2048" } })
    fireEvent.change(input("analyst.host"), { target: { value: "https://user:pass@model.example.com/v1" } })
    expect(screen.getByText(/must not contain credentials/)).toBeTruthy()
    fireEvent.click(saveButton())
    expect(sent).toEqual([])
    fireEvent.change(input("analyst.host"), { target: { value: "https://model.example.com/v1" } })
    fireEvent.click(saveButton())
    await waitFor(async () => expect(YAML.parse(await fs.readFile(file, "utf8")).core.analyst.host).toBe("https://model.example.com/v1"))
    expect(sent).toHaveLength(1)
  })

  it("shows a hidden setting as a status, not as an input", async () => {
    await renderPage(`core:\n  analyst:\n    enabled: true\n    host: "https://user:${SECRET}-1@model.example.com/v1"\n`)
    expect(statusLine("analyst.host")).toContain("Set in config file (hidden)")
  })

  it.each([
    ["a literal", LITERAL, "Set in config file (hidden)"],
    ["a reference", ENV, "Set via env ${GIDEON_RABBITMQ_URI}"],
    ["no value", "core: {}\n", "Not set"],
  ])("shows a read-only status for %s", async (_, yaml, text) => {
    const { container } = await renderPage(yaml)
    expect(statusLine("uri")).toContain(text)
    expect(statusLine("uri")).toMatch(/env file on the server/)
    // The other secrets of gideon's reference, each with its own variable.
    for (const s of SECRETS.slice(0, 6)) {
      const line = statusLine(s.path.join("."))
      expect(line).toContain(text.replace("GIDEON_RABBITMQ_URI", s.env))
    }
    expect(container.querySelector('input[type="password"]')).toBeNull()
    expect(container.innerHTML).not.toContain(SECRET)
    for (const input of container.querySelectorAll("input")) expect(input.value).not.toContain(SECRET)
  })

  it("saves another setting without touching the secrets", async () => {
    const { container, sent } = await renderPage(LITERAL)
    fireEvent.change(screen.getByPlaceholderText("…ogs"), { target: { value: "./other" } })
    // The first one is the page's; the identifiers card has its own.
    fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0])
    await waitFor(async () => expect(YAML.parse(await fs.readFile(file, "utf8")).core.logging.logsPath).toBe("./other"))
    expectSecretsKept(YAML.parse(await fs.readFile(file, "utf8")))
    expect(sent.join()).not.toContain(SECRET)
    expect(container.innerHTML).not.toContain(SECRET)
  })
})
