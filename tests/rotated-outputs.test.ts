import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AlertRule } from "@/lib/alerts/types"
import { plainMasks } from "@/lib/mask-ref"
import { runCli } from "@/lib/purge/core"
import type { ThreadIndex } from "@/lib/server/threads"
import type { Stats } from "@/lib/types"
import { EVENTS, IP, MARKER, PRIVATE, PURGED, setup, T0, USER, type Own } from "./always-mask-fixture"
import { B, ev, iso, SHA } from "./thread-events"

// What the pages and gideon get of the events in the rotated log: the same as of those in the live one.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

const C = "198.51.100.77"
const line = (e: object) => JSON.stringify({ msg: "New Event", event: e }) + "\n"
/** Everything of the operator's is in the rotated log, and in the live one only someone else. */
const LIVE = [ev({ DateTime: iso(T0 + 60_000), ID: "s-live", SourceIp: B, Command: "uname -a" })]
const MASK = "***.***.***.91"

let own: Own
const file = (name: string) => path.join(own.dir, name)
const write = (name: string, events: object[]) => fs.writeFileSync(file(name), events.map(line).join(""))
/** The first half of a rotation, and the second. */
const copy = () => fs.copyFileSync(file("events.log"), file("events.log.1"))
const empty = () => fs.truncateSync(file("events.log"), 0)

beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  const root = path.join(process.cwd(), ".tmp")
  fs.mkdirSync(root, { recursive: true })
  own = await setup({ events: LIVE, root })
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})

function expectClean(text: string) {
  for (const v of PRIVATE) expect(text.toLowerCase()).not.toContain(v.toLowerCase())
  expect(text).not.toMatch(MARKER)
}

describe("a listed value in the rotated log is masked", () => {
  beforeEach(() => write("events.log.1", EVENTS))

  it.each([
    ["the events", "/api/events?range=all&withStats=1"],
    ["the events of an address", `/api/events?range=all&ip=${IP}`],
    ["a search", `/api/events?range=all&q=${USER}`],
    ["the overview", "/api/stats?range=24h"],
    ["the overview of a search", `/api/stats?range=24h&q=${USER}`],
    ["the attackers", "/api/threads?range=all"],
    ["the sessions", "/api/threads?range=all&view=sessions"],
    ["the sessions of an address", `/api/threads/attacker?range=all&ip=${IP}`],
    ["the steps of a session", `/api/threads/events?range=all&ip=${IP}`],
    ["the captured files", "/api/artifacts?range=all"],
    ["the analyses", "/api/analyses?range=all"],
    ["the analyses of a session", `/api/insights/context?session=s-own&sha256=${SHA}`],
    ["a session", "/api/insights/session?id=s-own"],
    ["an address", `/api/insights/ip?ip=${IP}`],
  ])("in %s", async (_, url) => {
    const res = await own.call(url)
    expect(res.status).toBe(200)
    const text = await res.text()
    expectClean(text)
    expect(plainMasks(text)).toContain(MASK) // it is there
  })

  it("in the notebook, its exports and the answers of the analyst", async () => {
    const { body } = await own.post<{ id: string }>("/api/notebook", { op: "addItem", title: "Case", item: { type: "session", value: "s-own", snapshot: { protocol: "SSH", ip: IP } } })
    const asked: string[] = []
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      asked.push(String(init.body))
      return Response.json({ answer: `It was ${USER} from ${IP}.`, provider: "p", model: "m" })
    })
    const url = `/api/notebook/investigations/${body.id}`
    expect((await own.post(`${url}/ask`, { question: "Who?", items: ["session:s-own"] })).status).toBe(200)
    // gideon looks up what happened itself: nothing of the log is sent.
    expect(asked.map((a) => JSON.parse(a))).toEqual([{ question: "Who?", sessionId: "s-own" }])
    for (const u of [url, "/api/notebook", `/api/notebook/export?investigation=${body.id}&format=md&raw=1`, `/api/notebook/export?investigation=${body.id}&format=json&raw=1`]) expect((await own.call(u)).status, u).toBe(200)
    expect(own.sent.length).toBeGreaterThan(5)
    own.sent.forEach(expectClean)
    expect(plainMasks(own.sent.join("\n"))).toContain(MASK)
  })
})

describe("while the log is rotated", () => {
  const event = (n: number, over = {}) => ev({ DateTime: iso(T0 + n * 1000), ID: "s-long", SourceIp: C, User: "root", Command: `echo ${n}`, ...over })
  const append = (...events: object[]) => fs.appendFileSync(file("events.log"), events.map(line).join(""))
  /** Looks after each step at a session that goes on all the time. */
  async function rotate(look: (n: number, step: string) => Promise<void>) {
    write("events.log", [event(1), event(2), event(3)])
    await look(3, "before")
    const text = fs.readFileSync(file("events.log"), "utf8")
    fs.writeFileSync(file("events.log.1"), text.slice(0, text.length / 2))
    await look(3, "half a copy")
    copy()
    await look(3, "copied")
    empty()
    await look(3, "emptied")
    append(event(4))
    await look(4, "the first line")
    append(event(5), event(6))
    await look(6, "more")
  }

  it("a session that is in both files stays one, and the index isn't made again", async () => {
    const { derivedFromEvents } = await import("@/lib/server/events")
    await rotate(async (n, step) => {
      const { total, items } = await own.get<{ total: number; items: { id: string; events: number }[] }>("/api/threads?range=all&view=sessions")
      expect([step, total, items.map((s) => [s.id, s.events])]).toEqual([step, 1, [["s-long", n]]])
    })
    expect((derivedFromEvents.get("threads") as ThreadIndex).rebuilds).toBe(1)
  })

  it("no event counts for an alert again, and none is missing", async () => {
    const { evaluateRule } = await import("@/lib/server/alerts/evaluate")
    const rule: AlertRule = { id: "r", name: "Rule", enabled: true, severity: "warning", conditions: [{ field: "SourceIp", op: "eq", value: C }], window: "1h", thresholdOp: "gt", threshold: 6, groupBy: "SourceIp", intervalSeconds: 60, cooldownMinutes: 1, channels: [] }
    await rotate(async (n, step) => expect([step, await evaluateRule(rule)]).toEqual([step, { groups: [{ key: C, count: n }], firing: [] }]))
  })
})

describe("a purge by the host while the dashboard runs", () => {
  const LISTED = ev({ DateTime: iso(T0 + 30_000), ID: "s-purged", SourceIp: PURGED, Command: "echo purged-too" })
  const OTHER = ev({ DateTime: iso(T0 + 31_000), ID: "s-kept", SourceIp: C, Command: "echo kept" })
  const count = () => own.get<{ events: number }>("/api/purge/count")
  const URLS = ["/api/events?range=all&limit=100", "/api/events?range=all&sort=SourceIp&dir=asc&limit=100", "/api/threads?range=all", "/api/threads?range=all&view=sessions", "/api/stats?range=24h", "/api/stats?range=24h&q=echo"]
  /** What the pages get, all together. */
  const look = async () => {
    const out: string[] = []
    for (const url of URLS) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      out.push(await res.text())
    }
    return out.join("\n")
  }
  const purge = async () => {
    const said: string[] = []
    const io = { out: (s: string) => said.push(s), err: (s: string) => said.push(s) }
    // The list alone, and nobody told the dashboard.
    expect([await runCli(["--apply", "--writer-stopped"], { ...process.env, DASHBOARD_OWNER_IDENTIFIERS: "" }, io), said.join("")]).toEqual([0, expect.stringContaining("Applied")])
  }
  const expectGone = async () => {
    const text = await look()
    expect(text).toContain("s-kept")
    for (const v of ["s-purged", "purged-too"]) expect(text).not.toContain(v)
    expect((await own.get<Stats>("/api/stats?range=24h")).topIps.map((t) => t.key).sort()).toEqual([B, C].sort())
    for (const name of ["events.log", "events.log.1"]) expect(own.read(name)).not.toContain(PURGED)
  }

  it("of the rotated log alone is seen at once", async () => {
    write("events.log.1", [LISTED, OTHER])
    expect(await look()).toContain("s-purged")
    expect(await count()).toMatchObject({ events: 1 })
    const live = fs.statSync(file("events.log"))
    await purge()
    expect(fs.statSync(file("events.log")).ino).toBe(live.ino) // there was nothing in it
    await expectGone()
    expect(await count()).toMatchObject({ events: 0 })
  })

  it.each(["before", "during"])("leaves nothing when the log was copied, but only emptied %s it", async (when) => {
    write("events.log", [LISTED, OTHER, ...LIVE])
    expect(await look()).toContain("s-purged")
    copy()
    expect(await count()).toMatchObject({ events: 1 })
    if (when === "before") empty()
    const purged = purge()
    if (when === "during") {
      await new Promise((r) => setTimeout(r, 300))
      empty()
    }
    await purged
    await expectGone()
    expect(await count()).toMatchObject({ events: 0 })
  })
})
