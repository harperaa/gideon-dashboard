import { beforeEach, describe, expect, it, vi } from "vitest"
import { isAnnotation } from "@/lib/analysis"
import { eventSummary } from "@/lib/event-sort"
import { GATE_ACTIONS, GATE_FAMILIES, GATE_STEPS, gateOf, gateSummary, isLead, isStrong, readGate, withGates } from "@/lib/gate"
import { translator } from "@/lib/i18n"
import { addLiveTotals, toLiveEvent } from "@/lib/live"
import { plainMasks, withRef } from "@/lib/mask-ref"
import { buildMatcher } from "@/lib/purge/core"
import { searchMatcher } from "@/lib/search"
import { parseThreadFilter, threadParams } from "@/lib/threads/types"
import type { GideonEvent } from "@/lib/types"
import { gate, strongVisit } from "./gate-events"
import { A, B, C, ev, http, iso, MIN, newestFirst } from "./thread-events"
import { chain, toolCall } from "./trail-events"

const log = vi.hoisted(() => ({ events: [] as unknown[], derived: new Map<string, unknown>() }))
vi.mock("@/lib/server/events", async (original) => ({
  ...(await original<typeof import("@/lib/server/events")>()),
  derivedFromEvents: log.derived,
  loadEvents: async () => ({ events: log.events, source: "log", file: "x" }),
}))
vi.mock("@/lib/server/geo", async (original) => ({ ...(await original<typeof import("@/lib/server/geo")>()), loadGeo: async () => null }))

import { ipProfile, sessionDetail } from "@/lib/server/insights"
import { attackerThread, automatedSessions, driverCounts, inferredSession, listAttackers, listSessions, loadThreads, threadSteps } from "@/lib/server/threads"
import { sessionTurns } from "@/lib/server/turns"

const NOW = Date.now()
const START = NOW - 60 * MIN
const en = translator("en")
const FULL = { Step: "correct", Action: "script_console", Family: "zone-signing", CorrectInRow: 2, FamiliesInRow: 2, ResponseMs: 4900, Fast: true, Proof: "strong" }

const set = (...events: GideonEvent[]) => void (log.events = newestFirst(events))
const all = (q = "") => parseThreadFilter(new URLSearchParams(`range=all&${q}`))
const opts = { sort: { key: "score", dir: "desc" as const }, limit: 200 }
const sessions = async (q = "") => (await listSessions(all(q), opts)).items
const steps = async (ip: string) => (await threadSteps({ ...all(), ip }, {}, { limit: 200 })).items

beforeEach(() => {
  log.derived.clear()
  log.events = []
})

describe("the reader", () => {
  it("reads a full step, and one with nothing but the step", () => {
    expect(readGate(FULL)).toEqual({ step: "correct", action: "script_console", family: "zone-signing", correctInRow: 2, familiesInRow: 2, responseMs: 4900, fast: true, proof: "strong" })
    expect(readGate({ Step: "limited" })).toEqual({ step: "limited", action: "", family: "", correctInRow: null, familiesInRow: null, responseMs: null, fast: false, proof: "" })
  })

  it.each([null, undefined, "correct", 5, [], [FULL], {}, { Step: "" }, { Step: 1 }, { Step: null }, { Step: ["shown"] }, { step: "shown" }])("is null for %j", (v) => {
    expect(readGate(v)).toBeNull()
  })

  it("only reads the event it is for", () => {
    expect(gateOf(gate(FULL))).not.toBeNull()
    expect(gateOf(gate(FULL, { Msg: "HTTP New request" }))).toBeNull()
    expect(gateOf(gate(undefined))).toBeNull()
  })

  it("leaves out what has the wrong type or makes no sense, and every other field", () => {
    const g = readGate({ ...FULL, Action: 5, Family: {}, CorrectInRow: "2", FamiliesInRow: -1, ResponseMs: 1e300, Fast: "true", Answer: "secret" })!
    expect(g).toEqual({ step: "correct", action: "", family: "", correctInRow: null, familiesInRow: null, responseMs: null, fast: false, proof: "strong" })
    for (const n of [1.5, NaN, Infinity]) expect(readGate({ ...FULL, CorrectInRow: n })!.correctInRow).toBeNull()
  })

  it("has a proof only on a correct answer", () => {
    for (const Step of ["shown", "wrong", "expired", "limited", "other"]) expect(readGate({ ...FULL, Step })!.proof).toBe("")
    expect(isLead(readGate({ ...FULL, Proof: "lead" })!)).toBe(true)
    expect(isStrong(readGate({ ...FULL, Proof: "lead" })!)).toBe(false)
    expect(isStrong(readGate({ ...FULL, Proof: "STRONG" })!)).toBe(false)
  })

  it("is strong only at the actions we know, and a lead at any other", () => {
    expect(Object.keys(GATE_ACTIONS)).toEqual([
      "script_console", "script_text", "build_trigger", "gateway_login", "gateway_keys", "gateway_key_request", "notebook_login", "notebook_files", "notebook_terminal", "notebook_command", "tool_chain",
    ])
    const of = (Action: unknown, Proof = "strong") => {
      const g = readGate({ ...FULL, Action, Proof })!
      return [isStrong(g), isLead(g)]
    }
    for (const a of Object.keys(GATE_ACTIONS)) expect([of(a), of(a, "lead")], a).toEqual([[true, false], [false, true]])
    for (const a of ["", undefined, "SCRIPT_CONSOLE", "gateway_other", "constructor", "__proto__"]) expect(of(a), String(a)).toEqual([false, true])
  })

  it("bounds texts, without cutting a mask in two", () => {
    expect(readGate({ ...FULL, Family: "x".repeat(5000) })!.family).toHaveLength(100)
    const mask = withRef("****.example", new Uint8Array(14).fill(7))
    expect(readGate({ ...FULL, Family: `${"x".repeat(99)}${mask}${"y".repeat(50)}` })!.family).toBe(`${"x".repeat(99)}${mask}`)
    expect(plainMasks(readGate({ ...FULL, Family: `${"x".repeat(100)}${mask}` })!.family)).toBe("x".repeat(100))
  })

  it.each(["constructor", "__proto__", "toString", "new-kind"])("shows the unknown value %s as it is", (v) => {
    const g = readGate(JSON.parse(`{"Step":"${v}","Action":"${v}","Family":"${v}"}`))!
    expect(gateSummary(g, en)).toBe(`${v} · ${v} · ${v}`)
    expect(Object.getPrototypeOf(g)).toBe(Object.prototype)
  })
})

describe("one line", () => {
  it.each(Object.keys(GATE_STEPS))("says in words what %s is", (Step) => {
    const e = gate({ Step, Action: "build_trigger", Family: "duty-calendar" })
    expect(eventSummary(e, en)).toBe(`Reasoning gate: ${en(GATE_STEPS[Step])} · Build trigger · Duty calendar`)
    expect(eventSummary(e)).toBe(`${Step} · build_trigger · duty-calendar`)
  })

  it("has the time to answer and the row so far", () => {
    expect(eventSummary(gate(FULL), en)).toBe("Passed the reasoning gate (strong): Correct answer · Script console · Zone signing · answered after 4.9 s · 2 correct in a row · kinds solved fast: 2")
  })

  it("has English words for every known value", () => {
    for (const map of [GATE_STEPS, GATE_ACTIONS, GATE_FAMILIES]) for (const text of Object.values(map)) expect(en(text)).not.toBe(text)
  })

  it("is the message when the step can't be read", () => {
    expect(eventSummary(gate({ Step: 1 }), en)).toBe("Reasoning gate")
  })
})

describe("search and live events", () => {
  it("finds a step by its step, action, family and proof", () => {
    const e = gate(FULL)
    for (const q of ["correct", "script_console", "ZONE-signing", "strong", "reasoning gate"]) expect(searchMatcher(q)(e), q).toBe(true)
    expect(searchMatcher("patch-order")(e)).toBe(false)
    expect(searchMatcher("strong")(gate({ ...FULL, Step: "wrong" }))).toBe(false)
  })

  it("passes a live step on, and doesn't count it", () => {
    const live = toLiveEvent({ msg: "New Event", event: gate(FULL) })!
    expect(live.extra).toBeUndefined()
    expect(gateOf(live.event)).toEqual(readGate(FULL))
    expect(isAnnotation(live.event)).toBe(true)
    expect(addLiveTotals({}, live.event)).toEqual({})
  })
})

describe("the order", () => {
  it("puts a step behind its own request, and the others by time", () => {
    const { requests, gates } = strongVisit(START)
    expect(withGates(requests, gates).map((e) => [e.ID, e.Msg === "Reasoning gate"])).toEqual([1, 2, 3].flatMap((n) => [[`gate-${n}`, false], [`gate-${n}`, true]]))
    // All in one second.
    const same = (e: GideonEvent) => ({ ...e, DateTime: iso(START) })
    const again = gate({ Step: "shown" }, { ID: "gate-1" })
    expect(withGates(requests.map(same), [...gates, again].map(same)).map((e) => e.ID)).toEqual(["gate-1", "gate-1", "gate-1", "gate-2", "gate-2", "gate-3", "gate-3"])
  })

  it("keeps a step without its request", () => {
    const lost = gate({ Step: "shown" }, { ID: "lost", DateTime: iso(START + 7000) })
    expect(withGates(strongVisit(START).requests, [lost]).map((e) => e.ID)).toEqual(["gate-1", "gate-2", "lost", "gate-3"])
    expect(withGates([], [lost])).toEqual([lost])
  })
})

describe("sessions", () => {
  const { requests, gates } = strongVisit(START)
  const other = http({ SourceIp: B, ID: "other", DateTime: iso(START) })

  it("are the same with and without the steps, but for the badge", async () => {
    const views = async () => {
      const f = { ...all(), ip: A }
      const id = (await sessions()).find((s) => s.ip === A)!.id
      const detail = await sessionDetail(id)
      return {
        sessions: (await sessions()).map((s) => ({ ...s, gate: undefined })), attackers: (await listAttackers(all(), opts)).items.map((a) => ({ ...a, gate: undefined })),
        drivers: await driverCounts(all(), "sessions"), thread: await attackerThread(f), profile: await ipProfile(A), automation: { ...(await automatedSessions(all())), gate: 0 }, detail: { ...detail, gates: undefined },
      }
    }
    set(...requests, other)
    const without = await views()
    log.derived.clear()
    // One step long after the last request: no time changes either.
    set(...requests, ...gates, other, gate({ Step: "limited" }, { ID: "gate-3", DateTime: iso(START + 20 * MIN) }))
    expect(await views()).toEqual(without)
    expect(without.sessions.find((s) => s.ip === A)).toMatchObject({ events: 3, start: START, end: START + 11_000 })
  })

  it("have their steps by the ID of the request, in whatever order they are logged", async () => {
    const late = strongVisit(START + 10 * MIN, { SourceIp: B }, "late")
    // First the steps alone, then one more event at a time.
    let events: GideonEvent[] = [...gates]
    set(...events)
    expect(await sessions()).toEqual([])
    for (const e of [...late.requests, ...requests, ...late.gates]) {
      events = [...events, e]
      set(...events)
      await sessions()
    }
    for (const [ip, name] of [[A, "gate"], [B, "late"]]) {
      const [s] = await sessions(`ip=${ip}`)
      expect(s.gate).toBe(true)
      expect((await inferredSession(s.id))!.gates.map((e) => e.ID)).toEqual([1, 2, 3].map((n) => `${name}-${n}`))
    }
    // A strong step that left the log takes the badge with it.
    set(...events.filter((e) => !(e.ID === "gate-3" && e.Msg === "Reasoning gate")))
    expect((await sessions(`ip=${A}`))[0].gate).toBeUndefined()
    expect((await sessions(`ip=${B}`))[0].gate).toBe(true)
  })

  it("don't get the steps of another IP with the same ID", async () => {
    set(...requests, other, gate(FULL, { ID: "other", SourceIp: A, DateTime: iso(START + 1000) }))
    expect((await sessions(`ip=${B}`))[0].gate).toBeUndefined()
  })

  it("by SessionID have the steps of a request that is gone", async () => {
    const SessionID = "0123456789abcdef"
    const visit = strongVisit(START, { SessionID })
    set(visit.requests[0], ...visit.gates)
    const [s] = await sessions()
    expect([s.events, s.gate]).toEqual([1, true])
    expect((await sessionDetail(s.id))!.gates).toHaveLength(3)
  })

  it("with a logged ID have each step once, and not in their events, times or turns", async () => {
    const ID = "logged-session"
    const at = (s: number) => ({ ID, DateTime: iso(START + s * 1000) })
    const session = [
      ev({ ...at(0), Status: "Start", User: "root" }), ev({ ...at(5), Command: "id", CommandOutput: "uid=0" }), ev({ ...at(9), Command: "ls", CommandOutput: "a" }), ev({ ...at(12), Status: "End" }),
    ]
    // Before the first event, in the second of one, between two and after the last.
    const passed = [-60, 5, 7, 600].map((s, i) => gate({ ...FULL, CorrectInRow: i + 1 }, at(s)))
    const views = async () => ({
      detail: { ...(await sessionDetail(ID))!, gates: undefined }, turns: await sessionTurns([ID]), profile: await ipProfile(A),
      sessions: (await sessions()).map((s) => ({ ...s, gate: undefined })),
    })
    set(...session)
    const without = await views()
    expect(without).toMatchObject({ detail: { start: iso(START), end: iso(START + 12_000) }, turns: { [ID]: 4 }, sessions: [{ id: ID, events: 4 }] })
    log.derived.clear()
    set(...session, ...passed)
    expect(await views()).toEqual(without)
    const detail = (await sessionDetail(ID))!
    expect(detail.events.filter((e) => gateOf(e))).toEqual([])
    const replay = withGates(detail.events, detail.gates!)
    expect(replay).toHaveLength(8)
    expect(replay.flatMap((e) => gateOf(e)?.correctInRow ?? [])).toEqual([1, 2, 3, 4])
  })

  it("show a step without any session in the thread of its IP, and nowhere as a session", async () => {
    const lost = gate(FULL, { ID: "lost", DateTime: iso(START + 300 * MIN) })
    set(...requests, lost)
    expect(await sessions()).toHaveLength(1)
    expect((await steps(A)).at(-1)).toMatchObject({ event: { ID: "lost" }, session: "", stages: [] })
    set(lost)
    expect(await sessions()).toEqual([])
    expect(await steps(A)).toEqual([])
  })

  it("list their steps in the thread, behind their requests", async () => {
    set(...requests, ...gates)
    const items = await steps(A)
    expect(items.map((s) => [s.event.ID, !!gateOf(s.event)])).toEqual([1, 2, 3].flatMap((n) => [[`gate-${n}`, false], [`gate-${n}`, true]]))
    expect(new Set(items.map((s) => s.session)).size).toBe(1)
  })

  it("of an old log are as before", async () => {
    set(...requests)
    const [s] = await sessions()
    expect(s).not.toHaveProperty("gate")
    expect(await sessionDetail(s.id)).not.toHaveProperty("gates")
    expect(await sessions("gate=1")).toEqual([])
    expect((await automatedSessions(all())).gate).toBe(0)
  })

  it("open from a search that only a step matches", async () => {
    set(...requests, ...gates)
    const [s] = await sessions("q=strong")
    const detail = (await sessionDetail(s.id, "strong"))!
    expect([detail.events.map((e) => e.ID), detail.gates!.map((e) => e.ID)]).toEqual([["gate-3"], ["gate-3"]])
    expect(await sessionDetail(s.id, "nothing-like-it")).toBeNull()
  })
})

describe("the filter", () => {
  it("leaves the sessions with a strong pass", async () => {
    const strong = strongVisit(START)
    const lead = strongVisit(START, { SourceIp: B }, "lead")
    set(...strong.requests, ...strong.gates, ...lead.requests, ...lead.gates.slice(0, 2))
    expect(await sessions()).toHaveLength(2)
    expect((await sessions("gate=1")).map((s) => s.ip)).toEqual([A])
    const attackers = (await listAttackers(all("gate=1"), opts)).items
    expect(attackers.map((a) => [a.ip, a.gate])).toEqual([[A, true]])
    expect((await automatedSessions(all())).gate).toBe(1)
  })

  it("has a strong tool chain, and no lead and no action we don't know", async () => {
    const call = (SourceIp: string) => toolCall("read_ledger|[redacted]", "Example text.", { SourceIp, ID: `call-${SourceIp}`, DateTime: iso(START) })
    const calls = [A, B, C].map(call)
    const done = { Step: "correct", Family: "zone-signing", CorrectInRow: 2, FamiliesInRow: 2, Fast: true }
    const steps = [chain({ ...done, Proof: "strong" }, calls[0]), chain({ ...done, Proof: "lead" }, calls[1]), chain({ ...done, Action: "other_action", Proof: "strong" }, calls[2])]
    set(...steps, ...calls)
    expect((await sessions("gate=1")).map((s) => s.ip)).toEqual([A])
    expect((await automatedSessions(all())).gate).toBe(1)
    // The steps are in the session of their call.
    for (const s of await sessions()) expect((await sessionDetail(s.id))!.gates, s.ip).toHaveLength(1)
    expect(eventSummary(steps[0], en)).toContain("Passed the reasoning gate (strong): Correct answer · MCP tool chain · Zone signing")
    expect(eventSummary(steps[2], en)).toContain("Reasoning gate: Correct answer · other_action")
    set(...calls)
    expect(await sessions("gate=1")).toEqual([])
  })

  it("is in the URL as gate=1, and nothing else turns it on", () => {
    expect(threadParams(all("gate=1")).get("gate")).toBe("1")
    expect(parseThreadFilter(threadParams(all("gate=1")))).toEqual(all("gate=1"))
    for (const q of ["", "gate=", "gate=0", "gate=true"]) {
      expect(all(q).gate).toBeUndefined()
      expect(threadParams(all(q)).has("gate")).toBe(false)
    }
  })
})

describe("purge", () => {
  const ids = { ips: [], usernames: [], userAgents: [], strings: [] }
  it("leaves no step in the index, also when the index is only updated", async () => {
    const mine = strongVisit(START)
    const other = strongVisit(START, { SourceIp: B }, "other")
    const kept = [...other.requests, ...other.gates]
    const lost = gate(FULL, { ID: "lost", DateTime: iso(START + 300 * MIN) })
    // Many more events, so that taking these out isn't a reason to start over.
    const rest = Array.from({ length: 20 }, (_, i) => http({ SourceIp: B, DateTime: iso(START + i * 1000) }))
    set(...mine.requests, ...mine.gates, lost, ...kept, ...rest)
    const before = (await loadThreads()).idx
    expect([...before.gates.keys()].sort()).toEqual([A, B].sort())
    const { rebuilds } = before
    set(...kept, ...rest)
    const { idx } = await loadThreads()
    expect(idx.rebuilds).toBe(rebuilds)
    expect([...idx.gates].map(([ip, steps]) => [ip, steps.length])).toEqual([[B, 3]])
    expect((await sessions("gate=1")).map((s) => s.ip)).toEqual([B])
    expect(await steps(A)).toEqual([])
  })

  it("of an address takes the steps by their own address, not by the ID they share", () => {
    const { match } = buildMatcher({ ...ids, ips: [A] })
    const fields = (e: GideonEvent) => ({ ...e }) as unknown as Parameters<typeof match>[0]
    expect(match(fields(gate(FULL, { ID: "same" })))).toEqual(["ips"])
    expect(match(fields(gate(FULL, { ID: "same", SourceIp: "", RemoteAddr: `${A}:40000` })))).toEqual(["ips"])
    expect(match(fields(gate(FULL, { ID: "same", SourceIp: "" })))).toEqual([])
  })
})
