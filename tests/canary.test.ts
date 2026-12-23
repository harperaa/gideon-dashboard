import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isAnnotation } from "@/lib/analysis"
import { canaryOf, isCanaryId, MAX_CANARY_BODY, MAX_PLACEMENTS, parseMint, readCanary, readHit, readMinted } from "@/lib/canary"
import { eventSummary } from "@/lib/event-sort"
import { toLiveEvent } from "@/lib/live"
import { searchMatcher } from "@/lib/search"
import { canaryConfig, listCanaries } from "@/lib/server/canary"
import type { GideonEvent } from "@/lib/types"

// The canary proxy: the token goes nowhere but to gideon, a value nowhere but into the
// answer that creates it, and nothing unchecked into the upstream path.

const TOKEN = "canary-token-3141592653"
const VALUE = "bait-value-2718281828"
const META = { id: "app-database", type: "credential", label: "app-database", createdAt: "2026-01-02T03:04:05Z", placements: [{ service: "ftp", location: "/backup/.env" }], hitCount: 1, lastHitAt: "2026-01-03T03:04:05Z" }
const EVENT = {
  DateTime: "2026-01-03T03:04:05Z", Msg: "Canary triggered", Status: "Stateless", ID: "s-1", Protocol: "SSH", SourceIp: "203.0.113.7", SourcePort: "4022", RemoteAddr: "203.0.113.7:4022", Description: "SSH decoy",
  Canary: { CanaryID: "app-database", Type: "credential", Label: "app-database", PlacedIn: [{ Service: "ftp", Location: "/backup/.env" }], Where: "ssh_login", FirstHit: true, HitCount: 1 },
}
/** Metadata that wrongly has the value in every place it could be. */
const LEAKY = { ...META, value: VALUE, username: "svc", password: VALUE, secret: { value: VALUE }, placements: [{ ...META.placements[0], value: VALUE }] }

let upstream: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>
let logs: string[]

beforeEach(() => {
  vi.resetModules() // fresh limiters
  vi.stubEnv("GIDEON_CANARY_URL", "http://127.0.0.1:2117")
  vi.stubEnv("GIDEON_CANARY_TOKEN", TOKEN)
  upstream = vi.fn(async () => Response.json({ canaries: [LEAKY] }))
  vi.stubGlobal("fetch", upstream)
  logs = []
  for (const k of ["log", "warn", "error", "info", "debug"] as const) vi.spyOn(console, k).mockImplementation((...a) => void logs.push(a.map(String).join(" ")))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const SAME = { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" }
const req = (path: string, method = "GET", body?: string, headers: Record<string, string> = SAME) => new Request(`http://localhost/api/canaries${path}`, { method, headers, body })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

const list = async () => (await import("@/app/api/canaries/route")).GET(req(""))
const mint = async (body: unknown, headers?: Record<string, string>) => (await import("@/app/api/canaries/route")).POST(req("", "POST", typeof body === "string" ? body : JSON.stringify(body), headers))
const detail = async (id: string) => (await import("@/app/api/canaries/[id]/route")).GET(req("/x"), ctx(id))
const revoke = async (id: string, headers?: Record<string, string>) => (await import("@/app/api/canaries/[id]/route")).DELETE(req("/x", "DELETE", undefined, headers), ctx(id))
const hits = async (id: string, query = "") => (await import("@/app/api/canaries/[id]/hits/route")).GET(req(`/x/hits${query}`), ctx(id))
const status = async () => (await import("@/app/api/canaries/status/route")).GET()

const MINT = { type: "credential", label: "app-database", username: "svc", placements: [{ service: "ftp", location: "/backup/.env" }] }
const BAD_IDS = ["", "..", "../analyst", "a/b", "a%2fb", "A", "a--b", "-a", "a-", "a?x=1", "a#b", "a.b", "a\n", "é", "a".repeat(64)]

describe("canary configuration", () => {
  it("is off without a URL and needs a token", () => {
    expect(canaryConfig({})).toBeNull()
    expect(canaryConfig({ GIDEON_CANARY_URL: "http://127.0.0.1:2117" })).toMatchObject({ ok: false })
    for (const url of ["http://127.0.0.1:2117/", "http://127.0.0.1:2117/canaries"])
      expect(canaryConfig({ GIDEON_CANARY_URL: url, GIDEON_CANARY_TOKEN: "x" })).toMatchObject({ ok: true, config: { url: "http://127.0.0.1:2117/canaries" } })
  })

  it("reports only whether it is set up", async () => {
    expect(await (await status()).json()).toEqual({ enabled: true, ready: true })
    vi.stubEnv("GIDEON_CANARY_TOKEN", "")
    expect(await (await status()).json()).toEqual({ enabled: true, ready: false })
    vi.stubEnv("GIDEON_CANARY_URL", "")
    expect(await (await status()).json()).toEqual({ enabled: false, ready: false })
    for (const res of [await list(), await mint(MINT), await detail("a"), await revoke("a"), await hits("a")]) expect(res.status).toBe(404)
    expect(upstream).not.toHaveBeenCalled()
  })
})

describe("canary proxy", () => {
  it("sends the token only to gideon, and never follows a redirect", async () => {
    await list()
    const [url, init] = upstream.mock.calls[0]
    expect(url).toBe("http://127.0.0.1:2117/canaries")
    expect(init).toMatchObject({ redirect: "error", cache: "no-store", headers: { Authorization: `Bearer ${TOKEN}` } })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it("passes a new value on once, and nowhere else", async () => {
    upstream.mockImplementation(async () => Response.json({ ...LEAKY, extra: TOKEN }, { status: 201 }))
    const res = await mint({ ...MINT, extra: "dropped" })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ ...META, revokedAt: null, username: "svc", password: VALUE })
    expect(JSON.parse(String(upstream.mock.calls[0][1].body))).toEqual(MINT)
    expect(logs.join("\n")).not.toContain(VALUE)

    const answers = [
      [() => list(), { canaries: [LEAKY] }],
      [() => detail("app-database"), LEAKY],
      [() => hits("app-database"), { hits: [{ ...EVENT, Password: VALUE, value: VALUE, Canary: { ...EVENT.Canary, Value: VALUE } }] }],
    ] as const
    for (const [ask, body] of answers) {
      upstream.mockImplementation(async () => Response.json(body))
      const res = await ask()
      const text = await res.text()
      expect(res.status).toBe(200)
      expect(text).toContain(body === LEAKY || "canaries" in body ? "app-database" : "203.0.113.7")
      expect(text).not.toContain(VALUE)
    }
    expect(logs.join("\n")).not.toContain(VALUE)
  })

  it("never lets the token or an upstream text into an answer or a log", async () => {
    const calls = [list, () => mint(MINT), () => detail("a"), () => revoke("a"), () => hits("a")]
    const bad: (() => Promise<Response>)[] = [
      async () => Response.json({ error: `${TOKEN} ${VALUE}` }, { status: 400 }),
      async () => new Response(`${TOKEN} ${VALUE}`, { status: 401 }),
      async () => Response.json({ error: `${TOKEN} ${VALUE}` }, { status: 500 }),
      async () => new Response(`${TOKEN} ${VALUE}`, { status: 200 }),
      async () => Response.json([TOKEN, VALUE], { status: 201 }),
      async () => { throw new Error(`connect ${TOKEN} ${VALUE}`) },
    ]
    for (const answer of bad)
      for (const call of calls) {
        upstream.mockImplementation(answer)
        const res = await call()
        const all = (await res.text()) + JSON.stringify([...res.headers])
        expect(res.headers.get("cache-control")).toBe("no-store")
        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(all).not.toMatch(new RegExp(`${TOKEN}|${VALUE}`))
      }
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${VALUE}`))
  })

  it("is never cached", async () => {
    const good = [await list(), await status()]
    upstream.mockImplementation(async () => Response.json({ ...META, password: VALUE, username: "svc" }, { status: 201 }))
    good.push(await mint(MINT))
    upstream.mockImplementation(async () => new Response(null, { status: 204 }))
    good.push(await revoke("app-database"))
    upstream.mockImplementation(async () => Response.json(META))
    good.push(await detail("app-database"))
    expect(good.map((r) => r.status)).toEqual([200, 200, 201, 204, 200])
    for (const r of good) expect(r.headers.get("cache-control")).toBe("no-store")
  })

  it("refuses a bad ID before any request", async () => {
    for (const id of BAD_IDS) {
      expect(isCanaryId(id), id).toBe(false)
      vi.resetModules()
      for (const call of [detail, revoke, hits]) expect((await call(id)).status, id).toBe(404)
    }
    expect(upstream).not.toHaveBeenCalled()
    for (const id of ["a", "app-database", "canary-0123456789abcdef", "a".repeat(63)]) expect(isCanaryId(id), id).toBe(true)
  })

  it("builds the path from the ID, and checks the limit", async () => {
    upstream.mockImplementation(async () => Response.json({ hits: [EVENT] }))
    await hits("app-database", "?limit=5")
    await hits("app-database")
    expect(upstream.mock.calls.map((c) => c[0])).toEqual(["http://127.0.0.1:2117/canaries/app-database/hits?limit=5", "http://127.0.0.1:2117/canaries/app-database/hits?limit=100"])
    for (const q of ["0", "101", "-1", "1e1", "x", "5%26a=b"]) expect((await hits("app-database", `?limit=${q}`)).status, q).toBe(400)
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  it("refuses cross-site writes, other content types and oversized or malformed bodies", async () => {
    const evil = { ...SAME, origin: "https://evil.example.com", "sec-fetch-site": "cross-site" }
    expect((await mint(MINT, evil)).status).toBe(403)
    expect((await revoke("a", evil)).status).toBe(403)
    expect((await mint(MINT, { ...SAME, "content-type": "text/plain" })).status).toBe(415)
    expect((await revoke("a", { ...SAME, "content-type": "text/plain" })).status).toBe(415)
    const big = JSON.stringify({ ...MINT, pad: "x".repeat(MAX_CANARY_BODY) })
    expect((await mint(big)).status).toBe(413)
    expect((await mint(big, { ...SAME, "content-length": String(big.length) })).status).toBe(413)
    for (const body of ["", "{", "[]", "null", { ...MINT, type: "toString" }]) expect((await mint(body)).status).toBe(400)
    expect(upstream).not.toHaveBeenCalled()
  })

  it.each([
    [400, { error: "x" }, 400, "invalid"],
    [401, null, 502, "unauthorized"],
    [404, { error: "x" }, 502, "misconfigured"],
    [409, { error: "x" }, 409, "exists"],
    [413, { error: "x" }, 413, "too_large"],
    [429, { error: "x" }, 429, "rate_limited"],
    [503, { error: "x" }, 503, "unavailable"],
    [302, null, 502, "misconfigured"],
  ])("maps gideon's %i when creating", async (code, body, want, name) => {
    upstream.mockImplementation(async () => new Response(body && JSON.stringify(body), { status: code, headers: { "retry-after": "60" } }))
    const res = await mint(MINT)
    expect(res.status).toBe(want)
    expect(await res.json()).toMatchObject({ code: name })
    expect(res.headers.get("retry-after")).toBe(want === 429 || want === 503 ? "60" : null)
  })

  it("tells an unknown canary from a wrong URL, and a timeout from no connection", async () => {
    upstream.mockImplementation(async () => Response.json({ error: "x" }, { status: 404 }))
    expect((await revoke("gone")).status).toBe(404)
    upstream.mockImplementation(async () => new Response("404 page not found", { status: 404 }))
    expect((await revoke("gone")).status).toBe(502)
    const never = (_: unknown, init?: RequestInit) => new Promise<Response>((_, no) => init!.signal!.addEventListener("abort", () => no(new Error("aborted"))))
    expect(await listCanaries({ fetch: never as typeof fetch, timeoutMs: 5 })).toMatchObject({ code: "timeout" })
    expect(await listCanaries({ fetch: async () => { throw new Error("refused") } })).toMatchObject({ code: "unreachable" })
  })

  it("can still revoke a canary called status", async () => {
    upstream.mockImplementation(async () => new Response(null, { status: 204 }))
    const { DELETE } = await import("@/app/api/canaries/status/route")
    expect((await DELETE(req("/status", "DELETE"))).status).toBe(204)
    expect(upstream.mock.calls[0]).toMatchObject(["http://127.0.0.1:2117/canaries/status", { method: "DELETE" }])
  })

  it("limits reads", async () => {
    const statuses: number[] = []
    for (let i = 0; i < 21; i++) statuses.push((await list()).status)
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true)
    expect(statuses[20]).toBe(429)
    expect(upstream).toHaveBeenCalledTimes(20)
  })
})

describe("canary data", () => {
  it("accepts what gideon would", () => {
    expect(parseMint({ type: "url", label: " Q3 report " })).toEqual({ type: "url", label: "Q3 report", placements: [] })
    const bad = [
      { label: "x" }, { type: "url", label: "" }, { type: "url", label: "a\nb" }, { type: "url", label: "a\u202eb" }, { type: "url", label: "x".repeat(101) },
      { type: "url", label: "x", username: "svc" }, { type: "credential", label: "x", username: "-svc" }, { type: "credential", label: "x", username: 5 },
      { type: "url", label: "x", placements: "ftp" }, { type: "url", label: "x", placements: [{ service: "ftp" }] }, { type: "url", label: "x", placements: [null] },
      { type: "url", label: "x", placements: [{ service: "ftp", location: "x".repeat(201) }] },
      { type: "url", label: "x", placements: Array(MAX_PLACEMENTS + 1).fill({ service: "a", location: "b" }) },
    ]
    for (const b of bad) expect(parseMint(b), JSON.stringify(b)).toBeNull()
  })

  it("reads malformed answers safely", () => {
    for (const v of [null, 1, "x", [], {}, { id: "../x", type: "url" }, { id: "a" }]) {
      expect(readCanary(v)).toBeNull()
      expect(readMinted(v)).toBeNull()
    }
    expect(readMinted({ id: "a", type: "url" })).toBeNull()
    expect(readMinted({ id: "a", type: "url", value: "/share/x" })).toMatchObject({ value: "/share/x" })
    expect(readCanary({ id: "a", type: "url", hitCount: "7", placements: [1, { service: 2 }] })).toMatchObject({ hitCount: 0, placements: [{ service: "", location: "" }] })
    expect(readHit({ ID: "x" })).toBeNull()
  })

  it("recognizes the event, in the log and on the live stream", () => {
    const live = toLiveEvent({ msg: "New Event", event: EVENT })!
    expect(live.extra).toBeUndefined()
    const e = live.event
    expect(canaryOf(e)).toMatchObject({ id: "app-database", where: "ssh_login", first: true, revoked: false })
    expect(eventSummary(e)).toBe("app-database · ssh_login")
    expect(isAnnotation(e)).toBe(true) // the login itself is already counted
    for (const q of ["/backup/.env", "SSH_LOGIN", "app-data"]) expect(searchMatcher(q)(e), q).toBe(true)
    expect(canaryOf({ ...e, Msg: "New Event" })).toBeNull()
    expect(canaryOf({ ...e, Canary: "x" })).toBeNull()
    expect(eventSummary({ ...e, Canary: undefined } as GideonEvent)).toBe("Canary triggered")
  })
})

describe("canary dev mock", () => {
  const load = () => import("@/app/api/dev/mock-canary/canaries/[[...path]]/route")
  type MockReq = Parameters<Awaited<ReturnType<typeof load>>["GET"]>[0]
  const call = async (method: "GET" | "POST" | "DELETE", path?: string[], body?: unknown, token = TOKEN) => {
    const { NextRequest } = await import("next/server")
    const request = new NextRequest("http://localhost/x", { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return (await load())[method](request as MockReq, { params: Promise.resolve({ path }) })
  }

  it("answers 404 outside next dev with its flag", async () => {
    for (const [env, flag] of [["production", "1"], ["development", ""], ["test", "1"]]) {
      vi.stubEnv("NODE_ENV", env)
      vi.stubEnv("DASHBOARD_DEV_MOCK_CANARY", flag)
      for (const m of ["GET", "POST", "DELETE"] as const) expect((await call(m)).status, `${env} ${m}`).toBe(404)
    }
  })

  it("has a value only in the answer that creates it", async () => {
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_CANARY", "1")
    expect((await call("GET", undefined, undefined, "wrong")).status).toBe(401)
    const made = await call("POST", undefined, { type: "api_key", label: "Billing API" })
    expect(made.status).toBe(201)
    const { value, ...meta } = await made.json()
    expect(value).toMatch(/EXAMPLE/)
    expect((await call("POST", undefined, { type: "url", label: "billing api" })).status).toBe(409)
    for (const path of [undefined, ["billing-api"], ["billing-api", "hits"]]) expect(await (await call("GET", path)).text()).not.toContain(value)
    expect(await (await call("GET", ["billing-api"])).json()).toEqual(meta)
    expect((await call("DELETE", ["billing-api"])).status).toBe(204)
    expect(await (await call("GET", ["billing-api"])).json()).toMatchObject({ revokedAt: expect.any(String) })
    const { hits } = await (await call("GET", ["app-database", "hits"])).json()
    expect(hits).toHaveLength(3)
    for (const h of hits) expect(h.SourceIp).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./)
  })
})
