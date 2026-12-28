import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { addLiveTotals } from "@/lib/live"
import { plainMasks } from "@/lib/mask-ref"
import { stagesIn } from "@/lib/threads/stages"
import type { SessionRow } from "@/lib/threads/types"
import type { GideonEvent, SessionDetail, Stats } from "@/lib/types"
import { setup, type Own } from "./always-mask-fixture"
import { A, ev, http, iso } from "./thread-events"
import { chain, gate, gatewayLogin, notebookCommand, notebookLogin, refused, toolCall, trail } from "./trail-events"

// gideon logs a step of the credential trail, of the tool chain and of the reasoning gate
// beside the event of the same request, login, command or call, so the same visit has the
// same numbers with and without them.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

let own: Own | undefined
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(() => {
  own?.cleanup()
  own = undefined
  vi.restoreAllMocks()
})

const T = Date.now() - 20 * 60_000
const web = (s: number, e: Partial<GideonEvent> = {}): Partial<GideonEvent> => ({ ID: `web-${s}`, SessionID: "0123456789abcdef", DateTime: iso(T + s * 1000), ...e })
const page = (s: number, RequestURI: string) => http(web(s, { RequestURI }))
const step = (Step: string, Position: number, SinceFirstMs: number, more = {}) => ({ Step, Position, Length: 4, Seen: ["web_clue"], SinceFirstMs, ...more })

const login = ev({ ID: "login", DateTime: iso(T + 60_000), Status: "Stateless", Msg: "New SSH Login Attempt", User: "deploy", Password: "example" })
const shell = [
  ev({ ID: "shell", DateTime: iso(T + 61_000), Status: "Start", User: "deploy" }),
  ev({ ID: "shell", DateTime: iso(T + 65_000), User: "deploy", Command: "cat notes.txt", Handler: "credential-trail-note" }),
  ev({ ID: "shell", DateTime: iso(T + 69_000), User: "deploy", Status: "End" }),
]
/** Requests, a login and a command. Each step of the trail comes after its own event. */
const VISIT: { event: GideonEvent; trail?: unknown }[] = [
  { event: page(0, "/") },
  { event: page(4, "/notes"), trail: step("web_clue", 1, 0, { Clue: "account" }) },
  { event: gatewayLogin("admin", "example", web(8)) },
  { event: login, trail: step("ssh_login", 2, 56_000) },
  { event: shell[0] },
  { event: shell[1], trail: step("ssh_note", 3, 61_000) },
  { event: shell[2] },
  { event: http(web(90, { RequestURI: "/build", Handler: "credential-trail-page" })), trail: step("build_page", 4, 86_000) },
]
const without = VISIT.map((v) => v.event)
const with_ = VISIT.flatMap((v) => (v.trail ? [v.event, trail(v.trail, v.event)] : [v.event]))
const first = VISIT.flatMap((v) => (v.trail ? [trail(v.trail, v.event), v.event] : [v.event]))

async function numbers(events: GideonEvent[]) {
  own?.cleanup()
  own = await setup({ events })
  const get = async (url: string) => JSON.parse(plainMasks(await (await own!.call(url)).text())) as Record<string, unknown>
  const { logFile, ...stats } = await get("/api/stats?range=24h")
  void logFile
  const sessions = await get("/api/threads?range=all&view=sessions")
  const { recent, ...ip } = await get(`/api/insights/ip?ip=${A}`)
  void recent
  return {
    stats, sessions, ip, attackers: await get("/api/threads?range=all"), drivers: await get("/api/threads/drivers?range=all&view=sessions"),
    automation: await get("/api/threads/automation?range=all"), techniques: await get("/api/threads/techniques?range=all"), live: events.reduce(addLiveTotals, {}),
  }
}

describe("a credential trail", () => {
  it.each([["after its event", with_], ["before its event", first]])("counts as nothing: %s", async (_, events) => {
    expect(events).toHaveLength(without.length + 4)
    const want = await numbers(without)
    const got = await numbers(events)
    for (const k of Object.keys(want) as (keyof typeof want)[]) expect.soft(got[k], k).toEqual(want[k])
    expect((want.stats as unknown as Stats).totals).toMatchObject({ events: without.length, credentials: 1, commands: 1 })
  })
  it("is left out by Loki as well, like the tool chain", async () => {
    const { ANNOTATION_MSGS } = await import("@/lib/analysis")
    expect(ANNOTATION_MSGS).toContain("Credential trail")
    expect(ANNOTATION_MSGS).toContain("MCP tool chain")
  })
})

describe("steps that are logged before their request", () => {
  const sameNumbers = async (without: GideonEvent[], events: GideonEvent[]) => {
    const want = await numbers(without)
    const got = await numbers(events)
    for (const k of Object.keys(want) as (keyof typeof want)[]) expect.soft(got[k], k).toEqual(want[k])
    return want.stats as unknown as Stats
  }
  it.each([["an MCP decoy", {}, 3], ["a web decoy", { Description: "Web decoy", HTTPMethod: "POST", RequestURI: "/mcp" }, 0]])("a tool chain on %s: each call counts once", async (_, on, commands) => {
    const call = (s: number, Command: string) => toolCall(Command, "Example text.", web(s, on))
    const calls = [call(5, "open_ledger|map[topic:backup]"), call(9, "read_ledger|[redacted]"), call(14, "read_ledger|[redacted]")]
    const steps = [
      chain({ Step: "shown", Family: "patch-order" }, calls[0]),
      chain({ Step: "correct", Family: "patch-order", CorrectInRow: 1, Proof: "lead" }, calls[1]),
      // One call with two steps: the answer, then the next problem.
      chain({ Step: "wrong", Family: "zone-signing" }, calls[2]), chain({ Step: "shown", Family: "next-in-line" }, calls[2]),
    ]
    const { totals } = await sameNumbers([page(0, "/"), ...calls], [page(0, "/"), steps[0], calls[0], steps[1], calls[1], steps[2], steps[3], calls[2]])
    expect(totals).toMatchObject({ events: 4, commands })
  })
  it("the reasoning gate of the gateway and the notebook", async () => {
    const requests = [
      page(0, "/"), gatewayLogin("admin", "example", web(4)), http(web(8, { RequestURI: "/keys", Handler: "ai-gateway-keys" })), http(web(12, { RequestURI: "/keys", HTTPMethod: "POST", Handler: "ai-gateway-key-request" })),
      notebookLogin("example", web(16)), http(web(20, { RequestURI: "/tree", Handler: "notebook-files" })), http(web(24, { RequestURI: "/terminals/1", Handler: "notebook-terminal" })), notebookCommand("id", web(28)),
    ]
    const actions = ["", "gateway_login", "gateway_keys", "gateway_key_request", "notebook_login", "notebook_files", "notebook_terminal", "notebook_command"]
    const all = requests.flatMap((r, i) => (actions[i] ? [gate({ Step: "correct", Action: actions[i], Proof: "lead" }, { ID: r.ID, SessionID: r.SessionID, DateTime: r.DateTime, Handler: r.Handler }), r] : [r]))
    expect(all).toHaveLength(15)
    expect((await sameNumbers(requests, all)).totals).toMatchObject({ events: 8, commands: 0 })
  })
})

describe("a field that gideon blanked", () => {
  it("is shown, found and counted as it is, also in the place of a whole path", async () => {
    const events = [page(0, "/"), page(4, "[redacted]"), page(8, "[redacted]"), notebookCommand("[redacted]", web(12, { UserAgent: "[redacted]" })), toolCall("read_ledger|[redacted]", "Example text.", web(16))]
    own = await setup({ events })
    const { totals, topUris, topCommands } = await own.get<Stats>("/api/stats?range=24h")
    expect(totals.events).toBe(5)
    expect(topUris).toContainEqual({ key: "[redacted]", count: 2 })
    expect(topCommands).toEqual([{ key: "read_ledger|[redacted]", count: 1 }])
    const found = async (query: string) => (await own!.get<{ total: number }>(`/api/events?range=all&${query}`)).total
    expect(await found(`q=${encodeURIComponent("[redacted]")}`)).toBe(4)
    expect(await found(`uri=${encodeURIComponent("[redacted]")}`)).toBe(2)
    const { items } = await own.get<{ items: SessionRow[] }>("/api/threads?range=all&view=sessions")
    const replayed = await Promise.all(items.map((s) => own!.get<SessionDetail>(`/api/insights/session?id=${encodeURIComponent(s.id)}`)))
    expect(replayed.flatMap((s) => s.events.map((e) => e.RequestURI)).filter((u) => u === "[redacted]")).toHaveLength(2)
  })
})

describe("what is typed into a page", () => {
  const session = async (events: GideonEvent[]) => {
    own = await setup({ events })
    const { totals, topCommands } = await own.get<Stats>("/api/stats?range=24h")
    const { items } = await own.get<{ items: SessionRow[] }>("/api/threads?range=all&view=sessions")
    expect(items).toHaveLength(1)
    return { totals, topCommands, row: items[0], stages: stagesIn(items[0].mask) }
  }
  it.each([
    ["the gateway", gatewayLogin("admin", "example", web(0))],
    ["the notebook", notebookLogin("example", web(0))],
    ["another web login", http(web(0, { RequestURI: "/login", HTTPMethod: "POST", Body: "username=admin&password=example", Handler: "login-form", Stage: "credential" } as Partial<GideonEvent>))],
  ])("a login at %s is one request, at the credentials stage", async (_, event) => {
    const { totals, row, stages } = await session([event, gate({ Step: "shown", Action: "gateway_login" }, web(0))])
    expect([totals.events, row.events, totals.commands]).toEqual([1, 1, 0])
    expect(stages).toContain("credentials")
  })
  it("a command in the notebook is one request, at the execute stage", async () => {
    const { totals, topCommands, row, stages } = await session([notebookCommand("id", web(0))])
    expect([totals.events, row.events, totals.commands, row.commands, topCommands]).toEqual([1, 1, 0, 0, []])
    expect(stages).toContain("execute")
  })
  it("a refused model call is one request", async () => {
    const { totals, stages } = await session([refused(web(0))])
    expect(totals).toMatchObject({ events: 1, credentials: 0, commands: 0 })
    expect(stages).not.toContain("credentials")
  })
})
