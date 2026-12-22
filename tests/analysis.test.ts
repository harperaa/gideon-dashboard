import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { analysisOf, enrichmentOf, topScore, type EventContext } from "@/lib/analysis"
import { artifactOf } from "@/lib/artifacts"
import { eventSummary } from "@/lib/event-sort"
import { addLiveTotals, toLiveEvent } from "@/lib/live"
import type { GideonEvent, IpProfile, SessionDetail, Stats } from "@/lib/types"

// Analyst output and IP enrichment, from the log to the API. Documentation IPs only.

const T = Date.now() - 30 * 60_000
const at = (s: number) => new Date(T + s * 1000).toISOString().replace(/\.\d+Z$/, "Z")
const SHA = "ab".repeat(32)
const IP = "203.0.113.7"

function ev(e: Partial<GideonEvent>): GideonEvent {
  return {
    DateTime: at(0), RemoteAddr: "", Protocol: "", Command: "", CommandOutput: "", Status: "Stateless", Msg: "", ID: "", Environ: "",
    User: "", Password: "", Client: "", Headers: "", Cookies: "", UserAgent: "", HostHTTPRequest: "", Body: "", HTTPMethod: "",
    RequestURI: "", Description: "", SourceIp: "", SourcePort: "", TLSServerName: "", Handler: "",
    ...e,
  }
}
const SSH = { Protocol: "SSH", SourceIp: IP, ID: "ssh-1", Description: "SSH decoy" }
const WEB = { Protocol: "HTTP", SourceIp: "198.51.100.8", Description: "Web decoy" }
const TRAFFIC = [
  ev({ ...SSH, DateTime: at(0), Status: "Start", Msg: "New SSH Session", User: "root", Password: "root" }),
  ev({ ...SSH, DateTime: at(5), Status: "Interaction", Command: "id" }),
  ev({ ...SSH, DateTime: at(9), Status: "End", Msg: "End SSH Session" }),
  ev({ ...WEB, DateTime: at(10), ID: "req-1", HTTPMethod: "GET", RequestURI: "/one" }),
  ev({ ...WEB, DateTime: at(11), ID: "req-2", HTTPMethod: "GET", RequestURI: "/two" }),
  ev({ ...WEB, DateTime: at(12), ID: "req-2", Msg: "Artifact captured", Artifact: { SHA256: SHA, Size: 5 } }),
]
const ADDED = [
  ev({ ...SSH, DateTime: at(100), Msg: "Session analysis", Analysis: { Status: "ok", Summary: "first pass", Risk: "low" } }),
  ev({ ...SSH, DateTime: at(200), Msg: "Session analysis", Analysis: { Status: "ok", Summary: "second pass", Risk: "high", IOCs: ["evil[.]example"] } }),
  ev({ ...WEB, DateTime: at(201), ID: "req-1", Msg: "Session analysis", Analysis: { Status: "ok", Summary: "two requests", RelatedIDs: ["req-2"] } }),
  ev({ DateTime: at(202), Msg: "Artifact analysis", Artifact: { SHA256: SHA, Size: 5 }, Analysis: { Status: "ok", Summary: "a script" } }),
  ev({ DateTime: at(203), Msg: "IP enrichment", SourceIp: IP, Enrichment: { ASN: 64500, ASOrg: "Example Net", ReverseDNS: ["a.example.net"], Reputation: [{ Source: "list", Score: 80 }] } }),
  ev({ DateTime: at(204), Msg: "IP enrichment", SourceIp: IP, Enrichment: "malformed" }),
  ev({ DateTime: at(205), Msg: "Session analysis", ID: "ssh-1", Protocol: "SSH", Analysis: null }),
  ev({ DateTime: at(206), Msg: "Detonation", ID: "job-1", Artifact: { SHA256: SHA }, Detonation: { Status: "completed", Verdict: "suspicious" } }),
  ev({ DateTime: at(207), Msg: "Detonation analysis", ID: "job-1", Artifact: { SHA256: SHA }, Analysis: { Status: "ok", Summary: "ran in a sandbox" } }),
]

let dir: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "analysis-"))
  await fs.writeFile(path.join(dir, "gideon.log"), [...TRAFFIC, ...ADDED].map((e) => JSON.stringify({ msg: "New Event", event: e })).join("\n") + "\n")
  await fs.mkdir(path.join(dir, "services"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function env(over: Record<string, string> = {}) {
  vi.resetModules()
  const all = { GIDEON_LOG_FILE: path.join(dir, "gideon.log"), GIDEON_SERVICES_DIR: path.join(dir, "services"), GIDEON_DEMO: "false", GIDEON_ENV_FILE: path.join(dir, ".env"), DASHBOARD_DATA_DIR: dir, ...over }
  for (const [k, v] of Object.entries(all)) vi.stubEnv(k, v)
}
async function get<T>(route: "insights/context" | "insights/session" | "insights/ip" | "stats" | "events" | "artifacts", query: string, status = 200): Promise<T> {
  const { GET } = (await import(`@/app/api/${route}/route`)) as { GET: (r: NextRequest) => Promise<Response> }
  const res = await GET(new NextRequest(`http://localhost/api/${route}?${query}`))
  expect(res.status).toBe(status)
  return (await res.json()) as T
}

describe("analysisOf / enrichmentOf", () => {
  it("never throws on malformed values and keeps unknown fields as text", () => {
    for (const v of [undefined, null, "x", 1, []]) {
      expect(analysisOf({ Analysis: v })).toBeNull()
      expect(enrichmentOf({ Enrichment: v })).toBeNull()
    }
    expect(analysisOf({ Analysis: { Status: 1, Summary: {}, Techniques: "T1", IOCs: [1, null, "a"], Payloads: [null, "x", { Excerpt: 5 }], Verdict: { a: 1 } } })).toMatchObject({
      ok: false, summary: "", techniques: [], iocs: ["a"], payloads: [{ encoding: "", excerpt: "", explanation: "" }], other: [["Verdict", '{"a":1}']],
    })
    const e = enrichmentOf({ Enrichment: { ASN: -1, ReverseDNS: "x", Reputation: [{ Score: "9" }, 3], Tor: true } })
    expect(e).toMatchObject({ asn: "", reverseDns: [], reputation: [{ source: "", score: null, categories: [] }], other: [["Tor", "true"]] })
    expect(topScore(e!)).toBeNull()
  })

  it("summarises for tables, and an analysed file isn't another capture", () => {
    expect(eventSummary(ADDED[1])).toBe("[high] second pass")
    expect(eventSummary(ADDED[4])).toBe("AS64500 Example Net · a.example.net · list 80")
    expect(eventSummary(ADDED[5])).toBe("IP enrichment")
    for (const e of [ADDED[3], ADDED[7], ADDED[8]]) expect(artifactOf(e)).toBeNull()
  })
})

describe("live events", () => {
  it("accepts these events without a protocol, and doesn't count them", () => {
    const live = toLiveEvent(ADDED[4])
    expect(live?.event.Enrichment).toEqual(ADDED[4].Enrichment)
    expect(live).not.toHaveProperty("extra")
    expect(toLiveEvent(ADDED[8])?.event.Analysis).toEqual(ADDED[8].Analysis)
    expect(toLiveEvent(ev({ Msg: "x" }))).toBeNull()
    const zero = { events: 0, credentials: 0, commands: 0 } as Parameters<typeof addLiveTotals>[0]
    expect(addLiveTotals(zero, live!.event)).toBe(zero)
  })
})

describe("joins", () => {
  const context = (q: string) => get<EventContext>("insights/context", q)
  const summary = (c: EventContext) => c.analysis && analysisOf(c.analysis)?.summary

  it("finds the newest valid analysis by ID, related ID or hash, and enrichment by IP", async () => {
    env()
    expect(summary(await context("session=ssh-1"))).toBe("second pass")
    expect(summary(await context("session=req-1"))).toBe("two requests")
    expect(summary(await context("session=req-2"))).toBe("two requests")
    const file = await context(`sha256=${SHA}`)
    expect(summary(file)).toBe("a script") // not replaced by the newer sandbox analysis
    expect(analysisOf(file.detonationAnalysis!)?.summary).toBe("ran in a sandbox")
    const both = await context(`session=ssh-1&ip=${IP}`)
    expect(enrichmentOf(both.enrichment!)?.asn).toBe("AS64500")
    expect(await context("session=nope&ip=192.0.2.1")).toEqual({ analysis: null, detonationAnalysis: null, enrichment: null })
    await get("insights/context", "", 400)
    await get("insights/context", `ip=${"x".repeat(129)}`, 400)
  })

  it("adds enrichment per IP to the events table", async () => {
    env()
    const page = await get<{ total: number; enrichment: Record<string, unknown> }>("events", "range=all&withStats=1")
    expect(page.total).toBe(TRAFFIC.length + ADDED.length)
    expect(page.enrichment).toEqual({ [IP]: ADDED[4].Enrichment })
  })

  it("asks the log store for quoted, escaped values and checks the result", async () => {
    env({ GIDEON_LOKI_URL: "http://127.0.0.1:9" })
    const queries: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        queries.push(new URL(String(url)).searchParams.get("query") ?? "")
        const values = [...ADDED].reverse().map((e, i) => [String(1e18 - i), JSON.stringify({ msg: "New Event", event: e })])
        return Response.json({ status: "success", data: { result: [{ stream: {}, values }] } })
      }),
    )
    expect(summary(await context("session=ssh-1"))).toBe("second pass")
    expect(queries[0]).toContain('|= `"Msg":"Session analysis"`')
    expect(await context(`session=${encodeURIComponent('.*"} or `')}`)).toEqual({ analysis: null, detonationAnalysis: null, enrichment: null })
    expect(queries[1]).not.toContain('".*"')
  })
})

describe("traffic numbers and lists leave these events out", () => {
  it("statistics", async () => {
    env()
    const s = await get<Stats>("stats", "range=24h")
    expect(s.totals.events).toBe(TRAFFIC.length)
    expect(s.totals.uniqueIps).toBe(2)
  })
  it("session replay", async () => {
    env()
    const s = await get<SessionDetail>("insights/session", "id=ssh-1")
    expect(s.events).toHaveLength(3)
    expect(s.end).toBe(at(9))
  })
  it("attacker profile", async () => {
    env()
    const p = await get<IpProfile>("insights/ip", `ip=${IP}`)
    expect(p.total).toBe(3)
    expect(p.lastSeen).toBe(at(9))
  })
  it("captured files", async () => {
    env()
    expect((await get<{ total: number }>("artifacts", "range=all")).total).toBe(1)
  })
  it("search still finds them", async () => {
    env()
    for (const q of ["AS64500", "evil[.]example", "a.example.net"]) expect((await get<{ total: number }>("events", `range=all&q=${encodeURIComponent(q)}`)).total).toBe(1)
  })
})
