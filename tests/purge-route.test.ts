import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { proxy } from "@/proxy"

let dir: string

beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "purge-route-"))
})

afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => vi.unstubAllEnvs())

const MY_IP = "198.51.100.7"
const event = (ip: string, user = "root") => ({ DateTime: "2026-01-01T00:00:00Z", Protocol: "SSH", SourceIp: ip, RemoteAddr: `${ip}:1`, User: user })
const logLine = (e: object) => JSON.stringify({ msg: "New Event", event: e })

async function setup(opts: { trigger?: boolean; file?: boolean } = {}) {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  const log = path.join(d, "gideon.log")
  await fs.writeFile(log, [logLine(event(MY_IP)), logLine(event("192.0.2.1"))].join("\n") + "\n")
  await fs.writeFile(
    path.join(d, "alert-history.json"),
    JSON.stringify([
      { id: "a", at: "2026-01-01T00:00:00Z", ruleId: "r", ruleName: "n", severity: "info", window: "5m", thresholdOp: "gte", threshold: 1, groupBy: "SourceIp", groups: [{ key: MY_IP, count: 3 }], deliveries: [] },
      { id: "b", at: "2026-01-01T00:00:00Z", ruleId: "r", ruleName: "n", severity: "info", window: "5m", thresholdOp: "gte", threshold: 1, groupBy: "SourceIp", groups: [{ key: "192.0.2.1", count: 1 }], deliveries: [] },
    ]),
  )
  const ids = path.join(d, "ids.purge.yaml")
  await fs.writeFile(ids, `ips: ["${MY_IP}"]\n`)
  const env: Record<string, string> = {
    GIDEON_LOG_FILE: log,
    DASHBOARD_DATA_DIR: d,
    GIDEON_PURGE_AUDIT: path.join(d, "audit.log"),
  }
  if (opts.file !== false) env.GIDEON_PURGE_FILE = ids
  if (opts.trigger) Object.assign(env, { GIDEON_PURGE_TRIGGER: path.join(d, "purge-trigger"), GIDEON_PURGE_TRIGGER_ENABLED: "true" })
  vi.resetModules()
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  const route = await import("@/app/api/purge/route")
  return { d, log, ids, env, route }
}

function req(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/purge", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", "sec-fetch-site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

describe("/api/purge access control", () => {
  it("exports POST only, so other methods get 405", async () => {
    const { route } = await setup()
    expect(Object.keys(route).filter((k) => /^[A-Z]+$/.test(k))).toEqual(["POST"])
  })

  it("sits behind Basic auth", () => {
    vi.stubEnv("DASHBOARD_USER", "admin")
    vi.stubEnv("DASHBOARD_PASSWORD", "pw")
    const denied = proxy(new NextRequest("http://localhost/api/purge", { method: "POST" }))
    expect(denied.status).toBe(401)
    const ok = proxy(new NextRequest("http://localhost/api/purge", { method: "POST", headers: { authorization: `Basic ${btoa("admin:pw")}` } }))
    expect(ok.status).toBe(200)
  })

  it("refuses cross-site and header-less requests", async () => {
    const { route } = await setup()
    const cross = await route.POST(req({ action: "status" }, { origin: "https://evil.example.com", "sec-fetch-site": "cross-site" }))
    expect(cross.status).toBe(403)
    const sameSite = await route.POST(req({ action: "status" }, { origin: "http://sub.localhost", "sec-fetch-site": "same-site" }))
    expect(sameSite.status).toBe(403)
    const bare = new Request("http://localhost/api/purge", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    expect((await route.POST(bare)).status).toBe(403)
    const nullOrigin = await route.POST(req({ action: "status" }, { origin: "null", "sec-fetch-site": "" }))
    expect(nullOrigin.status).toBe(403)
  })

  it("requires a JSON body", async () => {
    const { route } = await setup()
    const res = await route.POST(req("action=preview", { "content-type": "application/x-www-form-urlencoded" }))
    expect(res.status).toBe(415)
  })

  it("rate-limits previews and confirms", async () => {
    const { route } = await setup()
    const codes: number[] = []
    for (let i = 0; i < 6; i++) codes.push((await route.POST(req({ action: "preview" }))).status)
    expect(codes).toEqual([200, 200, 200, 200, 200, 429])
    // status checks are not limited
    expect((await route.POST(req({ action: "status" }))).status).toBe(200)
  })
})

describe("/api/purge flow", () => {
  it("reports unavailable when there is nothing to look for", async () => {
    vi.stubEnv("DASHBOARD_OWNER_DEFAULTS", "false")
    const { route } = await setup({ file: false })
    const s = await (await route.POST(req({ action: "status" }))).json()
    expect(s.available).toBe(false)
    expect(s.reason).toMatch(/GIDEON_PURGE_FILE/)
    expect((await route.POST(req({ action: "preview" }))).status).toBe(400)
  })

  it("previews counts without values, confirms, writes the trigger and audits", async () => {
    const { d, log, env, route } = await setup({ trigger: true })
    const res = await route.POST(req({ action: "preview" }))
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(text).not.toContain(MY_IP)
    const p = JSON.parse(text)
    expect(p.rows).toEqual([{ type: "ips", value: expect.any(String) }])
    expect(p.groups).toEqual([{ of: [0], n: { events: 1, sessions: 1, alerts: 1 } }])
    expect(p.logPurge).toBe("requested")

    const c = await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))
    expect(c.status).toBe(200)
    expect(await c.json()).toEqual({ log: "requested", shared: "none", opencti: "none", purged: { events: 1, sessions: 1, files: 0, alerts: 1, notebook: 0, shared: 0 } })

    const history = JSON.parse(await fs.readFile(path.join(d, "alert-history.json"), "utf8"))
    expect(history.map((h: { id: string }) => h.id)).toEqual(["b"])
    // The dashboard never rewrites the live log; the host does.
    expect(await fs.readFile(log, "utf8")).toContain(MY_IP)
    expect(await fs.readFile(env.GIDEON_PURGE_TRIGGER, "utf8")).toBe("purge-requested\n")

    const audit = await fs.readFile(env.GIDEON_PURGE_AUDIT, "utf8")
    expect(audit.trim().split("\n")).toHaveLength(1)
    expect(JSON.parse(audit)).toMatchObject({ source: "ui", action: "confirm", rawLogRequested: true })
    expect(audit).not.toContain(MY_IP)

    // the token is single-use
    expect((await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))).status).toBe(409)
    // idempotent: a new preview finds nothing left in alert history
    const again = await (await route.POST(req({ action: "preview" }))).json()
    expect(again.groups).toEqual([{ of: [0], n: { events: 1, sessions: 1 } }])
  })

  it("says to run the CLI when no trigger is configured", async () => {
    const { d, route } = await setup()
    const p = await (await route.POST(req({ action: "preview" }))).json()
    const c = await (await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))).json()
    expect(c.log).toBe("manual")
    expect(await fs.readFile(path.join(d, "purge-run.json"), "utf8")).toContain(MY_IP)
  })

  it("does not write the trigger unless that is turned on", async () => {
    for (const value of ["", "false", "1"]) {
      const { env, route } = await setup({ trigger: true })
      vi.stubEnv("GIDEON_PURGE_TRIGGER_ENABLED", value)
      const p = await (await route.POST(req({ action: "preview" }))).json()
      expect(p.logPurge, value).toBe("manual")
      expect((await (await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))).json()).log).toBe("manual")
      await expect(fs.access(env.GIDEON_PURGE_TRIGGER)).rejects.toThrow()
    }
  })

  it("refuses a second confirmation while one is waiting, and deletes nothing by it", async () => {
    const { d, env, route } = await setup({ trigger: true })
    const preview = async () => (await route.POST(req({ action: "preview" }))).json()
    const confirm = (p: { token: string }) => route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))
    const [a, b] = [await preview(), await preview()]
    expect([a.waiting, b.waiting]).toEqual([false, false])
    // At the same time: one is carried out.
    const codes = (await Promise.all([confirm(a), confirm(b)])).map((r) => r.status)
    expect(codes).toEqual([200, 409])

    const run = await fs.readFile(path.join(d, "purge-run.json"), "utf8")
    await fs.rm(env.GIDEON_PURGE_TRIGGER)
    const history = JSON.stringify([{ id: "c", at: "2026-01-01T00:00:00Z", groupBy: "SourceIp", groups: [{ key: MY_IP, count: 1 }], deliveries: [] }])
    await fs.writeFile(path.join(d, "alert-history.json"), history)
    expect((await preview()).waiting).toBe(true)
    vi.resetModules() // also after a restart
    vi.stubEnv("GIDEON_PURGE_TRIGGER_ENABLED", "")
    const again = await import("@/app/api/purge/route")
    const p = await (await again.POST(req({ action: "preview" }))).json()
    const res = await again.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/still waiting/)
    expect(await fs.readFile(path.join(d, "alert-history.json"), "utf8")).toBe(history)
    expect(await fs.readFile(path.join(d, "purge-run.json"), "utf8")).toBe(run)
    await expect(fs.access(env.GIDEON_PURGE_TRIGGER)).rejects.toThrow()

    // The host is done.
    await fs.writeFile(path.join(d, "purge-run.json"), JSON.stringify({ at: new Date().toISOString(), done: true }))
    expect((await again.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))).status).toBe(200)
  })

  it("takes the confirmation back when the trigger can't be written", async () => {
    const { d, route } = await setup({ trigger: true })
    vi.stubEnv("GIDEON_PURGE_TRIGGER", path.join(d, "missing", "trigger"))
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const p = await (await route.POST(req({ action: "preview" }))).json()
    expect((await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))).status).toBe(500)
    error.mockRestore()
    await expect(fs.access(path.join(d, "purge-run.json"))).rejects.toThrow()
  })

  it("deletes nothing and starts nothing when the run file can't be written", async () => {
    const { d, ids, env, route } = await setup({ trigger: true })
    // The identifiers are in a directory of their own, which is mounted read-only.
    const ro = path.join(d, "ro")
    await fs.mkdir(ro)
    await fs.copyFile(ids, path.join(ro, "ids.purge.yaml"))
    vi.stubEnv("GIDEON_PURGE_FILE", path.join(ro, "ids.purge.yaml"))
    await fs.chmod(ro, 0o500)
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const history = await fs.readFile(path.join(d, "alert-history.json"), "utf8")
    try {
      const p = await (await route.POST(req({ action: "preview" }))).json()
      const res = await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))
      expect(res.status).toBe(500)
      expect((await res.json()).error).toMatch(/Nothing was deleted/)
    } finally {
      error.mockRestore()
      await fs.chmod(ro, 0o700)
    }
    expect(await fs.readFile(path.join(d, "alert-history.json"), "utf8")).toBe(history)
    await expect(fs.access(env.GIDEON_PURGE_TRIGGER)).rejects.toThrow()
  })

  it("never writes the trigger without a run file: not without GIDEON_PURGE_FILE", async () => {
    vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", MY_IP)
    const { d, env, route } = await setup({ trigger: true, file: false })
    const p = await (await route.POST(req({ action: "preview" }))).json()
    expect(p.logPurge).toBe("unset")
    const c = await (await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))).json()
    expect(c).toMatchObject({ log: "unset", purged: { alerts: 1 } })
    expect(await fs.readFile(path.join(d, "alert-history.json"), "utf8")).not.toContain(MY_IP)
    await expect(fs.access(env.GIDEON_PURGE_TRIGGER)).rejects.toThrow()
  })

  it("deletes nothing without a valid selection, and never takes that for all", async () => {
    const { d, env, route } = await setup({ trigger: true })
    const history = await fs.readFile(path.join(d, "alert-history.json"), "utf8")
    const p = await (await route.POST(req({ action: "preview" }))).json()
    for (const selected of [undefined, [], "all"]) {
      expect((await route.POST(req({ action: "confirm", previewToken: p.token, selected }))).status).toBe(400)
    }
    // A row that the preview did not have.
    expect((await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0, 7] }))).status).toBe(400)
    expect(await fs.readFile(path.join(d, "alert-history.json"), "utf8")).toBe(history)
    await expect(fs.access(env.GIDEON_PURGE_TRIGGER)).rejects.toThrow()
    await expect(fs.access(path.join(d, "purge-run.json"))).rejects.toThrow()
  })

  it("rejects a token after the identifiers file changes", async () => {
    const { ids, route } = await setup()
    const p = await (await route.POST(req({ action: "preview" }))).json()
    await fs.writeFile(ids, `ips: ["${MY_IP}", "203.0.113.0/24"]\n`)
    const res = await route.POST(req({ action: "confirm", previewToken: p.token, selected: [0] }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/changed/)
  })

  it("rejects missing or forged tokens", async () => {
    const { route } = await setup()
    expect((await route.POST(req({ action: "confirm", selected: [0] }))).status).toBe(409)
    const p = await (await route.POST(req({ action: "preview" }))).json()
    const forged = p.token.slice(0, -2) + (p.token.endsWith("AA") ? "BB" : "AA")
    expect((await route.POST(req({ action: "confirm", previewToken: forged, selected: [0] }))).status).toBe(409)
  })
})

describe("preview tokens", () => {
  it("are bound to the file hash, expire and are single-use", async () => {
    vi.resetModules()
    const { issueToken, verifyToken, TOKEN_TTL_MS } = await import("@/lib/server/purge")
    const now = 1_000_000
    const a = issueToken("hash-a", now)
    expect(verifyToken(a.token, "hash-b", now)).toBe("file_changed")
    expect(verifyToken(a.token, "hash-a", now + TOKEN_TTL_MS + 1)).toBe("expired")
    expect(verifyToken(a.token, "hash-a", now)).toBeNull()
    expect(verifyToken(a.token, "hash-a", now)).toBe("used")
    expect(verifyToken("garbage", "hash-a", now)).toBe("invalid")
    expect(verifyToken(123, "hash-a", now)).toBe("invalid")
    const b = issueToken("hash-a", now)
    const [h, , n, mac] = b.token.split(".")
    expect(verifyToken(`${h}.${now + 10 * TOKEN_TTL_MS}.${n}.${mac}`, "hash-a", now)).toBe("invalid")
  })
})
