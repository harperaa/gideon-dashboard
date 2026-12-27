import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ThreadIndex } from "@/lib/server/threads"
import type { GideonEvent } from "@/lib/types"
import { parseThreadFilter } from "@/lib/threads/types"
import { A, analysis, B, C, canary, ev, http, iso, MIN, newestFirst, SHA } from "./thread-events"

// The thread index over arrays handed out the way the log reader does: newest first, a new
// array per change, the same objects for the same events.
const log = vi.hoisted(() => ({ events: [] as unknown[], derived: new Map<string, unknown>(), classified: 0 }))
vi.mock("@/lib/server/events", () => ({
  derivedFromEvents: log.derived,
  loadEvents: async () => ({ events: log.events, source: "log", file: "x" }),
}))
vi.mock("@/lib/server/geo", () => ({ loadGeo: async () => null }))
vi.mock("@/lib/threads/stages", async (original) => {
  const real = await original<typeof import("@/lib/threads/stages")>()
  return { ...real, classifyEvent: (e: GideonEvent) => (log.classified++, real.classifyEvent(e)) }
})

import { attackerThread, diffEvents, inferredSession, listAttackers, listSessions, LOGIN_WINDOW, sharedValues, threadSteps } from "@/lib/server/threads"
import { stagesIn } from "@/lib/threads/stages"

const NOW = Date.now()
/** Minutes ago. */
const at = (m: number) => iso(NOW - m * MIN)
const set = (...events: GideonEvent[]) => void (log.events = newestFirst(events))
const all = (q = "") => parseThreadFilter(new URLSearchParams(`range=all&${q}`))
const forIp = (ip: string, q = "") => ({ ...all(q), ip })
const opts = { sort: { key: "score", dir: "desc" as const }, limit: 200 }
const sessions = async (q = "") => (await listSessions(all(q), opts)).items
const attackers = async (q = "", o = {}) => (await listAttackers(all(q), { ...opts, ...o })).items
const index = () => log.derived.get("threads") as ThreadIndex

beforeEach(() => {
  log.derived.clear()
  log.classified = 0
  log.events = []
})

describe("grouping", () => {
  it("keeps the events of a logged ID together, however far apart", async () => {
    set(ev({ ID: "s1", DateTime: at(300), Status: "Start" }), ev({ ID: "s1", DateTime: at(100), Command: "id" }), ev({ ID: "s2", DateTime: at(99) }))
    const rows = await sessions()
    expect(rows.map((s) => [s.id, s.events, s.inferred]).sort()).toEqual([["s1", 2, false], ["s2", 1, false]])
  })

  it.each(["TELNET", "FTP", "TCP"])("uses the logged ID for %s", async (Protocol) => {
    set(ev({ Protocol, ID: "x", DateTime: at(200) }), ev({ Protocol, ID: "x", DateTime: at(10) }), ev({ Protocol, ID: "y", DateTime: at(10) }))
    expect(await sessions()).toHaveLength(2)
  })

  it.each(["HTTP", "MCP"])("splits %s requests where none came for 30 minutes, per service", async (Protocol) => {
    const r = (m: number, e: Partial<GideonEvent> = {}) => http({ Protocol, DateTime: at(m), ...e })
    set(r(200), r(171), r(142), r(111), r(110), r(110, { Description: "Other decoy" }), r(110, { SourceIp: B }))
    const rows = await sessions()
    expect(rows.every((s) => s.inferred)).toBe(true)
    expect(rows.filter((s) => s.ip === A && s.service.name === "Web decoy").map((s) => s.events).sort()).toEqual([2, 3])
    expect(rows).toHaveLength(4)
  })

  it("infers sessions for events without an ID and skips events without an IP", async () => {
    set(ev({ DateTime: at(5) }), ev({ DateTime: at(4) }), ev({ DateTime: at(3), SourceIp: "" }))
    expect((await sessions()).map((s) => s.events)).toEqual([2])
  })

  it("does not mix up two IPs with the same ID", async () => {
    set(ev({ ID: "s", DateTime: at(5) }), ev({ ID: "s", SourceIp: B, DateTime: at(4) }))
    expect((await sessions()).map((s) => [s.ip, s.events]).sort()).toEqual([[B, 1], [A, 1]])
  })

  it("finds an inferred session by its ID after it grew", async () => {
    const first = http({ DateTime: at(20) })
    set(first)
    const [{ id }] = await sessions()
    set(http({ DateTime: at(40) }), first, http({ DateTime: at(5) }))
    expect((await inferredSession(id))?.events).toHaveLength(3)
    expect(await inferredSession(`~gone~${A}`)).toBeNull()
  })

  it("joins canary uses and analyses to their session without counting them as events", async () => {
    const r = http({ DateTime: at(20) })
    set(
      r, canary({ Protocol: "HTTP", Description: "Web decoy", ID: r.ID, DateTime: at(20) }), analysis({ Protocol: "HTTP", ID: r.ID, DateTime: at(10) }),
      ev({ ID: "s1", DateTime: at(9) }), analysis({ ID: "s1", DateTime: at(5) }),
    )
    const rows = await sessions()
    expect(rows).toHaveLength(2)
    const web = rows.find((s) => s.inferred)!
    expect([web.events, web.canaries]).toEqual([1, 1])
    expect(stagesIn(web.mask)).toEqual(expect.arrayContaining(["canary", "verdict"]))
    expect(stagesIn(rows.find((s) => !s.inferred)!.mask)).toEqual(["connect", "verdict"])
  })

  it("shows the analysis of a captured file on the session, also when it comes later", async () => {
    const up = ev({ ID: "s1", DateTime: at(9), Msg: "Artifact captured", Artifact: { SHA256: SHA } })
    set(up)
    expect(stagesIn((await sessions())[0].mask)).not.toContain("verdict")
    set(up, ev({ Msg: "Artifact analysis", SourceIp: "", DateTime: at(1), Artifact: { SHA256: SHA }, Analysis: { Status: "ok", Summary: "s" } }))
    expect(stagesIn((await sessions())[0].mask)).toEqual(["connect", "upload", "verdict"])
    expect((await threadSteps(forIp(A), {}, { limit: 50 })).items.map((s) => s.stages)).toEqual([["connect", "upload"], ["verdict"]])
  })
})

describe("SessionID", () => {
  const S1 = "0123456789abcdef"
  const S2 = "fedcba9876543210"
  /** Events per session, largest first. */
  const sizes = async (q = "") => (await sessions(q)).map((s) => s.events).sort((x, y) => y - x)

  it.each(["HTTP", "MCP"])("groups %s requests by it, however far apart or mixed", async (Protocol) => {
    const r = (m: number, SessionID: string) => http({ Protocol, DateTime: at(m), SessionID, ...(Protocol === "MCP" && { HTTPMethod: "", RequestURI: "" }) })
    set(r(300, S1), r(299, S2), r(100, S1), r(99, S2), r(1, S1))
    const rows = await sessions()
    expect(rows.map((s) => [s.events, s.inferred]).sort()).toEqual([[2, false], [3, false]])
    for (const row of rows) {
      const found = await inferredSession(row.id)
      expect(found?.events).toHaveLength(row.events)
      expect([S1, S2]).toContain(found?.sessionId)
      expect((await threadSteps(forIp(A), { session: row.id }, { limit: 50 })).items).toHaveLength(row.events)
    }
  })

  it("keeps the time rule for requests without one, next to requests with one", async () => {
    set(http({ DateTime: at(100) }), http({ DateTime: at(90) }), http({ DateTime: at(89), SessionID: S1 }), http({ DateTime: at(88) }), http({ DateTime: at(20) }), http({ DateTime: at(19), SessionID: S1 }))
    const rows = await sessions()
    expect(rows.map((s) => [s.events, s.inferred]).sort()).toEqual([[1, true], [2, false], [3, true]])
  })

  it.each(["SSH", "TELNET", "FTP", "TCP"])("keeps old and new events of one %s connection together under the logged ID", async (Protocol) => {
    set(ev({ Protocol, ID: "c1", DateTime: at(9) }), ev({ Protocol, ID: "c1", SessionID: "c1", DateTime: at(8) }), ev({ Protocol, ID: "c2", SessionID: "c2", DateTime: at(7) }))
    expect((await sessions()).map((s) => [s.id, s.events, s.inferred]).sort()).toEqual([["c1", 2, false], ["c2", 1, false]])
  })

  it("never joins two services, protocols or IPs that show the same one", async () => {
    set(
      http({ DateTime: at(5), SessionID: S1 }), http({ DateTime: at(4), SessionID: S1, Description: "Other decoy" }), http({ DateTime: at(3), SessionID: S1, Protocol: "MCP", HTTPMethod: "", RequestURI: "" }),
      http({ DateTime: at(2), SessionID: S1, SourceIp: B }), ev({ DateTime: at(1), ID: S1, SessionID: S1 }), ev({ DateTime: at(1), ID: S1, SessionID: S1, Description: "Other SSH" }),
    )
    expect(await sizes()).toEqual([1, 1, 1, 1, 1, 1])
    expect(await sizes(`ip=${A}`)).toHaveLength(5)
  })

  it.each([["too long", "a".repeat(129)], ["with spaces", "a b"], ["with markup", "<img src=x>"], ["not a string", { a: 1 }], ["empty", ""]])("falls back to the time rule when it is %s", async (_, SessionID) => {
    set(http({ DateTime: at(100), SessionID }), http({ DateTime: at(90) }), http({ DateTime: at(20), SessionID }))
    expect(await sizes()).toEqual([2, 1])
    expect((await sessions()).every((s) => s.inferred)).toBe(true)
  })

  it("joins analyses by request ID or session ID, and never to another IP by session ID", async () => {
    const r = http({ DateTime: at(9), SessionID: S1 })
    set(r, http({ DateTime: at(8), SessionID: S2 }), ev({ ID: "victim", SourceIp: B, DateTime: at(8) }),
      analysis({ Protocol: "HTTP", Description: "Web decoy", ID: r.ID, DateTime: at(5) }),
      analysis({ Protocol: "HTTP", Description: "Web decoy", ID: S2, DateTime: at(4) }),
      analysis({ Protocol: "HTTP", Description: "Web decoy", ID: "gone", SessionID: "victim", DateTime: at(3) }))
    const judged = (await sessions()).filter((s) => stagesIn(s.mask).includes("verdict"))
    expect(judged.map((s) => s.ip)).toEqual([A, A])
  })

  it("uses the logged stage, and still finds the files of such events", async () => {
    set(ev({ ID: "s1", DateTime: at(5), Command: "uname -a", Stage: "download" }), ev({ ID: "s1", DateTime: at(4), Command: "wget x", ArtifactURLs: ["http://192.0.2.1/x"], Stage: "command" }), ev({ ID: "s1", DateTime: at(3), Command: "id", Stage: "new-stage" }))
    const [s] = await sessions()
    expect(stagesIn(s.mask)).toEqual(["connect", "enumerate", "execute", "download"])
    expect(await sessions("upload=1")).toHaveLength(1)
    expect((await threadSteps(forIp(A), { stage: "upload" }, { limit: 50 })).items.map((x) => x.event.Command)).toEqual(["wget x"])
  })
})

describe("login → shell", () => {
  const SEC = 1000
  const T = NOW - 100 * MIN
  const login = (id: string, sec: number, e: Partial<GideonEvent> = {}) => ev({ ID: id, DateTime: iso(T + sec * SEC), Status: "Stateless", User: "root", Password: "example", ...e })
  const shell = (id: string, sec: number, e: Partial<GideonEvent> = {}) => [
    ev({ ID: id, DateTime: iso(T + sec * SEC), Status: "Start", User: "root", Password: "example", ...e }),
    ev({ ID: id, DateTime: iso(T + (sec + 5) * SEC), User: "root", Command: "id", ...e }),
  ]
  const links = async (ip = A, q = "") => (await attackerThread(forIp(ip, q))).links.map((l) => `${l.login.id} ${l.shell.id}`)

  it.each(["SSH", "TELNET"])("links a %s login to the shell that follows, and keeps both sessions", async (Protocol) => {
    set(login("l1", 0, { Protocol }), ...shell("s1", 2, { Protocol }))
    const t = await attackerThread(forIp(A))
    expect(t.links).toEqual([{ service: { name: "SSH decoy", kind: Protocol }, user: "root", login: { id: "l1", at: T }, shell: { id: "s1", at: T + 2 * SEC, driver: expect.objectContaining({ id: "unknown", source: "dashboard" }) } }])
    expect(t.totals?.sessions).toBe(2)
  })

  it("only within the window, inclusive", async () => {
    set(login("l1", 0), ...shell("s1", LOGIN_WINDOW / SEC))
    expect(await links()).toEqual(["l1 s1"])
    set(login("l1", 0), ...shell("s1", LOGIN_WINDOW / SEC + 1))
    expect(await links()).toEqual([])
    set(...shell("s1", 0), login("l1", 1))
    expect(await links()).toEqual([])
  })

  it("never across IPs, services or users, or for other protocols", async () => {
    set(login("l1", 0, { SourceIp: B }), ...shell("s1", 2))
    expect([await links(A), await links(B)]).toEqual([[], []])
    set(login("l1", 0, { Description: "Other SSH" }), ...shell("s1", 2))
    expect(await links()).toEqual([])
    set(login("l1", 0, { User: "admin" }), ...shell("s1", 2))
    expect(await links()).toEqual([])
    set(login("l1", 0, { Protocol: "FTP" }), ...shell("s1", 2, { Protocol: "FTP" }))
    expect(await links()).toEqual([])
  })

  it("takes the last login, each once, and none for a shell with its own", async () => {
    set(login("l1", 0), login("l2", 3), ...shell("s1", 4), ...shell("s2", 6), login("s3", 9), ...shell("s3", 10))
    expect(await links()).toEqual(["l1 s2", "l2 s1"])
  })

  it("is the same when a filter hides one side, and follows the zoom", async () => {
    set(login("l1", 0), ...shell("s1", 2), login("l2", 3000), ...shell("s2", 3002))
    expect(await links(A, "q=uid")).toEqual([])
    expect(await links(A, `from=${T + 2000 * SEC}`)).toEqual(["l2 s2"])
  })

  it("appears and goes with the events, and stays bounded", async () => {
    const first = login("l1", 0)
    const more = Array.from({ length: 80 }, (_, i) => [login(`a${i}`, 200 + i * 100), ...shell(`b${i}`, 202 + i * 100)]).flat()
    set(first, ...more)
    await links()
    const late = shell("s1", 2)
    set(first, ...late, ...more)
    const t = await attackerThread(forIp(A))
    expect([t.links.length, t.moreLinks]).toEqual([50, 31])
    set(first, ...late)
    expect(await links()).toEqual(["l1 s1"])
    set(...late)
    expect(await links()).toEqual([])
  })

  it("answers quickly for thousands of logins at once", async () => {
    set(...Array.from({ length: 10_000 }, (_, i) => login(`l${i}`, i % 50, { User: "admin" })), ...Array.from({ length: 1000 }, (_, i) => shell(`s${i}`, 50)).flat())
    await sessions()
    const started = performance.now()
    expect(await links()).toEqual([])
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe("scan across services", () => {
  it("marks the sessions that start within five minutes on three services", async () => {
    const s = (id: string, m: number) => ev({ ID: id, Description: id, DateTime: at(m) })
    set(s("a", 60), s("b", 12), s("c", 10), s("d", 8))
    const scanned = (await sessions()).filter((x) => stagesIn(x.mask).includes("scan")).map((x) => x.id)
    expect(scanned.sort()).toEqual(["b", "c", "d"])
  })

  it("sees a path sweep by a client that gets a new SessionID for every request", async () => {
    const r = (i: number, sec: number) => http({ DateTime: iso(NOW - 60 * MIN + sec * 1000), RequestURI: `/x${i}?n=${i}`, SessionID: `conn-${i}-${sec}` })
    const scans = async () => (await sessions()).filter((x) => stagesIn(x.mask).includes("scan")).length
    set(...Array.from({ length: 10 }, (_, i) => r(i, i * 6)), r(20, 1000))
    expect(await scans()).toBe(10)
    expect((await threadSteps(forIp(A), { stage: "scan" }, { limit: 50 })).items).toHaveLength(10)
    set(...Array.from({ length: 9 }, (_, i) => r(i, i * 6)), r(0, 55), r(20, 1000))
    expect(await scans()).toBe(0)
    set(...Array.from({ length: 10 }, (_, i) => r(i, i * 7)))
    expect(await scans()).toBe(0)
  })
})

describe("ranking", () => {
  const build = () =>
    set(
      // A: enumerates, uploads. B: one login. C: uses a canary.
      ev({ ID: "a1", DateTime: at(60), Command: "uname -a" }),
      ev({ ID: "a1", DateTime: at(59), Command: "wget http://192.0.2.1/x", ArtifactURLs: ["http://192.0.2.1/x"] }),
      ev({ ID: "a2", DateTime: at(10), Protocol: "FTP", Description: "FTP decoy", Command: "LIST" }),
      ev({ ID: "b1", DateTime: at(5), SourceIp: B, User: "root", Password: "example", Status: "Stateless" }),
      http({ DateTime: at(100), SourceIp: C }), canary({ DateTime: at(100), SourceIp: C, Protocol: "HTTP", Description: "Web decoy" }),
    )

  it("puts the most interesting attacker first", async () => {
    build()
    const rows = await attackers()
    expect(rows.map((r) => r.ip).at(-1)).toBe(B)
    expect(rows[0].score).toBeGreaterThan(rows[2].score)
  })

  it.each([
    ["sessions", "desc", A], ["services", "desc", A], ["events", "desc", A], ["commands", "desc", A], ["credentials", "desc", B], ["uploads", "desc", A],
    ["canaries", "desc", C], ["stage", "desc", C], ["duration", "desc", A], ["last", "desc", B], ["first", "asc", C], ["ip", "asc", C],
  ] as const)("sorts attackers by %s %s", async (key, dir, first) => {
    build()
    expect((await attackers("", { sort: { key, dir } }))[0].ip).toBe(first)
  })

  it.each([
    ["stage=upload", [A, C]], ["stage=canary", [C]], ["upload=1", [A]], ["canary=1", [C]], ["protocol=ftp", [A]], ["service=FTP+decoy", [A]],
    ["q=wget", [A]], ["q=nothing-like-it", []], [`ip=${B}`, [B]], ["range=1h", [A, B]], ["stage=nope", [A, B, C]],
  ])("filters by %s", async (q, ips) => {
    build()
    const f = parseThreadFilter(new URLSearchParams(q.startsWith("range") ? q : `range=all&${q}`))
    // The session a1 ended 59 minutes ago, inside the last hour.
    expect((await listAttackers(f, opts)).items.map((r) => r.ip).sort()).toEqual([...ips].sort())
  })

  it("counts only the matching sessions of an attacker", async () => {
    build()
    expect((await attackers("protocol=FTP"))[0]).toMatchObject({ sessions: 1, events: 1, uploads: 0 })
  })
})

describe("pagination", () => {
  it("pages lists and steps without gaps or repeats", async () => {
    set(...Array.from({ length: 57 }, (_, i) => ev({ ID: `s${i}`, SourceIp: `192.0.2.${i + 1}`, DateTime: at(i + 1) })))
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page = await listSessions(all(), { ...opts, limit: 25, cursor })
      expect(page.total).toBe(57)
      seen.push(...page.items.map((s) => s.id))
      cursor = page.nextCursor
    } while (cursor)
    expect(new Set(seen).size).toBe(57)
    expect(seen).toHaveLength(57)
    for (const bad of ["-5", "x", "1e999"]) expect((await listSessions(all(), { ...opts, cursor: bad })).items.length).toBeLessThanOrEqual(57)
  })
})

describe("one thread", () => {
  it("has a lane per service, in order of first contact, with marks at the first event of a stage", async () => {
    set(
      ev({ ID: "s1", DateTime: at(60), Status: "Start" }), ev({ ID: "s1", DateTime: at(59), Command: "uname" }), ev({ ID: "s1", DateTime: at(58), Command: "whoami" }),
      ev({ ID: "f1", Protocol: "FTP", Description: "FTP decoy", DateTime: at(30), Command: "STOR x" }),
    )
    const t = await attackerThread(forIp(A))
    expect(t.lanes.map((l) => l.service.name)).toEqual(["SSH decoy", "FTP decoy"])
    expect(t.lanes[0].items[0].marks).toEqual([
      { stage: "connect", at: Date.parse(at(60)), n: 1, rule: "first-event" },
      { stage: "enumerate", at: Date.parse(at(59)), n: 2, rule: "recon-command" },
    ])
    expect(t.histogram!.counts.reduce((a, b) => a + b, 0)).toBe(4)
    expect(t.totals).toMatchObject({ sessions: 2, services: 2, events: 4 })
  })

  it("draws a bounded number of bars, and splits them when zoomed in", async () => {
    set(...Array.from({ length: 5000 }, (_, i) => ev({ ID: `s${i}`, DateTime: at(i) })))
    const t = await attackerThread(forIp(A))
    const bars = t.lanes[0].items
    expect(bars.length).toBeLessThanOrEqual(130)
    expect(bars.reduce((n, b) => n + b.sessions, 0)).toBe(5000)
    const zoomed = await attackerThread(forIp(A, `from=${NOW - 20 * MIN}&to=${NOW}`))
    expect(zoomed.lanes[0].items.every((b) => b.sessions === 1)).toBe(true)
    expect(zoomed.totals).toEqual(t.totals)
    expect(zoomed.histogram).toEqual(t.histogram)
  })

  it("lists steps across services in time order, and by session, stage and window", async () => {
    set(ev({ ID: "s1", DateTime: at(60), Command: "id" }), http({ DateTime: at(50) }), ev({ ID: "s1", DateTime: at(40), Command: "rm x" }))
    const steps = async (q = "", only = {}) => (await threadSteps(forIp(A, q), only, { limit: 50 })).items
    expect((await steps()).map((s) => s.event.Protocol)).toEqual(["SSH", "HTTP", "SSH"])
    expect(await steps("", { session: "s1" })).toHaveLength(2)
    expect((await steps("", { stage: "execute" })).map((s) => s.event.Command)).toEqual(["rm x"])
    expect(await steps(`from=${NOW - 55 * MIN}&to=${NOW - 45 * MIN}`)).toHaveLength(1)
  })

  it("answers for an unknown IP", async () => {
    set(ev({ ID: "s1" }))
    expect(await attackerThread(forIp(C))).toMatchObject({ totals: null, lanes: [] })
    expect((await threadSteps(forIp(C), {}, { limit: 50 })).items).toEqual([])
  })
})

describe("shared values", () => {
  it("lists what other IPs used too, rarest first, and merges nothing", async () => {
    set(
      http({ UserAgent: "rare/1" }), http({ UserAgent: "common/1" }), http({ UserAgent: "own/1" }), ev({ ID: "s1", User: "root", Password: "example", Client: "SSH-2.0-x" }),
      http({ SourceIp: B, UserAgent: "rare/1" }), http({ SourceIp: B, UserAgent: "common/1" }), http({ SourceIp: C, UserAgent: "common/1" }),
      ev({ ID: "s2", SourceIp: C, User: "root", Password: "example" }),
    )
    const shared = await sharedValues(A)
    expect(shared.map((s) => [s.kind, s.value, s.ips])).toEqual([["userAgent", "rare/1", 1], ["credential", "root / example", 1], ["userAgent", "common/1", 2]])
    expect(await attackers()).toHaveLength(3)
  })
})

describe("diffEvents", () => {
  it("finds added and removed events, also within one second", () => {
    const [a, b, c, d, e] = [1, 2, 2, 2, 3].map((m) => ev({ DateTime: at(m) }))
    const r = diffEvents([b, c, e], [a, c, d])
    expect(r.added).toEqual([a, d])
    expect([...r.removed]).toEqual([b, e])
  })
})

describe("updates", () => {
  it("touches only the new events after an append, and nothing for a repeated request", async () => {
    const old = Array.from({ length: 3000 }, (_, i) => ev({ ID: `s${i % 300}`, SourceIp: `192.0.2.${i % 250}`, DateTime: at(3000 - i + 5) }))
    set(...old)
    await Promise.all(Array.from({ length: 10 }, () => listAttackers(all(), opts)))
    expect(index()).toMatchObject({ rebuilds: 1, updates: 0 })
    log.classified = 0
    await listSessions(all(), opts)
    expect(log.classified).toBe(0)

    set(...old, ev({ ID: "s1", SourceIp: "192.0.2.1", DateTime: at(2) }), http({ DateTime: at(1) }))
    await Promise.all(Array.from({ length: 10 }, () => listAttackers(all(), opts)))
    expect(log.classified).toBe(2)
    expect(index()).toMatchObject({ rebuilds: 1, updates: 1 })
  })

  it("starts over when most events are gone", async () => {
    set(...Array.from({ length: 10 }, (_, i) => ev({ ID: `s${i}`, DateTime: at(i) })))
    await sessions()
    set(ev({ ID: "new" }))
    expect((await sessions()).map((s) => s.id)).toEqual(["new"])
    expect(index().rebuilds).toBe(2)
  })

  it("matches an index built from scratch after any mix of appends, late events and evictions", async () => {
    let seed = 5
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const start = NOW - 5000 * MIN
    const make = (t: number): GideonEvent => {
      const SourceIp = [A, B, C][rnd(3)]
      const DateTime = iso(start + t * MIN + rnd(MIN))
      const n = Math.floor(t / 90)
      const kind = rnd(18)
      // An MCP message to a web decoy, and a canary used in one.
      if (kind === 15) return http({ SourceIp, DateTime, Protocol: "MCP", Msg: "New MCP client", Command: "initialize", RequestURI: "/mcp", Description: `Web ${rnd(2)}`, SessionID: `web-${rnd(4)}-${n}` })
      if (kind === 16) return canary({ SourceIp, DateTime, Protocol: "MCP", Description: `Web ${rnd(2)}`, SessionID: `web-${rnd(4)}-${n}`, ID: `c${t}` })
      if (kind === 17) return http({ SourceIp, DateTime, RequestURI: `/p${rnd(30)}`, Description: `Web ${rnd(2)}`, SessionID: `web-${rnd(4)}-${n}` })
      // Old and new events, some with a SessionID or Stage that is not one.
      const Stage = [undefined, "", "scan", "command", "upload", "other"][rnd(6)]
      if (kind < 5) return http({ SourceIp, DateTime, RequestURI: `/p${rnd(30)}`, Description: `Web ${rnd(2)}`, SessionID: [undefined, "", `web-${rnd(4)}`, "not one"][rnd(4)], Stage })
      if (kind >= 12) {
        // A login, or a shell that may follow one: bunched up, so that some do.
        const ID = `${SourceIp}-l${t}-${rnd(1000)}`
        return ev({ SourceIp, DateTime: iso(start + (Math.floor(t / 60) * 60 + rnd(90) / 60) * MIN), ID, SessionID: rnd(2) ? ID : undefined, User: "root", Password: "example", Status: kind === 14 ? "Start" : "Stateless", Description: "SSH login", Stage })
      }
      if (kind === 5) return canary({ SourceIp, DateTime, Protocol: "HTTP", Description: "Web 0", ID: `c${t}` })
      if (kind === 6) return ev({ SourceIp, DateTime, ID: `${SourceIp}-${n}`, Msg: "Artifact captured", Artifact: { SHA256: `${rnd(4)}`.repeat(64) } })
      if (kind === 7) return ev({ SourceIp: "", DateTime, Msg: "Artifact analysis", Artifact: { SHA256: `${rnd(4)}`.repeat(64) }, Analysis: { Status: "ok" } })
      return ev({ SourceIp, DateTime, ID: `${SourceIp}-${n}`, Command: ["id", "ls", "rm x", ""][rnd(4)], Description: `SSH ${rnd(3)}`.slice(0, 5) })
    }
    const snapshot = async () => {
      const byId = <T extends { ip: string; id?: string }>(rows: T[]) => rows.sort((x, y) => (`${x.id}${x.ip}` < `${y.id}${y.ip}` ? -1 : 1))
      const threads = await Promise.all([A, B, C].map((ip) => attackerThread(forIp(ip))))
      return [...byId(await sessions()), ...byId(await attackers()), ...threads].map((x) => JSON.stringify(x))
    }
    let linked = 0
    let events = Array.from({ length: 300 }, (_, i) => make(i * 3))
    for (let round = 0, t = 900; round < 60; round++) {
      set(...events)
      const updated = await snapshot()
      const { rebuilds } = index()
      log.derived.clear()
      const fresh = await snapshot()
      linked += (await attackerThread(forIp(A))).links.length
      expect(updated.filter((x, i) => x !== fresh[i])).toEqual([])
      expect(updated).toHaveLength(fresh.length)
      if (round) expect(rebuilds).toBe(1)
      const next = Array.from({ length: 1 + rnd(12) }, () => make((t += rnd(40))))
      const late = Array.from({ length: rnd(4) }, () => make(t - 200 - rnd(200)))
      const sorted = newestFirst(events)
      // The reader evicts by file order, so now and then not exactly the oldest.
      const gone = new Set(sorted.slice(sorted.length - rnd(12)).filter(() => rnd(10) > 0))
      events = [...events.filter((e) => !gone.has(e)), ...next, ...late]
    }
    expect(linked).toBeGreaterThan(0) // or the comparison says nothing about links
  })

  it("touches only the new event of a SessionID, and forgets the ID with its last event", async () => {
    const old = Array.from({ length: 500 }, (_, i) => http({ DateTime: at(1000 - i), SessionID: `web-${i % 50}` }))
    set(...old)
    await sessions()
    log.classified = 0
    set(...old, http({ DateTime: at(1), SessionID: "web-7" }))
    expect((await sessions()).map((s) => s.events).sort((x, y) => y - x).slice(0, 2)).toEqual([11, 10])
    expect(log.classified).toBe(1)
    expect(index()).toMatchObject({ rebuilds: 1, updates: 1 })
    set(...old.filter((e) => e.SessionID !== "web-3"))
    await sessions()
    const { groups } = index().attackers.get(A)!
    expect([...groups.values()].map((g) => [g.size, g.has("web-3")])).toEqual([[49, false]])
    expect(index().rebuilds).toBe(1)
  })
})
