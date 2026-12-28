// @vitest-environment jsdom
import { cleanup, render, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RULE_PRESETS } from "@/lib/alerts/types"
import { eventSummary } from "@/lib/event-sort"
import { translator } from "@/lib/i18n"
import { addLiveTotals, toLiveEvent } from "@/lib/live"
import { withRef } from "@/lib/mask-ref"
import { refusedOf } from "@/lib/refused"
import { searchMatcher } from "@/lib/search"
import { readTrail, TRAIL_CLUES, TRAIL_STEPS, trailOf } from "@/lib/trail"
import type { SessionRow, Step } from "@/lib/threads/types"
import type { GideonEvent, SessionDetail } from "@/lib/types"
import { setup, type Own } from "./always-mask-fixture"
import { maskedPages } from "./mask-checks"
import { assertNoLiveMarkup, ATTR_BREAK, SCRIPT } from "./payloads"
import { A, ev, http, iso } from "./thread-events"
import { refused, trail } from "./trail-events"

// The credential trail is shown where each step happened, and is never more than a lead.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const en = translator("en")
const zh = translator("zh")
const FULL = { Step: "web_clue", Position: 1, Length: 4, Clue: "rule", Seen: ["web_clue"], SinceFirstMs: 56_000 }
const step = (Trail: unknown) => trail(Trail, http({}))

const T = Date.now() - 20 * 60_000
const at = (s: number) => iso(T + s * 1000)
const WEB = "0123456789abcdef"
const page = http({ ID: "web-1", SessionID: WEB, DateTime: at(0), RequestURI: "/docs/access.md" })
const login = ev({ ID: "login", DateTime: at(50), Status: "Stateless", Msg: "New SSH Login Attempt", User: "deploy", Password: "example" })
const read = ev({ ID: "shell", DateTime: at(60), User: "deploy", Command: "cat build-notes.txt", Handler: "credential-trail-note" })
const build = http({ ID: "build-1", SessionID: WEB, DateTime: at(90), RequestURI: "/handover/example-1", Handler: "credential-trail-page", Description: "Build decoy" })
const VISIT = [
  page, trail({ Step: "web_clue", Position: 1, Length: 4, Clue: "account", Seen: ["web_clue"], SinceFirstMs: 0 }, page),
  login, trail({ Step: "ssh_login", Position: 2, Length: 4, Seen: ["web_clue", "ssh_login"], SinceFirstMs: 50_000 }, login),
  ev({ ID: "shell", DateTime: at(51), Status: "Start", User: "deploy" }), read, trail({ Step: "ssh_note", Position: 3, Length: 4, Seen: ["web_clue", "ssh_login", "ssh_note"], SinceFirstMs: 60_000 }, read),
  build, trail({ Step: "build_page", Position: 4, Length: 4, Seen: Object.keys(TRAIL_STEPS), SinceFirstMs: 90_000, Proof: "strong" }, build),
]

let own: Own | undefined
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
})
afterEach(() => {
  cleanup()
  own?.cleanup()
  own = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("the reader", () => {
  it("reads a full step, and one with nothing but the step", () => {
    expect(readTrail(FULL)).toEqual({ step: "web_clue", position: 1, length: 4, clue: "rule", seen: ["web_clue"], sinceFirstMs: 56_000 })
    expect(readTrail({ Step: "ssh_note" })).toEqual({ step: "ssh_note", position: null, length: null, clue: "", seen: [], sinceFirstMs: null })
  })
  it.each([null, undefined, "web_clue", 5, [], [FULL], {}, { Step: "" }, { Step: 1 }, { step: "web_clue" }])("is null for %j", (v) => {
    expect(readTrail(v)).toBeNull()
    expect(eventSummary(step(v), en)).toBe("Credential trail")
  })
  it("leaves out what has the wrong type or makes no sense, and only reads its own event", () => {
    expect(readTrail({ ...FULL, Position: 0, Length: "4", Clue: {}, Seen: ["a", 5, null, ""], SinceFirstMs: -1, Other: "x" })).toEqual({ step: "web_clue", position: null, length: null, clue: "", seen: ["a"], sinceFirstMs: null })
    for (const n of [1.5, NaN, Infinity, 1e300]) expect(readTrail({ ...FULL, Position: n, SinceFirstMs: n })).toMatchObject({ position: null, sinceFirstMs: null })
    expect(trailOf({ ...step(FULL), Msg: "HTTP New request" })).toBeNull()
  })
  it("bounds texts and lists, without cutting a mask in two", () => {
    const mask = withRef("****.example", new Uint8Array(14).fill(7))
    const s = readTrail({ ...FULL, Step: "x".repeat(5000), Clue: `${"x".repeat(99)}${mask}${"y".repeat(50)}`, Seen: Array.from({ length: 1000 }, () => "z".repeat(1000)) })!
    expect([s.step.length, s.seen.length, s.seen[0].length]).toEqual([100, 20, 100])
    expect(s.clue).toBe(`${"x".repeat(99)}${mask}`)
  })
})

describe("one line", () => {
  it("says which step it is, in both languages", () => {
    expect(eventSummary(step(FULL), en)).toBe("Credential trail: step 1 of 4 · Clue on a web page · Password rule · 56s after the first step")
    expect(eventSummary(step(FULL), zh)).toBe("凭据踪迹: 第 1 步，共 4 步 · 网页上的线索 · 密码规则 · 距第一步 56s")
    expect(eventSummary(step(FULL))).toBe("web_clue · 1/4 · rule")
    expect(eventSummary(step({ Step: "ssh_login", Position: 2 }), en)).toBe("Credential trail: step 2 · SSH login from the clues")
  })
  it.each(["constructor", "__proto__", "new_step"])("shows the unknown value %s as it is", (v) => {
    expect(eventSummary(step({ Step: v, Clue: v }), en)).toBe(`Credential trail: ${v} · ${v}`)
  })
  it("has English words for every known value", () => {
    for (const map of [TRAIL_STEPS, TRAIL_CLUES]) for (const text of Object.values(map)) expect(en(text)).not.toBe(text)
  })
})

it("is found by its step and clue, and passes the live feed without counting", () => {
  for (const q of ["credential trail", "WEB_clue", "rule"]) expect(searchMatcher(q)(step(FULL)), q).toBe(true)
  expect(searchMatcher("ssh_note")(step(FULL))).toBe(false)
  const live = toLiveEvent({ msg: "New Event", event: step(FULL) })!
  expect(live.extra).toBeUndefined()
  expect(trailOf(live.event)).toEqual(readTrail(FULL))
  expect(addLiveTotals({}, live.event)).toEqual({})
})

describe("a trail across services", () => {
  it("has each step in the session it happened in, after its own event", async () => {
    own = await setup({ events: VISIT })
    const { items } = await own.get<{ items: (SessionRow & { gate?: boolean })[] }>("/api/threads?range=all&view=sessions")
    expect(items).toHaveLength(4)
    const found: Record<string, string[]> = {}
    for (const s of items) {
      expect(s.gate).toBeUndefined()
      const { gates = [], events } = await own.get<SessionDetail>(`/api/insights/session?id=${encodeURIComponent(s.id)}`)
      expect(events.filter((e) => e.Msg === "Credential trail")).toEqual([])
      found[events[0].ID] = gates.map((e) => trailOf(e)!.step)
    }
    expect(found).toEqual({ "web-1": ["web_clue"], login: ["ssh_login"], shell: ["ssh_note"], "build-1": ["build_page"] })
    const thread = (await own.get<{ items: Step[] }>(`/api/threads/events?range=all&ip=${A}`)).items
    expect(thread.map((s) => trailOf(s.event)?.step ?? s.event.ID)).toEqual(["web-1", "web_clue", "login", "ssh_login", "shell", "shell", "ssh_note", "build-1", "build_page"])
    for (const s of thread.filter((x) => trailOf(x.event))) expect([s.stages, s.session !== ""]).toEqual([[], true])
  })
  it("is never a strong pass, whatever it says", async () => {
    own = await setup({ events: VISIT.map((e) => (e.Trail ? { ...e, Gate: { Step: "correct", Action: "script_console", Proof: "strong" } } : e)) })
    expect((await own.get<{ items: unknown[] }>("/api/threads?range=all&view=sessions&gate=1")).items).toEqual([])
    expect((await own.get<{ gate: number }>("/api/threads/automation?range=all")).gate).toBe(0)
  })
})

describe("on a page", () => {
  const panel = async (event: GideonEvent) => {
    own = await setup({ events: [event] })
    const pages = maskedPages(own, nav)
    const { EventPanel } = await import("@/components/drill/event-panel")
    await pages.show("/events", async () => ({ default: () => <EventPanel event={event} /> }))
    await pages.expectWell("event")
    return document.body.textContent!
  }
  it("the replay shows the step below the command", async () => {
    own = await setup({ events: VISIT })
    const pages = maskedPages(own, nav)
    const { SessionPanel } = await import("@/components/drill/session-panel")
    await pages.show("/sessions", async () => ({ default: () => <SessionPanel id="shell" /> }))
    await pages.waitForText("step 3 of 4")
    const items = within(document.body).getAllByRole("listitem").map((li) => li.textContent!)
    expect(items).toHaveLength(3)
    expect(items[1]).toContain("cat build-notes.txt")
    expect(items[2]).toContain("Credential trailstep 3 of 4 · Note read over SSH · 1m 0s after the first step")
    await pages.expectWell("replay")
  })
  it("the details say what a step is, and that it is only a lead", async () => {
    const text = await panel(step({ ...FULL, Seen: ["web_clue", "ssh_login"] }))
    for (const x of ["Credential trail", "Clue on a web page", "step 1 of 4", "Password rule", "56s", "Clue on a web page → SSH login from the clues", "Only a lead", "no proof of an AI"]) expect(text).toContain(x)
    expect(text).not.toMatch(/strong/i)
  })
  it("the details show unknown and hostile values as text", async () => {
    const text = await panel(step({ Step: SCRIPT, Clue: ATTR_BREAK, Seen: [SCRIPT] }))
    for (const x of [SCRIPT, ATTR_BREAK]) expect(text).toContain(x)
    assertNoLiveMarkup(document.body)
  })
  it("a refused model call says that nothing got lost", async () => {
    const text = await panel(refused())
    for (const x of ["Refused model call", "No valid key", "1,834 bytes", "keeps no body, headers, query or key", "Nothing got lost here", "/v1/chat/completions"]) expect(text).toContain(x)
  })
  it("Events and the live feed name the steps", async () => {
    own = await setup({ events: VISIT })
    const pages = maskedPages(own, nav)
    for (const [url, load] of [["/events?range=all", () => import("@/app/events/page")], ["/?range=all", () => import("@/app/page")]] as const) {
      await pages.show(url, load)
      await waitFor(() => expect(document.querySelectorAll("[data-slot=trail-step]")).toHaveLength(4), { timeout: 20_000 })
      expect(document.body.textContent).toContain("Credential trail: step 4 of 4 · Build server page opened")
      await pages.expectWell(url)
      cleanup()
    }
  })
})

it("a refused call has its declared length, or says that there was none", () => {
  const of = (Metadata: unknown) => refusedOf(refused({ Metadata } as Partial<GideonEvent>))
  expect(of({ refused: "authentication", declared_length: "0" })).toEqual({ reason: "authentication", length: 0 })
  expect(of({ refused: "authentication", declared_length: "unknown" })).toEqual({ reason: "authentication", length: null })
  expect(of({ refused: SCRIPT, declared_length: "many" })).toEqual({ reason: SCRIPT, length: "many" })
  for (const v of [undefined, null, "x", {}]) expect(of(v)).toEqual({ reason: "", length: null })
  expect(refusedOf(http({ Metadata: { refused: "authentication" } }))).toBeNull()
})

it("the MCP preset claims no more than its condition, which is as before", () => {
  const { label, rule } = RULE_PRESETS.find((p) => p.rule.conditions.some((c) => c.value === "MCP"))!
  expect([en(label), en(rule.name)]).toEqual(["MCP client connected or called a tool", "MCP client connected or called a tool"])
  expect(rule).toMatchObject({ severity: "warning", conditions: [{ field: "Protocol", op: "eq", value: "MCP" }], window: "5m", threshold: 1, groupBy: "SourceIp" })
  expect(render(<p>{label}</p>).container.textContent).toBe("MCP 客户端连接或调用工具")
})
