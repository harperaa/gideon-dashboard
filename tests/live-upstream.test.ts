import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { LiveEvent, LiveState } from "@/lib/live"
import { LiveUpstream, type LiveConfigResult, type UpstreamOptions } from "@/lib/server/live/upstream"

// The shared upstream connection's state machine, with a fake fetch and fake timers.

const TOKEN = "tok-SECRET-4f1c"
const CONFIG: LiveConfigResult = {
  ok: true,
  config: { url: "http://127.0.0.1:2113/events", token: TOKEN, label: "http://127.0.0.1:2113/events" },
}
const EVENT = (n: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ level: "info", msg: "New Event", event: { Protocol: "SSH", DateTime: "2026-01-02T03:04:05Z", SourceIp: "192.0.2.5", Command: `cmd-${n}`, ...extra } })

interface Stream {
  push(s: string): void
  end(): void
  signal: AbortSignal | undefined
}

/** A 200 event-stream response whose body the test writes; the request's abort errors it, as fetch does. */
function streamResponse(init: RequestInit | undefined, streams: Stream[], contentType = "text/event-stream") {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) })
  const signal = init?.signal ?? undefined
  signal?.addEventListener("abort", () => {
    try {
      ctl.error(new Error("aborted"))
    } catch {
      // already closed
    }
  })
  const enc = new TextEncoder()
  streams.push({ push: (s) => ctl.enqueue(enc.encode(s)), end: () => ctl.close(), signal })
  return new Response(body, { headers: { "Content-Type": contentType } })
}

type Reply = (init: RequestInit | undefined) => Response
const status = (code: number, headers: Record<string, string> = {}): Reply => () => new Response("no", { status: code, headers })
const fail: Reply = () => {
  throw new TypeError("fetch failed")
}

let logs: string[] = []

function setup(replies: (Reply | "stream")[], opts: Partial<UpstreamOptions> = {}) {
  const streams: Stream[] = []
  const calls: { at: number; url: string; init: RequestInit | undefined }[] = []
  let cfg: LiveConfigResult = CONFIG
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ at: Date.now(), url: String(url), init })
    const r = replies[Math.min(calls.length - 1, replies.length - 1)]
    return r === "stream" ? streamResponse(init, streams) : r(init)
  })
  const up = new LiveUpstream({ config: () => cfg, fetch: fetch as typeof globalThis.fetch, log: (m) => logs.push(m), random: () => 0, ...opts })
  const states: LiveState[] = []
  const events: LiveEvent[] = []
  const listener = { event: (e: LiveEvent) => events.push(e), status: (s: { state: LiveState }) => states.push(s.state) }
  return { up, calls, streams, states, events, listener, setConfig: (c: LiveConfigResult) => (cfg = c) }
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  logs = []
})
afterEach(() => {
  // The token never reaches a log line.
  expect(logs.join("\n")).not.toContain(TOKEN)
  vi.useRealTimers()
})

describe("LiveUpstream", () => {
  it("connects lazily with the token in a header, never following redirects", async () => {
    const t = setup(["stream"])
    await tick(1000)
    expect(t.calls).toHaveLength(0)
    t.up.subscribe(t.listener)
    await tick()
    expect(t.calls).toHaveLength(1)
    const { url, init } = t.calls[0]
    expect(url).toBe("http://127.0.0.1:2113/events")
    expect(url).not.toContain(TOKEN)
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect(init?.redirect).toBe("error")
    expect(t.states).toEqual(["connecting", "connected"])
    t.up.stop()
  })

  it("on 401 reports unauthorized and retries only slowly", async () => {
    const t = setup([status(401)])
    t.up.subscribe(t.listener)
    await tick()
    expect(t.states.at(-1)).toBe("unauthorized")
    expect(t.up.status().retryAt).toBe(Date.now() + 5 * 60_000)
    await tick(5 * 60_000 - 1)
    expect(t.calls).toHaveLength(1)
    await tick(1)
    expect(t.calls).toHaveLength(2)
    expect(logs.some((l) => l.includes("401"))).toBe(true)
    t.up.stop()
  })

  it("on 405 (or a non-event-stream answer) reports misconfigured and retries slowly", async () => {
    const t = setup([status(405)])
    t.up.subscribe(t.listener)
    await tick()
    expect(t.states.at(-1)).toBe("misconfigured")
    await tick(60_000)
    expect(t.calls).toHaveLength(1)
    t.up.stop()

    const html = setup([(init) => streamResponse(init, [], "text/html")])
    html.up.subscribe(html.listener)
    await tick()
    expect(html.states.at(-1)).toBe("misconfigured")
    html.up.stop()
  })

  it("retries a slow-retry state at once when the config changes", async () => {
    const t = setup([status(401), "stream"])
    t.up.subscribe(t.listener)
    await tick()
    expect(t.states.at(-1)).toBe("unauthorized")
    t.setConfig({ ok: true, config: { ...(CONFIG as { config: object }).config, token: "new-token" } as never })
    await tick(10_000)
    expect(t.calls).toHaveLength(2)
    expect(t.states.at(-1)).toBe("connected")
    t.up.stop()
  })

  it("on 503 waits for Retry-After (plus jitter)", async () => {
    const t = setup([status(503, { "Retry-After": "16" }), "stream"], { random: () => 0.5 })
    t.up.subscribe(t.listener)
    await tick()
    expect(t.states.at(-1)).toBe("reconnecting")
    // 16 s plus half of the up-to-1 s jitter.
    await tick(16_499)
    expect(t.calls).toHaveLength(1)
    await tick(1)
    expect(t.calls).toHaveLength(2)
    expect(t.states.at(-1)).toBe("connected")
    t.up.stop()
  })

  it("on network errors backs off exponentially with jitter, capped at 60 s", async () => {
    const t = setup([fail], { random: () => 1 })
    t.up.subscribe(t.listener)
    await tick(5 * 60_000)
    const gaps = t.calls.slice(1).map((c, i) => c.at - t.calls[i].at)
    expect(gaps.slice(0, 9)).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000, 60_000].slice(0, gaps.length))
    expect(Math.max(...gaps)).toBe(60_000)
    expect(t.states.at(-1)).toBe("reconnecting")
    t.up.stop()

    // The jitter spreads each wait over half to all of the step.
    const low = setup([fail], { random: () => 0 })
    low.up.subscribe(low.listener)
    await tick(10_000)
    expect(low.calls.slice(1, 4).map((c, i) => c.at - low.calls[i].at)).toEqual([500, 1000, 2000])
    low.up.stop()
  })

  it("repeated 503s back off even with Retry-After: 0 or a tiny value", async () => {
    for (const retryAfter of ["0", "1"]) {
      const t = setup([status(503, { "Retry-After": retryAfter })], { random: () => 0 })
      t.up.subscribe(t.listener)
      await tick(3 * 60_000)
      const gaps = t.calls.slice(1).map((c, i) => c.at - t.calls[i].at)
      // At least Retry-After (clamped to 1 s), and at least the backoff (half of 1, 2, 4 … s with this jitter), capped.
      expect(gaps.slice(0, 8)).toEqual([1000, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000])
      t.up.stop()
    }
  })

  it("503 without Retry-After uses the backoff", async () => {
    const t = setup([status(503), status(503), "stream"])
    t.up.subscribe(t.listener)
    await tick(500)
    expect(t.calls).toHaveLength(2)
    await tick(1000)
    expect(t.calls).toHaveLength(3)
    t.up.stop()
  })

  it("shares one upstream connection between every subscriber", async () => {
    const t = setup(["stream"])
    const a: LiveEvent[] = []
    const b: LiveEvent[] = []
    t.up.subscribe({ event: (e) => a.push(e), status: () => {} })
    t.up.subscribe({ event: (e) => b.push(e), status: () => {} })
    await tick()
    t.streams[0].push(`id: 1\ndata: ${EVENT(1, { SampleSha256: "ab" })}\n\n: keepalive\n\n`)
    await tick()
    await t.up.flushed()
    // A late subscriber learns the state at once and joins the same connection.
    const late: string[] = []
    t.up.subscribe({ event: () => {}, status: (s) => late.push(s.state) })
    expect(late).toEqual(["connected"])
    t.streams[0].push(`data: ${EVENT(2)}\n\n`)
    await tick()
    await t.up.flushed()
    expect(t.calls).toHaveLength(1)
    expect(a.map((e) => e.event.Command)).toEqual(["cmd-1", "cmd-2"])
    expect(b).toEqual(a)
    expect(a[0].extra).toEqual({ SampleSha256: "ab" })
    expect(t.up.subscribers).toBe(3)
    t.up.stop()
  })

  it("keeps event order through async enrichment and drops invalid events", async () => {
    let n = 0
    const t = setup(["stream"], {
      // Later events finish enrichment sooner; the order must hold anyway.
      prepare: (e) => new Promise((r) => setTimeout(() => r({ ...e, geo: { country: "DE" } }), 100 - 40 * n++)),
    })
    t.up.subscribe(t.listener)
    await tick()
    t.streams[0].push(`data: ${EVENT(1)}\n\ndata: {broken\n\ndata: ${EVENT(2)}\n\ndata: ${EVENT(3)}\n\n`)
    await tick(500)
    await t.up.flushed()
    expect(t.events.map((e) => e.event.Command)).toEqual(["cmd-1", "cmd-2", "cmd-3"])
    expect(t.events[0].geo).toEqual({ country: "DE" })
    expect(t.up.dropped).toBe(1)
    t.up.stop()
  })

  it("drops oversized events as they stream in and keeps going", async () => {
    const t = setup(["stream"])
    t.up.subscribe(t.listener)
    await tick()
    for (let i = 0; i < 100; i++) t.streams[0].push(`data: ${"x".repeat(1000)}\n`)
    t.streams[0].push(`\ndata: ${EVENT(1)}\n\n`)
    await tick()
    await t.up.flushed()
    expect(t.events.map((e) => e.event.Command)).toEqual(["cmd-1"])
    expect(t.up.dropped).toBe(1)
    t.up.stop()
  })

  it("closes the upstream a while after the last subscriber leaves", async () => {
    // (No heartbeat timeout here: the stream stays silent on purpose.)
    const t = setup(["stream"], { heartbeatMs: 60 * 60_000 })
    const off1 = t.up.subscribe(t.listener)
    await tick()
    off1()
    await tick(59_000)
    expect(t.streams[0].signal?.aborted).toBe(false)
    // Coming back within the grace period keeps the same connection.
    const off2 = t.up.subscribe(t.listener)
    await tick(5_000)
    expect(t.calls).toHaveLength(1)
    off2()
    await tick(60_000)
    expect(t.streams[0].signal?.aborted).toBe(true)
    // The next subscriber connects again.
    t.up.subscribe(t.listener)
    await tick()
    expect(t.calls).toHaveLength(2)
    t.up.stop()
  })

  it("drops a connection that goes quiet past the heartbeat timeout, and reconnects", async () => {
    const t = setup(["stream"])
    t.up.subscribe(t.listener)
    await tick()
    // Keepalives hold it open...
    for (let i = 0; i < 4; i++) {
      await tick(60_000)
      t.streams[0].push(": keepalive\n\n")
    }
    await tick()
    expect(t.calls).toHaveLength(1)
    // ...silence for 90 s doesn't.
    await tick(90_000)
    expect(t.streams[0].signal?.aborted).toBe(true)
    expect(t.states).toContain("reconnecting")
    await tick(1_000)
    expect(t.calls).toHaveLength(2)
    expect(t.states.at(-1)).toBe("connected")
    t.up.stop()
  })

  it("moves on when the abort is lost and closing the body never settles, or fails", async () => {
    for (const cancel of [() => new Promise<void>(() => {}), () => Promise.reject(new Error("no"))]) {
      const cancelled = vi.fn(cancel)
      const deaf = () => new Response(new ReadableStream({ cancel: cancelled }), { headers: { "Content-Type": "text/event-stream" } })
      const t = setup([deaf])
      t.up.subscribe(t.listener)
      await tick(90_000)
      expect(cancelled).toHaveBeenCalledTimes(1)
      expect(t.states.at(-1)).toBe("reconnecting")
      await tick(1_000)
      expect(t.calls).toHaveLength(2)
      expect(t.states.at(-1)).toBe("connected")
      t.up.stop()
      expect(cancelled).toHaveBeenCalledTimes(2)
    }
  })

  it("passes on nothing from before a stop()", async () => {
    let ready = () => {}
    const t = setup(["stream"], { prepare: (e) => new Promise((r) => (ready = () => r(e))) })
    t.up.subscribe(t.listener)
    await tick()
    t.streams[0].push(`data: ${EVENT(1)}\n\n`)
    await tick()
    t.up.stop()
    t.up.subscribe(t.listener)
    await tick()
    ready()
    await t.up.flushed()
    expect(t.events).toEqual([])
    t.up.stop()
  })

  it("reconnects when the stream ends, and reports off when the URL is removed", async () => {
    const t = setup(["stream"])
    t.up.subscribe(t.listener)
    await tick()
    t.streams[0].end()
    await tick()
    expect(t.states.at(-1)).toBe("reconnecting")
    await tick(500)
    expect(t.calls).toHaveLength(2)
    t.setConfig(null)
    expect(t.up.status()).toEqual({ state: "off" })
    t.streams[1].end()
    await tick(10_000)
    expect(t.states.at(-1)).toBe("off")
    expect(t.calls).toHaveLength(2)
  })

  it("reports a bad config as misconfigured without connecting", async () => {
    const t = setup(["stream"])
    t.setConfig({ ok: false, error: "GIDEON_LIVE_EVENTS_URL must be http or https" })
    t.up.subscribe(t.listener)
    await tick()
    expect(t.states.at(-1)).toBe("misconfigured")
    expect(t.calls).toHaveLength(0)
    t.up.stop()
  })
})
