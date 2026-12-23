// @vitest-environment jsdom
import fs from "node:fs/promises"
import path from "node:path"
import { cleanup, render, screen, within } from "@testing-library/react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { buildExposure, cleanLabel, EXPOSURE_ENV, parseBind, type EnvKeys, type ExposureResponse } from "@/lib/exposure"
import type { ServiceConfig, ServiceFile } from "@/lib/types"

// The exposure page: listeners from the configuration, classified and checked, without
// any connection and without a secret in the answer or on the page.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/exposure",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

const svc = (file: string, config: Partial<ServiceConfig> | null, enabled = true): ServiceFile => ({
  file,
  enabled,
  config: config && ({ protocol: "tcp", address: ":9000", ...config } as ServiceConfig),
  ...(config ? {} : { error: "bad" }),
})
const env = (...defined: string[]): EnvKeys => Object.fromEntries(EXPOSURE_ENV.map((k) => [k, defined.includes(k)]))
const liveEvents = (listenAddress: string | undefined, over = {}) => ({ tracings: { liveEvents: { enabled: true, listenAddress, bearerToken: { set: true, source: "literal" }, ...over } } })
const row = (core: unknown, id = "core:tracings.liveEvents", services: ServiceFile[] = [], e: EnvKeys = env()) => buildExposure(core, services, e).find((l) => l.id === id)!

describe("bind addresses", () => {
  it.each([
    [":2113", "all"],
    ["0.0.0.0:2113", "all"],
    ["[::]:2113", "all"],
    ["[0:0:0:0:0:0:0:0]:2113", "all"],
    ["[::ffff:0.0.0.0]:2113", "all"],
    ["127.0.0.1:2113", "loopback"],
    ["127.8.9.10:2113", "loopback"],
    ["[::1]:2113", "loopback"],
    ["[0:0:0:0:0:0:0:1]:2113", "loopback"],
    ["[::ffff:127.0.0.1]:2113", "loopback"],
    ["localhost:2113", "loopback"],
    ["LOCALHOST:2113", "loopback"],
    ["192.0.2.10:2113", "specific"],
    ["[2001:db8::1]:2113", "specific"],
    ["[fe80::1%en0]:2113", "specific"],
    ["127.0.0.1.example.com:2113", "specific"],
    ["localhost.example.com:2113", "specific"],
  ])("%s is %s", (address, kind) => {
    expect(parseBind(address)).toMatchObject({ kind, port: 2113 })
  })

  it("doesn't guess", () => {
    expect(parseBind("/run/example.sock").kind).toBe("socket")
    for (const bad of ["", "2113", "127.0.0.1", ":0", ":65536", "::1:2113", "${ADDRESS}", "http://127.0.0.1:2113", undefined, null, 2113, {}]) {
      expect(parseBind(bad), String(bad)).toMatchObject({ kind: "unknown", port: null })
    }
  })
})

describe("listeners", () => {
  it("lists every core listener with gideon's defaults, as control plane", () => {
    const rows = buildExposure({}, [], env())
    expect(rows.map((l) => [l.id, l.address, l.enabled, l.plane])).toEqual([
      ["core:tracings.liveEvents", "127.0.0.1:2113", false, "operator"],
      ["core:analyst.chat", "127.0.0.1:2114", false, "operator"],
      ["core:detonation.api", "127.0.0.1:2115", false, "operator"],
      ["core:artifacts.upload", "127.0.0.1:2116", false, "operator"],
      ["core:canaries.api", "127.0.0.1:2117", false, "operator"],
      ["core:prometheus", ":2112", false, "operator"],
    ])
    expect(rows.flatMap((l) => l.problems)).toEqual([])
  })

  it("counts a nested listener as enabled only with its parent", () => {
    const chat = { enabled: true, listenAddress: ":2114" }
    expect(row({ analyst: { enabled: false, chat } }, "core:analyst.chat")).toMatchObject({ enabled: false, problems: [] })
    expect(row({ analyst: { enabled: true, chat } }, "core:analyst.chat")).toMatchObject({ enabled: true, problems: ["exposed", "noToken"] })
  })

  it("warns about an enabled control-plane listener that isn't on loopback", () => {
    for (const a of [":2113", "0.0.0.0:2113", "[::]:2113", "192.0.2.10:2113"]) expect(row(liveEvents(a)).problems, a).toEqual(["exposed"])
    for (const a of ["127.0.0.1:2113", "127.1.2.3:2113", "[::1]:2113", "localhost:2113", undefined, ""]) expect(row(liveEvents(a)).problems, a).toEqual([])
    expect(row(liveEvents("${ADDRESS}")).problems).toEqual(["unreadable"])
    expect(row(liveEvents("0.0.0.0:2113", { enabled: false })).problems).toEqual([])
    // Prometheus has no token to set.
    expect(row({ prometheus: { enabled: true, port: ":2112" } }, "core:prometheus")).toMatchObject({ problems: ["exposed"] })
    expect(row({ prometheus: { enabled: true, port: "127.0.0.1:2112" } }, "core:prometheus").problems).toEqual([])
  })

  it("warns about a missing token, and says when it can't tell", () => {
    const at = (bearerToken: unknown, e: EnvKeys) => row(liveEvents("127.0.0.1:2113", { bearerToken }), undefined, [], e)
    const ref = { set: true, source: "env", var: "GIDEON_LIVE_EVENTS_TOKEN" }
    expect(at({ set: false }, env())).toMatchObject({ token: "unset", problems: ["noToken"] })
    expect(at(ref, env())).toMatchObject({ token: "unset", problems: ["noToken"] })
    expect(at(ref, env("GIDEON_LIVE_EVENTS_TOKEN"))).toMatchObject({ token: "set", problems: [] })
    expect(at({ set: false }, env("GIDEON_LIVE_EVENTS_TOKEN"))).toMatchObject({ token: "set", problems: [] })
    expect(at(ref, null)).toMatchObject({ token: "unknown", problems: [] })
    expect(at({ set: true, source: "env", var: "OTHER" }, env())).toMatchObject({ token: "unknown", problems: [] })
  })

  it("shows the sample upload API as control plane with its token status", () => {
    const at = (upload: object, e: EnvKeys = env(), enabled = true) => row({ artifacts: { enabled, upload: { enabled: true, ...upload } } }, "core:artifacts.upload", [], e)
    expect(at({})).toMatchObject({ plane: "operator", enabled: true, address: "127.0.0.1:2116", token: "unset", problems: ["noToken"] })
    expect(at({}, env("GIDEON_UPLOAD_TOKEN"))).toMatchObject({ token: "set", problems: [] })
    expect(at({ listenAddress: ":2116", bearerToken: { set: true, source: "literal" } })).toMatchObject({ token: "set", problems: ["exposed"] })
    expect(at({}, env(), false)).toMatchObject({ enabled: false, problems: [] })
  })

  it("shows the canary API as control plane with its token status", () => {
    const at = (api: object, e: EnvKeys = env(), enabled = true) => row({ canaries: { enabled, api: { enabled: true, ...api } } }, "core:canaries.api", [], e)
    expect(at({})).toMatchObject({ plane: "operator", enabled: true, address: "127.0.0.1:2117", token: "unset", problems: ["noToken"] })
    expect(at({}, env("GIDEON_CANARY_TOKEN"))).toMatchObject({ token: "set", problems: [] })
    expect(at({ listenAddress: ":2117", bearerToken: { set: true, source: "literal" } })).toMatchObject({ token: "set", problems: ["exposed"] })
    expect(at({}, env(), false)).toMatchObject({ enabled: false, problems: [] })
  })

  it("treats decoys as meant to be public, except an MCP service with the deploy tool", () => {
    const tools = [{ name: "gideon:deploy" }]
    const services = [
      svc("ssh.yaml", { protocol: "ssh", address: "0.0.0.0:22", description: "SSH decoy" }),
      svc("mcp.yaml", { protocol: "mcp", address: ":8000", tools: [{ name: "tool:other" }] }),
      svc("deploy.yaml", { protocol: "mcp", address: ":8001", tools }),
      svc("broken.yaml", null),
    ]
    const at = (file: string, core = {}) => row(core, `service:${file}`, services)
    expect(at("ssh.yaml")).toMatchObject({ plane: "decoy", name: "SSH decoy", problems: [], enabled: true })
    expect(at("mcp.yaml")).toMatchObject({ plane: "decoy", problems: [] })
    expect(at("deploy.yaml")).toMatchObject({ plane: "operator", problems: ["exposed", "noToken"] })
    expect(at("deploy.yaml", { "mcp-deploy": { "auth-token": { set: true, source: "literal" } } })).toMatchObject({ token: "set", problems: ["exposed"] })
    expect(at("broken.yaml")).toMatchObject({ plane: "decoy", enabled: false, bind: { kind: "unknown" }, error: "bad" })
  })

  it("finds port collisions between enabled listeners", () => {
    const ports = (services: ServiceFile[], core = {}) => Object.fromEntries(buildExposure(core, services, env()).filter((l) => l.collisions.length).map((l) => [l.source, l.collisions.map((c) => `${c.port} ${c.name}`)]))
    const a = (address: string, over = {}, enabled = true) => svc("a.yaml", { address, ...over }, enabled)
    const b = (address: string) => svc("b.yaml", { address })
    expect(ports([a(":80"), b("192.0.2.1:80")])).toEqual({ "a.yaml": ["80 b.yaml"], "b.yaml": ["80 a.yaml"] })
    expect(ports([a("[::1]:80"), b("[0:0:0:0:0:0:0:1]:80")])).toHaveProperty(["a.yaml"])
    expect(ports([a("localhost:80"), b("127.0.0.1:80")])).toHaveProperty(["a.yaml"])
    expect(ports([a("192.0.2.1:80"), b("192.0.2.2:80")])).toEqual({})
    expect(ports([a(":80"), b(":81")])).toEqual({})
    expect(ports([a(":80", {}, false), b(":80")])).toEqual({})
    expect(ports([a(":2113")], liveEvents("127.0.0.1:2113"))).toEqual({ "core.tracings.liveEvents": ["2113 a.yaml"], "a.yaml": ["2113 core.tracings.liveEvents"] })
    // FTP data ports count, too.
    expect(ports([a(":21", { protocol: "ftp", ftp: { passivePorts: "50000-50010" } }), b(":50005")])).toHaveProperty(["b.yaml"], ["50005 a.yaml"])
  })

  it("names the variables that override what is shown", () => {
    const e = env("GIDEON_LIVE_EVENTS_LISTEN_ADDRESS", "GIDEON_SERVICES_CONFIG")
    expect(row({}, undefined, [], e).overrides).toEqual(["GIDEON_LIVE_EVENTS_LISTEN_ADDRESS"])
    expect(row({}, "service:a.yaml", [svc("a.yaml", {})], e).overrides).toEqual(["GIDEON_SERVICES_CONFIG"])
    expect(row({}, undefined, [], null).overrides).toEqual([])
  })

  it("keeps the public label a short line of text", () => {
    expect(cleanLabel(undefined)).toBeNull()
    expect(cleanLabel(" \n ")).toBeNull()
    expect(cleanLabel(" a\u0000\nb\u202e ")).toBe("a b")
    expect(cleanLabel("x".repeat(500))).toHaveLength(100)
  })
})

describe("API and page", () => {
  const SECRET = "EXAMPLE-SECRET"
  const LABEL = '<a href="https://example.com">example</a> https://example.com'
  let dir: string
  beforeAll(async () => {
    const base = path.join(process.cwd(), ".tmp")
    await fs.mkdir(base, { recursive: true })
    dir = await fs.mkdtemp(path.join(base, "exposure-"))
  })
  afterAll(() => fs.rm(dir, { recursive: true, force: true }))
  beforeEach(async () => {
    const core = {
      tracings: { liveEvents: { enabled: true, listenAddress: "0.0.0.0:2113", bearerToken: `${SECRET}-1` }, "rabbit-mq": { enabled: true, uri: `amqp://user:${SECRET}-2@mq.example.com` } },
      analyst: { enabled: true, apiKey: `${SECRET}-3`, chat: { enabled: true, listenAddress: "127.0.0.1:2114", bearerToken: "${GIDEON_ANALYST_TOKEN}" } },
      detonation: { enabled: true, api: { enabled: true, bearerToken: "" } },
      prometheus: { enabled: false, port: `http://user:${SECRET}-4@example.com:1` },
    }
    const service = { apiVersion: "v1", protocol: "ssh", address: ":22", description: "<img src=x> decoy", plugin: { openAISecretKey: `${SECRET}-5` } }
    await fs.mkdir(path.join(dir, "services"), { recursive: true })
    await fs.writeFile(path.join(dir, "gideon.yaml"), YAML.stringify({ core }))
    await fs.writeFile(path.join(dir, "services", "ssh.yaml"), YAML.stringify(service))
    await fs.writeFile(path.join(dir, "services", "broken.yaml"), `a: [${SECRET}-6`)
    await fs.writeFile(path.join(dir, ".env"), `GIDEON_ANALYST_TOKEN=${SECRET}-7\nGIDEON_UPLOAD_LISTEN_ADDRESS=${SECRET}-8\n`)
    vi.resetModules()
    vi.stubEnv("GIDEON_CORE_CONFIG", path.join(dir, "gideon.yaml"))
    vi.stubEnv("GIDEON_SERVICES_DIR", path.join(dir, "services"))
    vi.stubEnv("GIDEON_ENV_FILE", path.join(dir, ".env"))
    vi.stubEnv("DASHBOARD_PUBLIC_ENDPOINT_LABEL", LABEL)
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  async function get() {
    const network = vi.fn()
    vi.stubGlobal("fetch", network)
    const { GET } = await import("@/app/api/exposure/route")
    const res = await GET()
    const text = await res.text()
    expect(res.status, text).toBe(200)
    expect(network).not.toHaveBeenCalled()
    return text
  }

  it("answers without a secret and without a request", async () => {
    const text = await get()
    expect(text).not.toContain(SECRET)
    const { listeners, publicLabel } = JSON.parse(text) as ExposureResponse
    expect(publicLabel).toBe(LABEL)
    const by = Object.fromEntries(listeners.map((l) => [l.source, l]))
    expect(by["core.tracings.liveEvents"]).toMatchObject({ token: "set", problems: ["exposed"] })
    expect(by["core.analyst.chat"]).toMatchObject({ token: "set", problems: [] })
    expect(by["core.detonation.api"]).toMatchObject({ token: "unset", problems: ["noToken"] })
    expect(by["core.artifacts.upload"]).toMatchObject({ enabled: false, overrides: ["GIDEON_UPLOAD_LISTEN_ADDRESS"] })
    expect(by["broken.yaml"]).toMatchObject({ enabled: false, bind: { kind: "unknown" } })
  })

  it("shows both planes, the warnings and the label as plain text", async () => {
    const text = await get()
    const fetched = vi.fn(async (url: string) => new Response(url === "/api/exposure" ? text : "{}"))
    vi.stubGlobal("fetch", fetched)
    const { default: ExposurePage } = await import("@/app/exposure/page")
    const { SidebarProvider } = await import("@/components/ui/sidebar")
    const { container } = render(
      <SidebarProvider>
        <ExposurePage />
      </SidebarProvider>,
    )
    const alert = await screen.findByRole("alert")
    expect(alert.textContent).toContain("2 listener(s)")
    expect(alert.textContent).toContain("Live events 0.0.0.0:2113 – Not bound to loopback: should be 127.0.0.1 with a token")
    expect(alert.textContent).toContain("Detonation API 127.0.0.1:2115 – Enabled, but its token is not set")
    expect(alert.textContent).not.toContain("Analyst chat")
    const [operator, decoys] = screen.getAllByRole("table")
    expect(within(operator).queryByText("ssh.yaml")).toBeNull()
    expect(within(decoys).getByText("ssh.yaml")).toBeTruthy()
    expect(within(decoys).getByText("<img src=x> decoy")).toBeTruthy()
    expect(screen.getByText(LABEL)).toBeTruthy()
    expect(container.querySelectorAll("main a, table a, img")).toHaveLength(0)
    expect([...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))).not.toContain("https://example.com")
    expect(container.innerHTML).not.toContain(SECRET)
    expect(fetched.mock.calls.every(([url]) => String(url).startsWith("/api/"))).toBe(true)
  })
})
