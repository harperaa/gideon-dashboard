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

import { attackerThread, diffEvents, inferredSession, listAttackers, listSessions, sharedValues, threadSteps } from "@/lib/server/threads"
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

describe("scan across services", () => {
  it("marks the sessions that start within five minutes on three services", async () => {
    const s = (id: string, m: number) => ev({ ID: id, Description: id, DateTime: at(m) })
    set(s("a", 60), s("b", 12), s("c", 10), s("d", 8))
    const scanned = (await sessions()).filter((x) => stagesIn(x.mask).includes("scan")).map((x) => x.id)
    expect(scanned.sort()).toEqual(["b", "c", "d"])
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
      const kind = rnd(12)
      if (kind < 5) return http({ SourceIp, DateTime, RequestURI: `/p${rnd(30)}`, Description: `Web ${rnd(2)}` })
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
    let events = Array.from({ length: 300 }, (_, i) => make(i * 3))
    for (let round = 0, t = 900; round < 60; round++) {
      set(...events)
      const updated = await snapshot()
      const { rebuilds } = index()
      log.derived.clear()
      const fresh = await snapshot()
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
  })
})
