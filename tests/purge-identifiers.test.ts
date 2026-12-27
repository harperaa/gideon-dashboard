import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { proxy } from "@/proxy"
import { plainMasks } from "@/lib/mask-ref"
import { parseIdentifiers } from "@/lib/purge/core"

// connection() needs a Next.js request scope; outside one it only has to resolve.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

let dir: string

beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "purge-ids-"))
})

afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => vi.unstubAllEnvs())

const LISTS = {
  ips: ["203.0.113.0/24", "198.51.100.7", "2001:db8::/32"],
  usernames: ["example-user", "1234"],
  userAgents: ["ExampleAgent/1.0"],
  strings: ["example-marker", ".*("],
}

async function setup(opts: { file?: boolean; initial?: string } = {}) {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  const ids = path.join(d, "ids.purge.yaml")
  if (opts.initial !== undefined) await fs.writeFile(ids, opts.initial, { mode: 0o644 })
  const log = path.join(d, "gideon.log")
  await fs.writeFile(log, JSON.stringify({ msg: "New Event", event: { SourceIp: "198.51.100.7", User: "root" } }) + "\n")
  const env: Record<string, string> = { GIDEON_LOG_FILE: log, DASHBOARD_DATA_DIR: d, GIDEON_PURGE_AUDIT: path.join(d, "audit.log") }
  if (opts.file !== false) env.GIDEON_PURGE_FILE = ids
  vi.resetModules()
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  const route = await import("@/app/api/purge/identifiers/route")
  const purge = await import("@/app/api/purge/route")
  return { d, ids, env, route, purge }
}

const get = (query = "") => new Request(`http://localhost/api/purge/identifiers${query}`)
function put(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/purge/identifiers", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "http://localhost", "sec-fetch-site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}
const post = (body: unknown) =>
  new Request("http://localhost/api/purge", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  })

describe("/api/purge/identifiers", () => {
  it("loads the current lists, uncached", async () => {
    const { route } = await setup({ initial: "ips: [198.51.100.7]\nusernames: [example-user]\n" })
    const res = await route.GET(get())
    expect(res.headers.get("cache-control")).toBe("no-store")
    // What is purged is always masked, a documentation address too.
    expect(JSON.parse(plainMasks(await res.text()))).toEqual({
      configured: true,
      reason: null,
      lists: { ips: ["***.***.***.7"], usernames: [expect.stringMatching(/^‹0\w{9}›…user$/)], userAgents: [], strings: [] },
    })
  })

  it("gives only the number of entries with ?counts=1", async () => {
    const { route } = await setup({ initial: "ips: [198.51.100.7, 192.0.2.1]\nusernames: [example-user]\n" })
    const res = await route.GET(get("?counts=1"))
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({ configured: true, reason: null, counts: { ips: 2, usernames: 1, userAgents: 0, strings: 0 } })
  })

  it("treats a missing file as empty and editable", async () => {
    const { route } = await setup()
    const v = await (await route.GET(get())).json()
    expect(v.configured).toBe(true)
    expect(v.lists).toEqual({ ips: [], usernames: [], userAgents: [], strings: [] })
  })

  it("is disabled when GIDEON_PURGE_FILE is unset", async () => {
    const { route } = await setup({ file: false })
    const v = await (await route.GET(get())).json()
    expect(v.configured).toBe(false)
    expect(v.reason).toMatch(/GIDEON_PURGE_FILE/)
    const res = await route.PUT(put(LISTS))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/GIDEON_PURGE_FILE/)
  })

  it("saves atomically with mode 0600, round-trips, and is idempotent", async () => {
    const { d, ids, route } = await setup({ initial: "ips: [192.0.2.1]\n" })
    const res = await route.PUT(put(LISTS))
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const masked = (await res.json()).lists
    expect(JSON.stringify(masked)).not.toMatch(/example-user|example-marker|ExampleAgent/)
    expect((await fs.stat(ids)).mode & 0o777).toBe(0o600)
    const first = await fs.readFile(ids, "utf8")
    expect(parseIdentifiers(first)).toEqual(LISTS) // "1234" stays a string
    expect((await (await route.GET(get())).json()).lists).toEqual(masked)

    // The page sends the masked lists back.
    expect((await route.PUT(put(masked))).status).toBe(200)
    expect(await fs.readFile(ids, "utf8")).toBe(first)
    // no temp files left next to it
    expect((await fs.readdir(d)).filter((n) => n.includes(".purge-"))).toEqual([])
  })

  it("rejects the whole save on one invalid entry, naming it by position only", async () => {
    const initial = "ips: [192.0.2.1]\n"
    const { ids, route } = await setup({ initial })
    const bad = { ...LISTS, ips: ["198.51.100.7", "example-secret-host"] }
    const res = await route.PUT(put(bad))
    expect(res.status).toBe(400)
    const text = await res.text()
    expect(text).toContain("ips[1]")
    expect(text).not.toContain("example-secret-host")
    expect(await fs.readFile(ids, "utf8")).toBe(initial)

    for (const body of [
      { ...LISTS, strings: ["ab"] },
      { ...LISTS, ips: ["0.0.0.0/0"] },
      { ...LISTS, usernames: [42] },
      { ...LISTS, extra: ["x"] },
      { ips: [], usernames: [], userAgents: [], strings: [] },
      ["198.51.100.7"],
    ]) {
      expect((await route.PUT(put(body))).status).toBe(400)
    }
    expect(await fs.readFile(ids, "utf8")).toBe(initial)
  })

  it("refuses cross-site and non-JSON saves, and rate-limits them", async () => {
    const { ids, route } = await setup()
    expect((await route.PUT(put(LISTS, { origin: "https://evil.example.com", "sec-fetch-site": "cross-site" }))).status).toBe(403)
    expect((await route.PUT(put("ips=198.51.100.7", { "content-type": "text/plain" }))).status).toBe(415)
    await expect(fs.access(ids)).rejects.toThrow()

    const codes: number[] = []
    for (let i = 0; i < 11; i++) codes.push((await route.PUT(put(LISTS))).status)
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true)
    expect(codes[10]).toBe(429)
  })

  it("sits behind Basic auth", () => {
    vi.stubEnv("DASHBOARD_USER", "admin")
    vi.stubEnv("DASHBOARD_PASSWORD", "pw")
    expect(proxy(new NextRequest("http://localhost/api/purge/identifiers")).status).toBe(401)
    expect(proxy(new NextRequest("http://localhost/api/purge/identifiers", { method: "PUT" })).status).toBe(401)
  })

  it("audits saves with counts only", async () => {
    const { env, route } = await setup()
    await route.PUT(put(LISTS))
    const audit = await fs.readFile(env.GIDEON_PURGE_AUDIT, "utf8")
    const rec = JSON.parse(audit)
    expect(rec).toMatchObject({ source: "ui", action: "save", identifiers: { ips: 3, usernames: 2, userAgents: 1, strings: 2 } })
    for (const list of Object.values(LISTS)) for (const v of list) if (v.length > 3) expect(audit).not.toContain(v)
    expect(audit).not.toContain("198.51.100")
  })

  it("invalidates an outstanding preview token", async () => {
    const { route, purge } = await setup({ initial: "ips: [198.51.100.7]\n" })
    const p = await (await purge.POST(post({ action: "preview" }))).json()
    expect(p.groups).toEqual([{ of: [0], n: { events: 1, sessions: 1 } }])
    expect((await route.PUT(put(LISTS))).status).toBe(200)
    const res = await purge.POST(post({ action: "confirm", previewToken: p.token, selected: [0] }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/changed/)
  })
})
