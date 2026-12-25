import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { artifactOf, artifactSize, artifactUrls } from "@/lib/artifacts"
import { isCredential } from "@/lib/event-facts"
import { eventSummary } from "@/lib/event-sort"
import { toLiveEvent } from "@/lib/live"
import { PROTOCOL_KINDS, protocolColor } from "@/lib/protocols"
import type { GideonEvent, IpProfile, SessionDetail, Stats } from "@/lib/types"

// Captured files and FTP sessions, from the log to the API. Documentation IPs only.

const T = Date.now() - 30 * 60_000
const at = (s: number) => new Date(T + s * 1000).toISOString().replace(/\.\d+Z$/, "Z")
const sha = (c: string) => c.repeat(64)

function ev(e: Partial<GideonEvent>): GideonEvent {
  return {
    DateTime: at(0), RemoteAddr: "", Protocol: "SSH", Command: "", CommandOutput: "", Status: "Stateless", Msg: "", ID: "", Environ: "",
    User: "", Password: "", Client: "", Headers: "", Cookies: "", UserAgent: "", HostHTTPRequest: "", Body: "", HTTPMethod: "",
    RequestURI: "", Description: "", SourceIp: "", SourcePort: "", TLSServerName: "", Handler: "",
    ...e,
  }
}
const file = (over: Partial<GideonEvent>, a: Record<string, unknown>) =>
  ev({ Msg: "Artifact captured", ...over, Artifact: { MD5: "0".repeat(32), MimeType: "text/plain", Truncated: false, Stored: true, ...a } })

const FTP = { Protocol: "FTP", SourceIp: "203.0.113.7", ID: "ftp-1", Description: "FTP decoy" }
const WEB = { Protocol: "HTTP", SourceIp: "198.51.100.8", Description: "Web decoy" }
// In log order; several share one second, as gideon's timestamps have no fraction.
const LOG: GideonEvent[] = [
  file({ ...WEB, DateTime: at(0), ID: "req-1" }, { SHA256: sha("a"), Size: 9, Source: "http_body" }), // before its request
  ev({ ...WEB, DateTime: at(0), ID: "req-1", HTTPMethod: "POST", RequestURI: "/one" }),
  ev({ ...WEB, DateTime: at(1), ID: "req-2", HTTPMethod: "POST", RequestURI: "/two" }),
  file({ ...WEB, DateTime: at(5), ID: "req-2" }, { SHA256: sha("b"), Size: 100, Source: "http_upload", MimeType: "application/gzip" }), // after it
  ev({ ...FTP, DateTime: at(10), Status: "Start", Msg: "New FTP Session" }),
  ev({ ...FTP, DateTime: at(10), Msg: "New FTP Login Attempt", User: "ftp", Password: "ftp" }),
  ev({ ...FTP, DateTime: at(10), Status: "Interaction", User: "ftp", Command: "STOR /incoming/x", CommandRaw: "STOR x", Severity: "high" }),
  file({ ...FTP, DateTime: at(10), User: "ftp" }, { SHA256: sha("c"), Size: 20, Source: "ftp_upload" }),
  ev({ ...FTP, DateTime: at(10), Status: "End", Msg: "End FTP Session", User: "ftp" }),
  ev({ DateTime: at(20), SourceIp: "192.0.2.9", ID: "ssh-1", Status: "Interaction", Command: "sh -c x", ArtifactURLs: ["http://192.0.2.1/payload"] }),
  ev({ DateTime: at(21), SourceIp: "192.0.2.9", ID: "ssh-1", Msg: "Artifact captured", Artifact: "not an object" }),
]

let dir: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "artifacts-"))
  await fs.writeFile(path.join(dir, "gideon.log"), LOG.map((e) => JSON.stringify({ msg: "New Event", event: e })).join("\n") + "\n")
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
type Page = { total: number; items: GideonEvent[]; nextCursor: string | null }
async function artifacts(query: string) {
  const { GET } = await import("@/app/api/artifacts/route")
  const res = await GET(new NextRequest(`http://localhost/api/artifacts?range=all&${query}`))
  expect(res.status).toBe(200)
  return (await res.json()) as Page
}
const hashes = (p: Page) => p.items.map((e) => artifactOf(e)!.sha256[0]).join("")

describe("artifactOf / artifactUrls", () => {
  it("reads the contract's fields and keeps unknown ones as text", () => {
    const a = artifactOf(file({}, { SHA256: sha("a"), Size: 0, Source: "ftp_upload", Family: "x", Score: { n: 1 } }))
    expect(a).toMatchObject({ sha256: sha("a"), ssdeep: "", size: 0, source: "ftp_upload", truncated: false, stored: true })
    expect(a?.other).toEqual([["Family", "x"], ["Score", '{"n":1}']])
    expect(artifactSize(0)).toBe("0 B")
    expect(artifactSize(null)).toBe("")
  })

  it("never throws on malformed values", () => {
    for (const Artifact of [undefined, null, "x", 1, [], {}, { SHA256: 5 }, { SHA256: "" }]) expect(artifactOf({ Artifact })).toBeNull()
    expect(artifactOf({ Artifact: { SHA256: "x", Size: "9", Truncated: "yes", MD5: {} } })).toMatchObject({ size: null, truncated: null, md5: "" })
    for (const ArtifactURLs of [undefined, null, "http://192.0.2.1/a", { 0: "x" }]) expect(artifactUrls({ ArtifactURLs })).toEqual([])
    expect(artifactUrls({ ArtifactURLs: ["a", 1, null, "", "b"] })).toEqual(["a", "b"])
  })
})

describe("artifacts API", () => {
  it("lists only valid captured files, newest first", async () => {
    env()
    const p = await artifacts("")
    expect(p.total).toBe(3)
    expect(hashes(p)).toBe("cba")
  })

  it("sorts by an artifact column, numerically for size, and ignores unknown columns", async () => {
    env()
    expect(hashes(await artifacts("sort=size&dir=asc"))).toBe("acb")
    expect(hashes(await artifacts("sort=sha256&dir=asc"))).toBe("abc")
    expect(hashes(await artifacts("sort=ip&dir=asc"))).toBe("bac")
    expect(hashes(await artifacts("sort=__proto__&dir=asc"))).toBe("cba")
    expect(hashes(await artifacts("sort=bytes&dir=asc"))).toBe("cba") // an events column
  })

  it("searches hash, MIME type and source with the global query", async () => {
    env()
    expect(hashes(await artifacts(`q=${sha("b").slice(0, 20)}`))).toBe("b")
    expect(hashes(await artifacts("q=GZIP"))).toBe("b")
    expect(hashes(await artifacts("q=ftp_upload"))).toBe("c")
  })

  it("joins by ID whether the file was logged before or after its request", async () => {
    env()
    expect(hashes(await artifacts("session=req-1"))).toBe("a")
    expect(hashes(await artifacts("session=req-2"))).toBe("b")
    expect((await artifacts("session=nope")).items).toEqual([])
  })

  it("asks Loki for artifact lines only", async () => {
    env({ GIDEON_LOKI_URL: "http://127.0.0.1:3100" })
    const queries: string[] = []
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      queries.push(new URL(u).searchParams.get("query") ?? "")
      return new Response(JSON.stringify({ data: { result: [] } }))
    }))
    await artifacts("session=req-1")
    expect(queries.length).toBeGreaterThan(0)
    for (const q of queries) {
      expect(q).toContain('|= `"Msg":"Artifact captured"`')
      expect(q).toContain('"ID":"req-1"')
    }
  })
})

describe("drill-down APIs", () => {
  it("replays an FTP session in log order, with its captured file", async () => {
    env()
    const { GET } = await import("@/app/api/insights/session/route")
    const s = (await (await GET(new NextRequest("http://localhost/api/insights/session?id=ftp-1"))).json()) as SessionDetail
    expect(s).toMatchObject({ protocol: "FTP", user: "ftp", password: "ftp" })
    expect(s.events.map((e) => (artifactOf(e) ? "file" : e.Status))).toEqual(["Start", "Stateless", "Interaction", "file", "End"])
  })

  it("lists an IP's files and counts its FTP login once", async () => {
    env()
    const { GET } = await import("@/app/api/insights/ip/route")
    const p = (await (await GET(new NextRequest("http://localhost/api/insights/ip?ip=203.0.113.7"))).json()) as IpProfile
    expect(p.artifacts?.map((e) => artifactOf(e)?.sha256)).toEqual([sha("c")])
    expect(p.credentials).toEqual([{ user: "ftp", password: "ftp", count: 1 }])
  })

  it("counts FTP in the overview and finds commands by URL", async () => {
    env()
    const stats = (await (await (await import("@/app/api/stats/route")).GET(new NextRequest("http://localhost/api/stats?range=24h"))).json()) as Stats
    expect(stats.protocols.find((x) => x.key === "FTP")?.count).toBe(5)
    expect(stats.timeline.reduce((n, r) => n + Number(r.FTP ?? 0), 0)).toBe(5)
    expect(stats.totals.credentials).toBe(1)
    const { GET } = await import("@/app/api/events/route")
    const byUrl = (await (await GET(new NextRequest("http://localhost/api/events?range=all&q=192.0.2.1/payload"))).json()) as Page
    expect(byUrl.items.map((e) => e.ID)).toEqual(["ssh-1"])
  })
})

describe("FTP facts", () => {
  it("has its own colour, taken from the theme", () => {
    expect(PROTOCOL_KINDS.slice(-2)).toEqual(["FTP", "FTP-LLM"])
    const colors = PROTOCOL_KINDS.map(protocolColor)
    expect(new Set(colors).size).toBe(colors.length)
    expect(protocolColor("FTP")).toBe("var(--chart-8)")
  })

  it("only the login attempt is a credential, although later events repeat the user", () => {
    const f = { Protocol: "FTP", User: "ftp" }
    expect(isCredential(ev({ ...f, Password: "x" }))).toBe(true)
    expect(isCredential(ev(f))).toBe(true) // a login attempt with an empty password
    expect(isCredential(ev({ ...f, Status: "End" }))).toBe(false)
    expect(isCredential(ev({ ...f, Status: "Interaction", Command: "LIST" }))).toBe(false)
    expect(isCredential(file(f, { SHA256: sha("a") }))).toBe(false)
  })

  it.each(["SSH", "TELNET"])("counts a %s login once, not again when its shell starts", (Protocol) => {
    const e = { Protocol, User: "root", Password: "", Command: "" }
    expect(isCredential(ev({ ...e, Status: "Stateless" }))).toBe(true)
    for (const Status of ["Start", "Interaction", "End"]) expect(isCredential(ev({ ...e, Status }))).toBe(false)
  })

  it("summarises a captured file by type, size and hash", () => {
    expect(eventSummary(file({ User: "ftp" }, { SHA256: sha("a"), Size: 2048 }))).toBe(`text/plain · 2.0 KB · ${sha("a")}`)
  })
})

describe("live events", () => {
  const base = { Protocol: "FTP", DateTime: "2026-01-02T03:04:05Z" }
  it("pass artifact fields through as known fields", () => {
    const Artifact = { SHA256: sha("a") }
    const e = toLiveEvent({ ...base, Artifact, ArtifactURLs: ["http://192.0.2.1/a"], Severity: "high", CommandRaw: "STOR x", SessionID: "s1", Stage: "upload" })
    expect(e?.event).toMatchObject({ Artifact, ArtifactURLs: ["http://192.0.2.1/a"], Severity: "high", CommandRaw: "STOR x", SessionID: "s1", Stage: "upload" })
    expect(e?.extra).toBeUndefined()
  })
  it("drop ones of the wrong type", () => {
    const e = toLiveEvent({ ...base, Artifact: "x", ArtifactURLs: "y", Severity: 1, CommandRaw: "", SessionID: 7, Stage: ["scan"] })
    for (const k of ["Artifact", "ArtifactURLs", "Severity", "CommandRaw", "SessionID", "Stage"]) expect(e?.event).not.toHaveProperty(k)
  })
})
