import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { LiveUpstream } from "@/lib/server/live/upstream"

// GET /api/live (the browser relay) and the dev-only mock upstream.

const TOKEN = "tok-SECRET-9d2e"
const UPSTREAM = "http://127.0.0.1:2113"

// searchGeoIps is real unless a test makes it slow or fail.
const geoIps = vi.hoisted(() => ({ hook: null as null | (() => Promise<ReadonlySet<string> | null>) }))
vi.mock("@/lib/server/query", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/query")>()
  return { ...real, searchGeoIps: (q: string | undefined) => (geoIps.hook ? geoIps.hook() : real.searchGeoIps(q)) }
})

type G = { __liveUpstream?: LiveUpstream; __liveStreams?: { open: number } }
const g = globalThis as unknown as G

const event = (over: Record<string, string>) =>
  JSON.stringify({ msg: "New Event", event: { Protocol: "SSH", DateTime: "2026-01-02T03:04:05Z", SourceIp: "192.0.2.5", Status: "Interaction", ...over } })

/** Upstream writers, one per connection the fake gideon accepted. */
let upstreams: ReadableStreamDefaultController<Uint8Array>[] = []
let fetches: { url: string; init?: RequestInit }[] = []
let logs: string[] = []

function fakeGideon(url: string | URL | Request, init?: RequestInit) {
  fetches.push({ url: String(url), init })
  const body = new ReadableStream<Uint8Array>({ start: (c) => void upstreams.push(c) })
  init?.signal?.addEventListener("abort", () => {
    try {
      upstreams.at(-1)?.error(new Error("aborted"))
    } catch {
      // closed
    }
  })
  return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }))
}

const enc = new TextEncoder()
const send = (s: string) => upstreams.at(-1)!.enqueue(enc.encode(s))

async function route() {
  return (await import("@/app/api/live/route")).GET
}

function open(q = "", headers: Record<string, string> = {}) {
  const ac = new AbortController()
  const req = new NextRequest(`http://127.0.0.1:3000/api/live${q ? `?q=${encodeURIComponent(q)}` : ""}`, { signal: ac.signal, headers })
  return { req, abort: () => ac.abort() }
}

/** Reads the response until `done(text)` holds (or 2 s pass); returns everything read. */
async function readUntil(res: Response, done: (text: string) => boolean) {
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let text = ""
  const deadline = Date.now() + 2000
  while (!done(text) && Date.now() < deadline) {
    const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), 50))])
    if (r === null) continue
    if (r.done) break
    text += dec.decode(r.value, { stream: true })
  }
  reader.releaseLock()
  return text
}

beforeEach(() => {
  upstreams = []
  fetches = []
  logs = []
  vi.stubEnv("DASHBOARD_GEO_FILE", "")
  vi.stubEnv("GIDEON_LIVE_EVENTS_URL", UPSTREAM)
  vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", TOKEN)
  // The route holds on to this object, so it is reset in place.
  ;(g.__liveStreams ??= { open: 0 }).open = 0
  g.__liveUpstream = new LiveUpstream({ fetch: fakeGideon as typeof fetch, log: (m) => logs.push(m), idleCloseMs: 10 })
})

afterEach(() => {
  geoIps.hook = null
  g.__liveUpstream?.stop()
  vi.unstubAllEnvs()
})

describe("GET /api/live", () => {
  it("says off once and ends when no live source is configured", async () => {
    vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "")
    const res = await (await route())(open().req)
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    const text = await res.text()
    expect(text).toContain("retry: 300000")
    expect(text).toContain('event: status\ndata: {"state":"off"}')
    expect(fetches).toHaveLength(0)
  })

  it("relays events with status frames, and never sends the token or upstream URL", async () => {
    const GET = await route()
    const { req, abort } = open()
    const res = await GET(req)
    expect(res.headers.get("cache-control")).toBe("no-store, no-transform")
    let text = await readUntil(res, (t) => t.includes('"connected"'))
    send(`data: ${event({ Command: "uname -a", Extra1: "x" })}\n\n`)
    text += await readUntil(res, (t) => t.includes("uname"))
    abort()
    expect(text).toMatch(/^retry: 5000\n\n/)
    expect(text).toContain('event: status\ndata: {"state":"connected"}')
    const frame = text.split("\n\n").find((f) => f.startsWith("event: event"))!
    const relayed = JSON.parse(frame.split("\ndata: ")[1])
    expect(relayed.event.Command).toBe("uname -a")
    expect(relayed.extra).toEqual({ Extra1: "x" })
    // The token went to gideon in a header, and nowhere else.
    expect((fetches[0].init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect(fetches[0].url).not.toContain(TOKEN)
    // The browser learns neither the token nor where gideon is; logs carry the URL without credentials only.
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain("2113")
    expect(logs.join("\n")).not.toContain(TOKEN)
    expect(logs.join("\n")).toContain("connected to http://127.0.0.1:2113/events")
  })

  it("applies the global search to live events", async () => {
    const GET = await route()
    const a = open("wget")
    const b = open()
    const filtered = await GET(a.req)
    const all = await GET(b.req)
    await readUntil(filtered, (t) => t.includes('"connected"'))
    await readUntil(all, (t) => t.includes('"connected"'))
    send(`data: ${event({ Command: "uname -a" })}\n\ndata: ${event({ Command: "wget http://files.example.net/a" })}\n\n`)
    const fText = await readUntil(filtered, (t) => t.includes("wget"))
    const aText = await readUntil(all, (t) => t.includes("wget"))
    a.abort()
    b.abort()
    expect(fText).toContain("wget")
    expect(fText).not.toContain("uname")
    expect(aText).toContain("uname")
    // Both browsers shared the one upstream connection.
    expect(fetches).toHaveLength(1)
  })

  it("caps concurrent browser streams and frees a slot when one disconnects", async () => {
    const GET = await route()
    const opened = []
    for (let i = 0; i < 32; i++) {
      const o = open()
      const res = await GET(o.req)
      expect(res.status).toBe(200)
      opened.push(o)
    }
    expect(g.__liveStreams?.open).toBe(32)
    const over = await GET(open().req)
    expect(over.status).toBe(503)
    expect(over.headers.get("retry-after")).toBe("30")
    opened[0].abort()
    expect(g.__liveStreams?.open).toBe(31)
    const again = open()
    expect((await GET(again.req)).status).toBe(200)
    for (const o of [...opened, again]) o.abort()
    expect(g.__liveStreams?.open).toBe(0)
    expect(g.__liveUpstream?.subscribers).toBe(0)
    expect(fetches.length).toBeLessThanOrEqual(1)
  })

  it("holds the cap under concurrent requests that wait on the search lookup", async () => {
    const GET = await route()
    // Every request is parked in the (async) geo lookup at the same time.
    let release!: () => void
    const gate = new Promise<void>((ok) => (release = ok))
    geoIps.hook = () => gate.then(() => null)
    const reqs = Array.from({ length: 40 }, () => open("wget"))
    const pending = reqs.map((o) => GET(o.req))
    await new Promise((ok) => setTimeout(ok, 20))
    release()
    const codes = (await Promise.all(pending)).map((r) => r.status)
    expect(codes.filter((c) => c === 200)).toHaveLength(32)
    expect(codes.filter((c) => c === 503)).toHaveLength(8)
    expect(g.__liveStreams?.open).toBe(32)
    for (const o of reqs) o.abort()
    expect(g.__liveStreams?.open).toBe(0)
  })

  it("frees the slot when the search lookup fails, or the browser leaves during it", async () => {
    const GET = await route()
    geoIps.hook = () => Promise.reject(new Error("geo file unreadable"))
    await expect(GET(open("wget").req)).rejects.toThrow("geo file unreadable")
    expect(g.__liveStreams?.open).toBe(0)

    geoIps.hook = () => Promise.resolve(null)
    const gone = open("wget")
    const res = GET(gone.req)
    gone.abort()
    await res
    expect(g.__liveStreams?.open).toBe(0)
    expect(g.__liveUpstream?.subscribers).toBe(0)
  })

  it("refuses non-fetch destinations (an <img> or <iframe> can't hold a slot)", async () => {
    const GET = await route()
    for (const dest of ["image", "iframe", "document", "script"]) {
      expect((await GET(open("", { "Sec-Fetch-Dest": dest }).req)).status).toBe(403)
    }
    expect(g.__liveStreams?.open).toBe(0)
    // EventSource and fetch send "empty"; older clients send nothing.
    const ok = open("", { "Sec-Fetch-Dest": "empty" })
    expect((await GET(ok.req)).status).toBe(200)
    const none = open()
    expect((await GET(none.req)).status).toBe(200)
    ok.abort()
    none.abort()
    expect(g.__liveStreams?.open).toBe(0)
  })
})

describe("dev mock upstream", () => {
  async function mock(mode: string, init: { token?: string; query?: string } = {}) {
    const { GET } = await import("@/app/api/dev/mock-live/[mode]/events/route")
    const headers: Record<string, string> = init.token ? { Authorization: `Bearer ${init.token}` } : {}
    const ac = new AbortController()
    const req = new NextRequest(`http://127.0.0.1:3000/api/dev/mock-live/${mode}/events${init.query ?? ""}`, { headers, signal: ac.signal })
    const res = await GET(req, { params: Promise.resolve({ mode }) })
    return { res, abort: () => ac.abort() }
  }

  it("is 404 in production builds, even with the flag", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("DASHBOARD_DEV_MOCK_LIVE", "1")
    expect((await mock("ok", { token: TOKEN })).res.status).toBe(404)
  })

  it("is 404 under dev without the flag", async () => {
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_LIVE", "")
    expect((await mock("ok", { token: TOKEN })).res.status).toBe(404)
  })

  describe("enabled", () => {
    beforeEach(() => {
      vi.stubEnv("NODE_ENV", "development")
      vi.stubEnv("DASHBOARD_DEV_MOCK_LIVE", "1")
    })

    it("answers 401 for a missing, wrong or URL-borne token", async () => {
      expect((await mock("ok")).res.status).toBe(401)
      expect((await mock("ok", { token: "wrong" })).res.status).toBe(401)
      expect((await mock("ok", { token: TOKEN, query: `?token=${TOKEN}` })).res.status).toBe(401)
    })

    it("answers 503 with Retry-After in busy mode, and 404 for an unknown mode", async () => {
      const { res } = await mock("busy", { token: TOKEN })
      expect(res.status).toBe(503)
      expect(res.headers.get("retry-after")).toBe("5")
      expect((await mock("nope", { token: TOKEN })).res.status).toBe(404)
    })

    it("streams synthetic events the relay accepts", async () => {
      const { res, abort } = await mock("ok", { token: TOKEN })
      expect(res.status).toBe(200)
      expect(res.headers.get("content-type")).toContain("text/event-stream")
      const text = await readUntil(res, (t) => t.includes("\n\n"))
      abort()
      await res.body?.cancel().catch(() => {})
      const { parseLiveData } = await import("@/lib/live")
      const data = text.split("\n").find((l) => l.startsWith("data: "))!.slice(6)
      const e = parseLiveData(data)
      expect(e?.event.Protocol).toBeTruthy()
      // Only documentation addresses when no geo file is loaded.
      expect(e?.event.SourceIp).toMatch(/^(192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|2001:db8:)/)
    })
  })
})
