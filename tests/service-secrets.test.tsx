// @vitest-environment jsdom
import fs from "node:fs/promises"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { shown } from "@/lib/mask"
import { unmaskTree, unmaskYaml } from "@/lib/server/mask"

// Secrets in service files never reach the browser, no save from the browser can change
// or erase them, and a new service can only reference them.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/services/llm.yaml",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

const SECRET = "EXAMPLE-SECRET"
const REDACTED = "<redacted>"
const FILE = "llm.yaml"
const LITERAL_KEY = { set: true, source: "literal" }

const fixture = (key: string, host: string, token: string) => `# Example decoy
apiVersion: v1
protocol: ssh
address: ":2222" # listener
description: SSH decoy
passwordRegex: ^(root|admin)$
commands:
  # Bait: shown to attackers, not a secret
  - regex: ^cat db.conf$
    handler: "mysql://root:EXAMPLE-BAIT@db.example.com/ password=EXAMPLE-BAIT"
  - regex: ^(.+)$
    plugin: LLMHoneypot
plugin:
  llmProvider: openai
  llmModel: example-model
  host: ${JSON.stringify(host)}
  openAISecretKey: ${JSON.stringify(key)} # key
  prompt: "Pretend that https://user:EXAMPLE-BAIT@git.example.com exists."
  futureToken: ${JSON.stringify(token)}
unknownSetting: kept
`
const LITERAL = fixture(`${SECRET}-1`, `https://user:${SECRET}-2@llm.example.com/v1`, `${SECRET}-3`)
const ENV = fixture("${EXAMPLE_API_KEY}", "https://llm.example.com/v1", "${EXAMPLE_TOKEN}")

type Tree = Record<string, unknown>
type Service = Tree & { plugin: Tree }
interface Body {
  config: Service | null
  raw: string
  error?: string
}

let dir: string
let services: string
let list: typeof import("@/app/api/config/services/route")
let one: typeof import("@/app/api/config/services/[file]/route")

beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "service-secrets-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))

async function setup(env: Record<string, string> = {}) {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  services = path.join(d, "services")
  await fs.mkdir(services)
  vi.resetModules()
  vi.stubEnv("GIDEON_SERVICES_DIR", services)
  vi.stubEnv("DASHBOARD_DATA_DIR", d)
  vi.stubEnv("GIDEON_ENV_FILE", undefined)
  vi.stubEnv("GIDEON_LLM_KEY_VAR", undefined)
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v === "ENV" ? path.join(d, ".env") : v)
  list = await import("@/app/api/config/services/route")
  one = await import("@/app/api/config/services/[file]/route")
}
beforeEach(() => setup())
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const ctx = (file = FILE) => ({ params: Promise.resolve({ file }) })
const headers = { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" }
const request = (method: string, body: unknown) =>
  new Request("http://localhost/api/config/services", { method, headers, body: JSON.stringify(body) }) as Parameters<typeof one.PUT>[0]
const onDisk = (file = FILE) => fs.readFile(path.join(services, file), "utf8")

async function get(yaml: string) {
  await fs.writeFile(path.join(services, FILE), yaml)
  const res = await one.GET(request("PUT", {}), ctx())
  const text = await res.text()
  const all = await (await list.GET()).text()
  return { text, all, body: JSON.parse(text) as Body, listed: (JSON.parse(all) as { services: Body[] }).services[0] }
}
async function save(body: unknown) {
  const res = await one.PUT(request("PUT", body), ctx())
  return { status: res.status, text: await res.text(), disk: await onDisk() }
}
async function create(file: string, body: Tree) {
  const res = await list.POST(request("POST", { file, ...body }))
  const disk = await onDisk(file).catch(() => null)
  return { status: res.status, error: ((await res.json()) as { error?: string }).error, disk }
}

describe("GET services", () => {
  it("never contains a literal secret, in the list or in one service", async () => {
    const { text, all, body, listed } = await get(LITERAL)
    expect(text).not.toContain(SECRET)
    expect(all).not.toContain(SECRET)
    for (const c of [body.config!, listed.config!]) {
      expect(c.plugin).toMatchObject({ openAISecretKey: LITERAL_KEY, host: LITERAL_KEY, futureToken: LITERAL_KEY })
    }
    expect(YAML.parse(body.raw).plugin).toMatchObject({ openAISecretKey: REDACTED, host: REDACTED, futureToken: REDACTED })
  })

  it("names the variable of a reference and leaves the text alone, except for masks", async () => {
    const { body } = await get(ENV)
    expect(unmaskYaml(body.raw)).toBe(ENV)
    expect(body.config!.plugin.openAISecretKey).toEqual({ set: true, source: "env", var: "EXAMPLE_API_KEY" })
    expect(shown(String(body.config!.plugin.host))).toBe("https://llm.example.com")
  })

  it("reports a missing key as not set", async () => {
    const { body } = await get("protocol: ssh\naddress: ':22'\nplugin:\n  llmProvider: openai\n")
    expect(body.config!.plugin.openAISecretKey).toEqual({ set: false })
  })

  it("keeps comments, unknown keys and decoy content", async () => {
    const { body } = await get(LITERAL)
    for (const c of ["# Example decoy", "# listener", "# Bait: shown to attackers, not a secret", "# key"]) expect(body.raw).toContain(c)
    const original = YAML.parse(LITERAL)
    for (const k of ["passwordRegex", "commands", "unknownSetting"]) expect(unmaskTree(body.config![k])).toEqual(original[k])
    expect(unmaskTree(body.config!.plugin.prompt)).toBe(original.plugin.prompt)
  })

  it("shows nothing of a broken file and does not overwrite it", async () => {
    const broken = `protocol: ssh\nplugin:\n  openAISecretKey: "${SECRET}-1\n  x: [\n`
    const { text, all, body } = await get(broken)
    expect(text + all).not.toContain(SECRET)
    expect(body).toMatchObject({ raw: "", config: null, error: expect.stringContaining("not valid YAML") })
    const r = await save({ raw: "protocol: ssh\naddress: ':22'\n" })
    expect(r.status).toBe(400)
    expect(r.text).not.toContain(SECRET)
    expect(r.disk).toBe(broken)
  })

  it("hides a service URL with credentials on the LLM page, too", async () => {
    await get(LITERAL)
    const llm = await import("@/app/api/llm/route")
    expect(await (await llm.GET()).text()).not.toContain(SECRET)
  })
})

describe("PUT service", () => {
  const SUBMITTED: [string, unknown][] = [
    ["the placeholder", REDACTED],
    ["a status object", LITERAL_KEY],
    ["a not-set status", { set: false }],
    ["nothing", undefined],
    ["an empty value", ""],
    ["a changed value", "EXAMPLE-CHANGED"],
    ["another reference", "${OTHER_API_KEY}"],
  ]

  describe.each([
    ["literal", LITERAL, ["openAISecretKey", "host", "futureToken"]],
    ["${VAR}", ENV, ["openAISecretKey", "futureToken"]],
  ])("with %s secrets on disk", (_, before, keys) => {
    const kept = (disk: string) => {
      const saved = YAML.parse(disk) as Service
      const original = YAML.parse(before) as Service
      for (const k of keys) expect(saved.plugin[k], k).toBe(original.plugin[k])
      expect(saved.commands).toEqual(original.commands)
      expect(saved.unknownSetting).toBe("kept")
      expect(saved.description).toBe("Changed")
    }

    it.each(SUBMITTED)("form save with %s keeps them", async (_, value) => {
      const config = (await get(before)).body.config!
      for (const k of keys) config.plugin[k] = value
      config.description = "Changed"
      const r = await save({ config })
      expect(r.status).toBe(200)
      expect(r.text).not.toContain(SECRET)
      kept(r.disk)
    })

    it.each(SUBMITTED)("raw save with %s keeps them", async (_, value) => {
      const doc = YAML.parseDocument((await get(before)).body.raw)
      for (const k of keys) {
        if (value === undefined) doc.deleteIn(["plugin", k])
        else doc.setIn(["plugin", k], doc.createNode(value))
      }
      doc.set("description", "Changed")
      const r = await save({ raw: doc.toString() })
      expect(r.status).toBe(200)
      expect(r.text).not.toContain(SECRET)
      kept(r.disk)
      expect(r.disk).toContain("# Bait: shown to attackers, not a secret")
    })
  })

  it("writes the same settings back when the redacted text is saved unchanged", async () => {
    const { body } = await get(LITERAL)
    const { disk } = await save({ raw: body.raw })
    expect(YAML.parse(disk)).toEqual(YAML.parse(LITERAL))
    expect(disk).not.toContain(REDACTED)
  })

  it("still edits decoy content and does not add a secret", async () => {
    await get("protocol: ssh\naddress: ':22'\nplugin:\n  llmProvider: openai\n")
    const handler = "postgres://admin:EXAMPLE-BAIT@db.example.com/"
    const config = {
      protocol: "ssh",
      address: ":22",
      passwordRegex: "^new$",
      commands: [{ regex: "^x$", handler }],
      plugin: { llmProvider: "openai", openAISecretKey: "EXAMPLE-NEW" },
    }
    const saved = YAML.parse((await save({ config })).disk)
    expect(saved).toEqual({ ...config, plugin: { llmProvider: "openai" } })
  })
})

describe("creating a service", () => {
  const config = (key?: unknown) => ({ protocol: "ssh", address: ":22", plugin: { llmProvider: "openai", openAISecretKey: key } })

  it.each([
    ["a literal", `${SECRET}-1`],
    ["a reference with a default", `\${KEY:-${SECRET}-1}`],
    ["the placeholder", REDACTED],
  ])("refuses %s with a clear 400", async (_, key) => {
    for (const body of [{ config: config(key) }, { raw: YAML.stringify(config(key)) }]) {
      const r = await create("new.yaml", body)
      expect(r).toMatchObject({ status: 400, disk: null })
      expect(r.error).toContain("plugin.openAISecretKey must be a ${VAR} reference")
      expect(r.error).not.toContain(SECRET)
      // PUT to a file that does not exist creates it, so the same rule applies.
      expect((await one.PUT(request("PUT", body), ctx("new.yaml"))).status).toBe(400)
    }
  })

  it("accepts a reference, an empty key and every template", async () => {
    const r = await create("ref.yaml", { config: config("${EXAMPLE_API_KEY}") })
    expect(r.status).toBe(200)
    expect(YAML.parse(r.disk!).plugin.openAISecretKey).toBe("${EXAMPLE_API_KEY}")
    expect((await create("empty.yaml", { config: config("") })).status).toBe(200)
    const { TEMPLATES } = await import("@/lib/templates")
    for (const [id, tpl] of Object.entries(TEMPLATES)) {
      expect((await create(`tpl-${id}.yaml`, { config: tpl.config })).status, id).toBe(200)
    }
  })
})

describe("LLM settings sync", () => {
  it("replaces an inline key by a reference, and later saves keep it", async () => {
    await setup({ GIDEON_ENV_FILE: "ENV" })
    await get(LITERAL)
    const { saveLlm } = await import("@/lib/server/llm")
    expect((await saveLlm({ apiKey: `${SECRET}-new` })).applied).toEqual([FILE])
    const synced = await onDisk()
    expect(YAML.parse(synced).plugin.openAISecretKey).toBe("${OPEN_AI_SECRET_KEY}")
    expect(synced).not.toContain(`${SECRET}-new`)
    expect(synced).toContain("# Bait: shown to attackers, not a secret")

    const { disk } = await save({ raw: synced.replace("${OPEN_AI_SECRET_KEY}", "EXAMPLE-CHANGED") })
    expect(YAML.parse(disk).plugin.openAISecretKey).toBe("${OPEN_AI_SECRET_KEY}")
  })
})

describe("service editor", () => {
  async function renderEditor(yaml: string) {
    await fs.writeFile(path.join(services, FILE), yaml)
    const sent: string[] = []
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!String(url).startsWith("/api/config/services/")) return new Response("{}", { status: 503 })
      if (init?.method !== "PUT") return one.GET(request("PUT", {}), ctx())
      sent.push(String(init.body))
      return one.PUT(request("PUT", JSON.parse(String(init.body))), ctx())
    })
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    // Imported after resetModules, so page and providers share the same contexts.
    const { ServiceEditor } = await import("@/components/service-editor/service-editor")
    const { SidebarProvider } = await import("@/components/ui/sidebar")
    const { TooltipProvider } = await import("@/components/ui/tooltip")
    const { container } = render(
      <TooltipProvider>
        <SidebarProvider>
          <ServiceEditor file={FILE} />
        </SidebarProvider>
      </TooltipProvider>,
    )
    await screen.findByText("API Key")
    const shown = () => container.innerHTML + [...container.querySelectorAll("input, textarea")].map((e) => (e as HTMLInputElement).value).join()
    return { container, sent, shown }
  }

  it.each([
    ["a literal", LITERAL, "Set in config file (hidden)", 2],
    ["a reference", ENV, "Set via env ${EXAMPLE_API_KEY}", 1],
    ["no value", "protocol: ssh\naddress: ':22'\nplugin:\n  llmProvider: openai\n", "Not set", 1],
  ])("shows a read-only status for %s", async (_, yaml, text, count) => {
    const { container, shown } = await renderEditor(yaml)
    expect(screen.getAllByText(text)).toHaveLength(count)
    expect(container.querySelector('input[type="password"]')).toBeNull()
    expect(shown()).not.toContain(SECRET)
    // The preview shows YAML, not status objects.
    expect(container.querySelector("pre")!.textContent).not.toContain("set:")
  })

  it("saves form and YAML edits without touching the secrets", async () => {
    const { sent, shown } = await renderEditor(LITERAL)
    fireEvent.change(screen.getByDisplayValue("SSH decoy"), { target: { value: "Edited" } })
    fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
    const text = (await screen.findByDisplayValue(/llmProvider/)) as HTMLTextAreaElement
    expect(text.value).toContain(REDACTED)
    expect(shown()).not.toContain(SECRET)
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(async () => expect(YAML.parse(await onDisk()).description).toBe("Edited"))
    expect(YAML.parse(await onDisk())).toEqual({ ...YAML.parse(LITERAL), description: "Edited" })
    expect(sent.join()).not.toContain(SECRET)
    expect(shown()).not.toContain(SECRET)
  })
})
