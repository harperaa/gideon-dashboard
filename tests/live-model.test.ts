import { describe, expect, it } from "vitest"
import { addLiveTotals, liveViewMatcher, MAX_LIVE_EVENT_BYTES, parseLiveData, toLiveEvent, type LiveEvent } from "@/lib/live"
import { liveConfig, parseRetryAfter } from "@/lib/server/live/upstream"
import type { GideonEvent } from "@/lib/types"

const NOW = "2026-01-02T03:04:05Z"

function ev(over: Partial<GideonEvent> = {}): GideonEvent {
  return toLiveEvent({ Protocol: "SSH", DateTime: NOW, SourceIp: "192.0.2.10", ...over })!.event
}

describe("toLiveEvent", () => {
  it("accepts gideon's log line or a bare event, and keeps unknown fields in `extra`", () => {
    const raw = { Protocol: "SSH", DateTime: NOW, Command: "ls", SampleSha256: "0".repeat(64), Analysis: { verdict: "x" } }
    const wrapped = toLiveEvent({ level: "info", msg: "New Event", event: raw })
    const bare = toLiveEvent(raw)
    expect(wrapped).toEqual(bare)
    expect(bare?.event.Command).toBe("ls")
    expect(bare?.extra).toEqual({ SampleSha256: "0".repeat(64), Analysis: { verdict: "x" } })
    // Known fields never land in `extra`, and an event without new fields has none.
    expect(toLiveEvent({ Protocol: "SSH", DateTime: NOW })).not.toHaveProperty("extra")
  })

  it("coerces known fields of the wrong type and ignores a sent Kind", () => {
    const e = toLiveEvent({ Protocol: "SSH", DateTime: NOW, Command: { $gt: 1 }, User: 42, Kind: "HTTP", Metadata: { a: "1", b: 2 }, HeadersMap: { X: ["1", 2] } })
    expect(e?.event.Command).toBe("")
    expect(e?.event.User).toBe("")
    expect(e?.event.Kind).toBeUndefined()
    expect(e?.event.Metadata).toEqual({ a: "1" })
    expect(e?.event.HeadersMap).toEqual({ X: ["1"] })
    expect(e?.extra).toBeUndefined()
  })

  it("rejects non-events: no protocol, no or bad time, not an object", () => {
    expect(toLiveEvent({ DateTime: NOW })).toBeNull()
    expect(toLiveEvent({ Protocol: "SSH" })).toBeNull()
    expect(toLiveEvent({ Protocol: "SSH", DateTime: "yesterday-ish" })).toBeNull()
    expect(toLiveEvent([1, 2])).toBeNull()
    expect(toLiveEvent("x")).toBeNull()
    expect(toLiveEvent(null)).toBeNull()
  })

  it("never copies __proto__ into extra", () => {
    const e = toLiveEvent(JSON.parse(`{"Protocol":"SSH","DateTime":"${NOW}","__proto__":{"polluted":true}}`))
    expect(e?.extra).toBeUndefined()
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe("parseLiveData", () => {
  it("parses JSON and drops what is too large or unreadable", () => {
    expect(parseLiveData(JSON.stringify({ Protocol: "SSH", DateTime: NOW }))?.event.Protocol).toBe("SSH")
    expect(parseLiveData("{not json")).toBeNull()
    const big = JSON.stringify({ Protocol: "SSH", DateTime: NOW, Body: "a".repeat(MAX_LIVE_EVENT_BYTES) })
    expect(parseLiveData(big)).toBeNull()
    // The cap is in bytes, not characters.
    const wide = JSON.stringify({ Protocol: "SSH", DateTime: NOW, Body: "é".repeat(MAX_LIVE_EVENT_BYTES / 2) })
    expect(wide.length).toBeLessThan(MAX_LIVE_EVENT_BYTES * 1.01)
    expect(parseLiveData(wide)).toBeNull()
  })
})

describe("liveViewMatcher", () => {
  const live = (over: Partial<GideonEvent>, geo?: LiveEvent["geo"]): LiveEvent => ({ event: ev(over), geo })

  it("applies the events page's filters to live events", () => {
    const m = liveViewMatcher({ range: "7d", protocol: "SSH", status: "Interaction", sort: "bytes", dir: "asc" })
    expect(m(live({ Status: "Interaction" }))).toBe(true)
    expect(m(live({ Status: "Start" }))).toBe(false)
    expect(m(live({ Protocol: "HTTP", Status: "Interaction" }))).toBe(false)
    // Kind, not raw protocol: an LLM-backed SSH service is SSH-LLM.
    const llm = live({ Status: "Interaction" })
    llm.event.Kind = "SSH-LLM" // as the server's enrichment sets it
    expect(m(llm)).toBe(false)
  })

  it("matches field, time, country and ASN filters", () => {
    expect(liveViewMatcher({ ip: "192.0.2.10" })(live({}))).toBe(true)
    expect(liveViewMatcher({ ip: "192.0.2.11" })(live({}))).toBe(false)
    expect(liveViewMatcher({ to: String(Date.parse(NOW)) })(live({}))).toBe(false)
    expect(liveViewMatcher({ country: "DE" })(live({}, { country: "DE" }))).toBe(true)
    expect(liveViewMatcher({ country: "DE" })(live({}, { country: "FR" }))).toBe(false)
    expect(liveViewMatcher({ country: "DE" })(live({}))).toBe(false)
    expect(liveViewMatcher({ asn: "AS64500" })(live({}, { asn: "AS64500" }))).toBe(true)
  })

  it("leaves the search to the server relay", () => {
    expect(liveViewMatcher({ q: "nothing-matches-this" })(live({}))).toBe(true)
  })
})

describe("addLiveTotals", () => {
  it("counts events, logins, commands and new sessions, but not unique IPs", () => {
    let t = {}
    t = addLiveTotals(t, ev({ Status: "Start", ID: "s1", User: "root", Password: "x" }))
    t = addLiveTotals(t, ev({ Status: "Interaction", ID: "s1", Command: "ls" }))
    t = addLiveTotals(t, ev({ Protocol: "HTTP", RequestURI: "/" }))
    expect(t).toEqual({ events: 3, credentials: 1, commands: 1, sessions: 1 })
  })
})

describe("liveConfig", () => {
  it("is off without a URL", () => {
    expect(liveConfig({})).toBeNull()
    expect(liveConfig({ GIDEON_LIVE_EVENTS_URL: "  " })).toBeNull()
  })

  it("appends /events and keeps the token out of the URL and label", () => {
    const r = liveConfig({ GIDEON_LIVE_EVENTS_URL: "http://127.0.0.1:2113", GIDEON_LIVE_EVENTS_TOKEN: "tok" })
    expect(r).toEqual({ ok: true, config: { url: "http://127.0.0.1:2113/events", token: "tok", label: "http://127.0.0.1:2113/events" } })
    const full = liveConfig({ GIDEON_LIVE_EVENTS_URL: "https://live.example.com/base/events/" })
    expect(full?.ok && full.config.url).toBe("https://live.example.com/base/events")
  })

  it("accepts only http(s) without credentials, query or fragment, and never echoes the value", () => {
    for (const bad of ["ftp://live.example.com", "javascript:alert(1)", "not a url", "http://user:secret-pass@live.example.com", "http://live.example.com/?token=secret-pass", "http://live.example.com/#secret-pass"]) {
      const r = liveConfig({ GIDEON_LIVE_EVENTS_URL: bad })
      expect(r?.ok, bad).toBe(false)
      if (r && !r.ok) expect(r.error).not.toContain("secret-pass")
    }
  })
})

describe("parseRetryAfter", () => {
  it("reads seconds or a date, clamped to 1 s – 10 min", () => {
    const now = Date.parse(NOW)
    expect(parseRetryAfter("16", now)).toBe(16_000)
    expect(parseRetryAfter("0", now)).toBe(1_000)
    expect(parseRetryAfter("99999", now)).toBe(600_000)
    expect(parseRetryAfter(new Date(now + 30_000).toUTCString(), now)).toBe(30_000)
    expect(parseRetryAfter(null, now)).toBeNull()
    expect(parseRetryAfter("soon", now)).toBeNull()
  })
})
