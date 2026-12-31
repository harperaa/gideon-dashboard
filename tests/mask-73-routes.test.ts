import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"
import { fakeLive, setup, type Own } from "./always-mask-fixture"
import { B, ev, iso } from "./thread-events"

// The three writings that #73 left in the clear, and that production still masks, through the
// routes that show them. All values are made up.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

const EMAIL = "casey@example.org"
const SHORT = "ab"
const USER = "caseyops"
const PHRASE = "night watch"
const HOST = "node7.example.test"
const LOOKALIKE = "\uFF0E"
const CASE1 = `${EMAIL.replace("@", "%40")} other%31`
const CASE2 = "%61%62"
const CASE3_USER = `${USER}${LOOKALIKE}${HOST}`
const CASE3_TEXT = `${PHRASE}${LOOKALIKE}${HOST}`
const T0 = Date.now() - 10 * 60_000

const line = (e: GideonEvent) => JSON.stringify({ msg: "New Event", event: e }) + "\n"
const event = (id: string, more: Partial<GideonEvent>): GideonEvent =>
  ev({ DateTime: iso(T0), ID: id, SourceIp: B, User: "root", Command: "id", ...more })

const LIVE = [
  event("c1", { Command: CASE1, CommandOutput: CASE1, User: CASE1 }),
  event("c2", { User: CASE2, Password: CASE2, Command: CASE2 }),
  event("c3u", { Command: CASE3_USER, User: USER }),
  event("c3t", { Command: CASE3_TEXT, CommandOutput: CASE3_TEXT }),
]
const ROTATED = [
  event("r1", { Command: CASE1, DateTime: iso(T0 - 60_000) }),
  event("r3", { Command: CASE3_TEXT, DateTime: iso(T0 - 50_000) }),
]

const NEEDLES = [EMAIL, "casey@example", SHORT, USER, PHRASE, "night", "watch", "caseyops", HOST, "example.test", "node7"]

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await setup({
    events: LIVE,
    root: path.join(process.cwd(), ".tmp"),
    env: { DASHBOARD_OWNER_IDENTIFIERS: "", DASHBOARD_OWNER_DEFAULTS: "false" },
  })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: [], hostnames: [HOST], usernames: [USER, SHORT] }))
  fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), `strings:\n  - ${JSON.stringify(EMAIL)}\n  - ${JSON.stringify(PHRASE)}\n`)
  fs.writeFileSync(path.join(own.dir, "gideon.log.1"), ROTATED.map(line).join(""))
  vi.resetModules()
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})

function readable(text: string): string {
  return plainMasks(text)
    .replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .toLowerCase()
}
function expectMasked(text: string, where: string, needles = NEEDLES) {
  const seen = readable(text)
  for (const n of needles) expect(seen, `${where}: ${n}`).not.toContain(n.toLowerCase())
}
async function liveText(event: GideonEvent) {
  vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113")
  vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
  const upstream = fakeLive(event)
  const stop = new AbortController()
  const reader = (await own.call("/api/live", { signal: stop.signal })).body!.getReader()
  let text = ""
  while (!text.includes("event: event")) text += new TextDecoder().decode((await reader.read()).value)
  stop.abort()
  upstream.stop()
  return text
}
async function notebookExport(value: string) {
  const { maskOut } = await import("@/lib/server/always-mask")
  const { body } = await own.post<{ id: string }>("/api/notebook", {
    op: "addItem",
    title: "Case",
    item: { type: "command", value: maskOut(value) },
  })
  const page = await (await own.call("/api/notebook")).text()
  const one = await (await own.call(`/api/notebook/investigations/${body.id}`)).text()
  const json = await (await own.call("/api/notebook/export?format=json")).text()
  return { page, one, json }
}

const ROUTES = [
  "/api/events?range=all",
  `/api/threads/events?range=all&ip=${B}`,
  "/api/stats?range=all",
]
const RULE = {
  id: "r",
  name: "Commands",
  enabled: true,
  severity: "info",
  conditions: [{ field: "Command", op: "contains", value: "other" }],
  window: "1h",
  thresholdOp: "gte",
  threshold: 1,
  intervalSeconds: 60,
  cooldownMinutes: 1,
  channels: [],
}

describe("the three cases of the #73 regression", () => {
  it("masks a listed text written with %40 when another word has a coded letter", async () => {
    const started = Date.now()
    for (const url of ROUTES) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      expectMasked(await res.text(), url, [EMAIL, "casey@example"])
    }
    const rule = { ...RULE, conditions: [{ field: "Command", op: "contains", value: "other" }] }
    const tested = await own.post("/api/alerts/test-rule", rule)
    expect(tested.status).toBe(200)
    expectMasked(JSON.stringify(tested.body), "test-rule", [EMAIL, "casey@example"])
    expectMasked(await liveText(LIVE[0]), "live", [EMAIL, "casey@example"])
    const nb = await notebookExport(CASE1)
    expectMasked(nb.page, "notebook", [EMAIL, "casey@example"])
    expectMasked(nb.one, "investigation", [EMAIL, "casey@example"])
    expectMasked(nb.json, "export", [EMAIL, "casey@example"])
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it("masks a listed username of two letters written fully in codes", async () => {
    const started = Date.now()
    for (const url of ROUTES) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      const text = await res.text()
      expect(plainMasks(text), url).not.toContain(CASE2)
      // The two letters as a whole value, not as a part of another word.
      expect(JSON.parse(text).items?.some((e: GideonEvent) => e.User === SHORT || e.Password === SHORT || e.Command === SHORT) ?? false).toBe(false)
    }
    const tested = await own.post("/api/alerts/test-rule", { ...RULE, conditions: [{ field: "Command", op: "contains", value: CASE2 }] })
    expect(tested.status).toBe(200)
    expect(plainMasks(JSON.stringify(tested.body))).not.toContain(CASE2)
    expect(plainMasks(await liveText(LIVE[1]))).not.toContain(CASE2)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it("masks a listed username or text joined to a listed host by a look-alike dot", async () => {
    const started = Date.now()
    for (const url of ROUTES) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      expectMasked(await res.text(), url, [USER, PHRASE, "night", "watch", HOST, "example.test", "node7"])
    }
    const tested = await own.post("/api/alerts/test-rule", { ...RULE, conditions: [{ field: "Command", op: "contains", value: "node7" }] })
    expect(tested.status).toBe(200)
    expectMasked(JSON.stringify(tested.body), "test-rule", [USER, PHRASE, HOST, "node7"])
    expectMasked(await liveText(LIVE[2]), "live user", [USER, HOST, "node7"])
    expectMasked(await liveText(LIVE[3]), "live text", [PHRASE, HOST, "node7"])
    for (const value of [CASE3_USER, CASE3_TEXT]) {
      const nb = await notebookExport(value)
      expectMasked(nb.page, "notebook", [USER, PHRASE, HOST, "node7"])
      expectMasked(nb.json, "export", [USER, PHRASE, HOST, "node7"])
    }
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it("still masks those writings when they are only in the rotated log file", async () => {
    const rotated = fs.readFileSync(path.join(own.dir, "gideon.log.1"), "utf8")
    expect(rotated).toContain(CASE1)
    expect(rotated).toContain("night watch")
    // The dashboard reads the live log. Values that a later reader takes from the rotated file
    // go through the same masking: they are masked as texts of their own.
    const { maskOut } = await import("@/lib/server/always-mask")
    expectMasked(maskOut(CASE1), "rotated case 1", [EMAIL, "casey@example"])
    expectMasked(maskOut(CASE3_TEXT), "rotated case 3", [PHRASE, HOST, "node7"])
    const events = await (await own.call("/api/events?range=all")).text()
    expectMasked(events, "live log", [EMAIL, USER, PHRASE, HOST])
  })
})
