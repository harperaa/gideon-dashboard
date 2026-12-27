import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { eventSummary } from "@/lib/event-sort"
import { addLiveTotals } from "@/lib/live"
import type { IpProfile, SessionDetail, Stats, GideonEvent } from "@/lib/types"
import { stagesIn } from "@/lib/threads/stages"
import type { AttackerRow, SessionRow, Step, Thread } from "@/lib/threads/types"
import { setup, type Own } from "./always-mask-fixture"
import { A, B, canary, ev, http, iso } from "./thread-events"

// On a web decoy gideon logs an MCP message instead of the "HTTP New request" of the same web
// request: Protocol "MCP", with the method and path. It is the same visit, so but for the
// protocol every number has to be the same.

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
const at = (s: number) => iso(T + s * 1000)
const WEB = "0123456789abcdef"
const UA = "example-client/1.0"
type As = "HTTP" | "MCP"

/** The message `Command`, sent to a web decoy. */
function message(as: As, s: number, Msg: string, Command: string, e: Partial<GideonEvent> = {}): GideonEvent {
  const request = http({ ID: `mcp-${s}`, SessionID: WEB, DateTime: at(s), HTTPMethod: "POST", RequestURI: "/mcp", HostHTTPRequest: "www.example.com", UserAgent: UA, Handler: "mcp", Body: `{"jsonrpc":"2.0","method":"${Command}"}`, ...e })
  return as === "HTTP" ? request : { ...request, Handler: "", Protocol: "MCP", Msg, Command, MCP: { ClientName: "example", ClientVersion: "1.0" } } as GideonEvent
}
const hello = (as: As, s: number, e?: Partial<GideonEvent>) => message(as, s, "New MCP client", "initialize", e)
const list = (as: As, s: number, e?: Partial<GideonEvent>) => message(as, s, "MCP tools listed", "tools/list", e)
const page = (s: number, RequestURI: string, e: Partial<GideonEvent> = {}) => http({ ID: `web-${s}`, SessionID: WEB, DateTime: at(s), RequestURI, UserAgent: UA, ...e })

const VISITS: Record<string, (as: As) => GideonEvent[]> = {
  "a visit with pages before and after": (as) => [page(0, "/"), page(4, "/about"), hello(as, 8), list(as, 12), page(16, "/mcp", { HTTPMethod: "POST", Handler: "mcp" }), page(20, "/contact")],
  "a visit that starts with it": (as) => [hello(as, 0), list(as, 5), page(9, "/")],
  "a visit of nothing else": (as) => [hello(as, 0), hello(as, 5), list(as, 10)],
  "a visit without a session ID": (as) => [page(0, "/", { SessionID: "" }), hello(as, 3, { SessionID: "" }), page(6, "/a", { SessionID: "" })],
  "a sweep of paths": (as) => [...Array.from({ length: 9 }, (_, i) => page(i, `/p${i}`)), hello(as, 10)],
  // With a third service this is a scan.
  "a visitor with a second service": (as) => [page(0, "/"), hello(as, 5), ev({ ID: "ssh", DateTime: at(20), Status: "Start", User: "root" }), ev({ ID: "ssh", DateTime: at(25), Command: "id" })],
  "a path worth noting": (as) => [page(0, "/"), hello(as, 5, { RequestURI: "/api/mcp?file=/wp-config.php" })],
  "many messages at a steady pace": (as) => Array.from({ length: 12 }, (_, i) => (i % 2 ? list : hello)(as, i * 8)),
  // gideon logs the use of a canary with the protocol of the message, and without a method.
  "a canary in a message": (as) => [page(0, "/"), hello(as, 5), canary({ ID: "mcp-5", SessionID: WEB, DateTime: at(5), Protocol: as, Description: "Web decoy" }), page(9, "/a")],
  "a canary logged before its message": (as) => [canary({ ID: "mcp-0", SessionID: WEB, DateTime: at(0), Protocol: as, Description: "Web decoy" }), hello(as, 0), page(9, "/a")],
}

const sum = (rows: Stats["timeline"]) => rows.map(({ t, ...kinds }) => [t, Object.values(kinds).reduce<number>((a, b) => a + Number(b), 0)])

/** Every number about the visit, without the protocols and the events themselves. */
async function numbers(events: GideonEvent[]) {
  own?.cleanup()
  own = await setup({ events })
  const { get } = own
  const { timeline, protocols, logFile, extra, ...stats } = await get<Stats>("/api/stats?range=24h")
  void logFile
  const sessions = (await get<{ items: SessionRow[] }>("/api/threads?range=all&view=sessions")).items
  const { protocols: kinds, recent, ...ip } = await get<IpProfile>(`/api/insights/ip?ip=${A}`)
  const replays = []
  for (const s of sessions) {
    const { events: log, ...detail } = await get<SessionDetail>(`/api/insights/session?id=${encodeURIComponent(s.id)}`)
    replays.push({ ...detail, events: log.map((e) => e.ID) })
  }
  const total = async (q: string) => (await get<{ total: number }>(`/api/events?range=all&${q}`)).total
  return {
    stats, extra, buckets: sum(timeline), protocols: protocols.reduce((n, p) => n + p.count, 0),
    sessions, attackers: (await get<{ items: AttackerRow[] }>("/api/threads?range=all")).items,
    thread: await get<Thread>(`/api/threads/attacker?range=all&ip=${A}`),
    steps: (await get<{ items: Step[] }>(`/api/threads/events?range=all&ip=${A}`)).items.map(({ event, ...s }) => ({ ...s, id: event.ID })),
    drivers: await get("/api/threads/drivers?range=all&view=sessions"), automation: await get("/api/threads/automation?range=all"),
    ip, recent: recent.map((e) => e.ID), kinds: kinds.reduce((n, p) => n + p.count, 0), replays,
    post: await total("method=POST"), uri: await total("uri=/mcp"), ua: await total(`ua=${encodeURIComponent(UA)}`), found: await total("q=/mcp"),
    bySize: (await get<{ items: GideonEvent[] }>("/api/events?range=all&sort=bytes&dir=desc")).items.map((e) => e.ID),
    live: events.reduce(addLiveTotals, {}),
  }
}

describe("a web request that gideon logs as an MCP event", () => {
  const cases = Object.entries(VISITS)
  it.each(cases)("counts as the same request: %s", async (_, visit) => {
    const want = await numbers(visit("HTTP"))
    const got = await numbers(visit("MCP"))
    for (const k of Object.keys(want) as (keyof typeof want)[]) expect.soft(got[k], k).toEqual(want[k])
    expect(want.stats.totals.events).toBe(visit("HTTP").filter((e) => !e.Canary).length)
  })

  it("joins its session, whichever of the two is logged first", async () => {
    const visit = VISITS["a canary in a message"]("MCP")
    for (const order of [visit, [...visit].reverse()]) {
      const { sessions } = await numbers(order)
      expect(sessions).toHaveLength(1)
      expect(sessions[0]).toMatchObject({ events: 3, commands: 0, canaries: 1, services: 1, service: { name: "Web decoy", kind: "HTTP" } })
    }
  })

  it("is no typed command anywhere", async () => {
    const events = VISITS["a visit with pages before and after"]("MCP")
    const { stats, sessions, ip } = await numbers(events)
    expect(stats.totals.commands).toBe(0)
    expect([stats.topCommands, ip.commands]).toEqual([[], []])
    expect(sessions[0].commands).toBe(0)
    expect(stagesIn(sessions[0].mask)).not.toContain("execute")
    expect(eventSummary(events[2])).not.toContain("$")
    const { buildRequest } = await import("@/lib/server/alerts/notify")
    const rule = { id: "r", name: "r", severity: "info", window: "5m", thresholdOp: "gte", threshold: 1, groupBy: null, conditions: [], channels: [] }
    const { payload } = buildRequest({ id: "c", name: "c", type: "slack", enabled: true, url: "https://example.com/hook" } as never, { rule: rule as never, firing: [{ key: "", count: 1 }], samples: [events[2]], at: new Date() })
    expect(payload).not.toContain("$ initialize")
  })
})

describe("an MCP decoy of its own", () => {
  const mcp = (s: number, e: Partial<GideonEvent>) => ev({ Protocol: "MCP", Status: "Stateless", Description: "MCP decoy", SourceIp: B, SessionID: WEB, ID: `own-${s}`, DateTime: at(s), ...e })
  it("counts as before", async () => {
    own = await setup({
      events: [
        page(0, "/"), page(4, "/about"),
        mcp(0, { Msg: "New MCP client", Command: "initialize" }), mcp(5, { Msg: "MCP tools listed", Command: "tools/list" }), mcp(9, { Msg: "New MCP tool invocation", Command: "tool:system-log|map[]", CommandOutput: "ok" }),
      ],
    })
    const { totals, topCommands } = await own.get<Stats>("/api/stats?range=24h")
    expect(totals).toMatchObject({ events: 5, commands: 3 })
    expect(topCommands.map((c) => c.key).sort()).toEqual(["initialize", "tool:system-log|map[]", "tools/list"])
    const { items } = await own.get<{ items: SessionRow[] }>("/api/threads?range=all&view=sessions")
    const row = items.find((s) => s.ip === B)!
    expect(row).toMatchObject({ events: 3, commands: 3, service: { name: "MCP decoy", kind: "MCP" } })
    expect(stagesIn(row.mask)).toEqual(["connect", "enumerate", "execute"])
  })
})
