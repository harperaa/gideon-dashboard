import fs from "node:fs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Entry } from "@/lib/server/opencti/known"
import { entry, id, listOf, nothing, refusal, TOKEN, withOpencti, type WithOpencti } from "./opencti-util"
import { endless, fakeClock, json, KEY, pause, pub, pulses, standIn, until } from "./otx-util"
import { ev, iso } from "./thread-events"

// What is asked at OpenCTI and when, what is made of its answers, and what pages get. The queue is
// the one of OTX: tests/otx-counts.test.ts has the rest of it.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const hash = (n: number) => n.toString(16).padStart(2, "0").repeat(32)
const at = Date.now() - 20 * 60_000
const capture = (n: number, SourceIp: string | undefined, sha: string, more: object = {}) =>
  ev({ DateTime: iso(at + n * 1000), ID: `s-${n}`, SourceIp: SourceIp as string, Msg: "Artifact captured", Artifact: { SHA256: sha, MD5: "", Size: 12, MimeType: "text/plain", Source: "http_upload", ...more } })

let on: WithOpencti
let logged: string[]
beforeEach(() => {
  logged = []
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(" ")))
})
afterEach(async () => {
  vi.useRealTimers()
  await on?.close()
  vi.restoreAllMocks()
})

const ask = (...ips: string[]) => on.known.knownOf({ ips })
const known = async (value: string) => (await on.known.knownNow([value]))?.[value]
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await pause(40)
}
const requests = async (n: number) => {
  await until(() => on.server.seen.length >= n, `request ${n}`)
  await pause(40)
  expect(on.server.seen).toHaveLength(n)
}
const saved = () => (JSON.parse(fs.readFileSync(on.file("opencti-known.json"), "utf8")) as { values: Record<string, Entry> }).values

describe("the queue", () => {
  it("answers a page at once, asks one at a time, and keeps what it hears for 24 h in a file of its own", async () => {
    on = await withOpencti()
    fakeClock()
    expect(await ask(pub(1), pub(2), "10.0.0.1", "x")).toEqual({ [pub(1)]: { known: null }, [pub(2)]: { known: null } })
    await pass(0)
    await requests(1)
    await pass(2000)
    await requests(2)
    const full = { known: true, at: expect.any(Number), reports: 3, indicators: 2, score: 75, id: id(1) }
    expect(await known(pub(1))).toEqual(full)
    await pass(11_000)
    expect(fs.statSync(on.file("opencti-known.json")).mode & 0o777).toBe(0o600)
    expect(Object.keys(saved())).toEqual([pub(1), pub(2)])
    await pass(23 * HOUR)
    await ask(pub(1))
    await pass(0)
    expect(on.server.seen).toHaveLength(2)
    await pass(HOUR)
    expect(await ask(pub(1))).toEqual({ [pub(1)]: { ...full, old: true } })
    await pass(0)
    await requests(3)
    expect(on.cti.values()).toEqual([pub(1), pub(2), pub(1)])
  })

  it("asks a server that is gone less and less, up to once a day, and says so in one line", async () => {
    on = await withOpencti()
    fakeClock()
    await ask(pub(1))
    await pass(0)
    await requests(1)
    await pass(25 * HOUR)
    on.cti.first = (req) => req.socket.destroy()
    await ask(pub(1))
    await pass(0)
    await requests(2)
    let n = 2
    for (const minutes of [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 1440, 1440]) {
      await pass(minutes * MINUTE - 1000)
      expect(on.server.seen, `before ${minutes} min`).toHaveLength(n)
      await pass(1000)
      await requests(++n)
    }
    expect(await known(pub(1))).toMatchObject({ known: true, reports: 3, old: true })
    expect(await on.config()).toMatchObject({ down: "unavailable", paused: null, retryAt: expect.any(Number) })
    expect(logged).toEqual(["opencti: no answer; the last counts stay"])
    // A test that succeeds goes on at once.
    on.cti.first = null
    expect((await on.own.post("/api/config/opencti", { action: "test" })).body).toMatchObject({ result: "ok", status: { down: null, retryAt: null } })
    await pass(2000)
    await until(() => on.cti.values().length === n + 1)
    await pause(40)
    expect(await known(pub(1))).not.toHaveProperty("old")
  })

  it.each([["300", 5 * MINUTE], [undefined, MINUTE], ["9999999", 24 * HOUR]])("waits as long as a 429 says: %s", async (header, wait) => {
    on = await withOpencti()
    fakeClock()
    on.cti.first = json("", 429, header === undefined ? {} : { "Retry-After": header })
    await ask(pub(1), pub(2))
    await pass(0)
    await requests(1)
    await pass(wait - 1000)
    expect(on.server.seen).toHaveLength(1)
    await pass(1000)
    await requests(2)
    expect(await known(pub(1))).toEqual({ known: null })
  })

  it.each([["AUTH_REQUIRED", "rejected"], ["FORBIDDEN_ACCESS", "forbidden"], ["IP_FORBIDDEN", "ip_forbidden"]])("stops at %s until it is tested", async (code, paused) => {
    on = await withOpencti()
    fakeClock()
    on.cti.known = refusal(code)
    await ask(pub(1), pub(2))
    await pass(0)
    await requests(1)
    expect(await on.config()).toMatchObject({ set: true, paused, problems: [] })
    await ask(pub(3))
    await pass(48 * HOUR)
    expect(on.server.seen).toHaveLength(1)
    expect(logged.filter((l) => l.startsWith("opencti"))).toHaveLength(1)
  })

  it("goes on with the others when the server has an error for one value", async () => {
    on = await withOpencti()
    fakeClock()
    on.cti.known = (req, res, body = "") => (body.includes(pub(1)) ? refusal("DATABASE_ERROR") : json(entry(1)))(req, res)
    await ask(pub(1), pub(2))
    await pass(0)
    await requests(1)
    await pass(MINUTE)
    await requests(2)
    expect(await known(pub(1))).toEqual({ known: null })
    expect(await known(pub(2))).toMatchObject({ known: true, reports: 1 })
  })

  it("asks nothing for the demo, before a test, and without a server", async () => {
    on = await withOpencti({ env: { GIDEON_DEMO: "true", GIDEON_LOG_FILE: "/nonexistent/events.log" } })
    expect(await ask(pub(1))).toBeUndefined()
    await on.own.get("/api/threads?range=all")
    await on.own.get("/api/artifacts?range=all")
    await pause(100)
    expect(on.server.seen).toEqual([])
    await on.close()
    on = await withOpencti({ tested: false })
    expect(await ask(pub(1))).toEqual({ [pub(1)]: { known: null } })
    on.client.removeServer()
    expect(await ask(pub(1))).toBeUndefined()
    await pause(100)
    expect(on.server.seen).toEqual([])
  })
})

describe("one service without the other", () => {
  const both = async () => {
    const otx = await standIn()
    on = await withOpencti({ env: { DASHBOARD_DEV_OTX_URL: otx.url }, events: [ev({ DateTime: iso(at), ID: "s-1", SourceIp: pub(1), Command: "id" })] })
    ;(await import("@/lib/server/otx/client")).setKey(KEY)
    const { forgetCounts } = await import("@/lib/server/otx/counts")
    return { otx, close: async () => (forgetCounts(), otx.close()) }
  }
  type Both = { otx?: Record<string, object>; opencti?: Record<string, object> }
  const page = () => on.own.get<Both>("/api/threads?range=all")

  it("each keeps answering while the other is down, refuses, or is removed", async () => {
    const { otx, close } = await both()
    try {
      otx.reply = (req) => req.socket.destroy()
      await page()
      await requests(1)
      expect(await page()).toMatchObject({ otx: { [pub(1)]: { count: null } }, opencti: { [pub(1)]: { known: true, reports: 3 } } })
      expect(await on.own.get("/api/config/otx")).toMatchObject({ down: true })
      expect(await on.config()).toMatchObject({ down: null, paused: null })

      const counts = await import("@/lib/server/otx/counts")
      otx.reply = json(pulses(4))
      on.cti.first = refusal("AUTH_REQUIRED")
      expect(await on.client.testServer()).toBe("rejected")
      counts.resumeCounts()
      await until(() => otx.asked().length === 2)
      await pause(50)
      expect(await page()).toMatchObject({ otx: { [pub(1)]: { count: 4 } }, opencti: { [pub(1)]: { known: true, reports: 3 } } })
      on.client.removeServer()
      on.known.forgetKnown()
      const after = await page()
      expect(after.otx).toMatchObject({ [pub(1)]: { count: 4 } })
      expect(after).not.toHaveProperty("opencti")
      expect(await on.own.get("/api/config/otx")).toMatchObject({ set: true, down: false, paused: false })
    } finally {
      await close()
    }
  })

  it("pages don't wait for a server that takes its time", async () => {
    const { close } = await both()
    try {
      on.cti.first = endless
      await page()
      await until(() => on.server.seen.length > 0)
      const started = performance.now()
      await page()
      await on.own.get(`/api/insights/ip?ip=${pub(1)}`)
      expect(performance.now() - started).toBeLessThan(1500)
    } finally {
      await close()
    }
  })
})

describe("odd answers", () => {
  const observable = (more: object) => ({ stixCyberObservables: listOf([{ id: id(1), x_opencti_score: 10, reports: { pageInfo: { globalCount: 1 } }, indicators: { edges: [], pageInfo: { globalCount: 0 } }, ...more }]), indicators: listOf([]) })

  it.each<[string, unknown]>([
    ["no data", null], ["nothing in it", {}], ["one list only", { stixCyberObservables: listOf([]) }], ["null lists", { stixCyberObservables: null, indicators: null }], ["text", { stixCyberObservables: "0", indicators: "0" }],
    ["no edges", { stixCyberObservables: { pageInfo: { globalCount: 0 } }, indicators: listOf([]) }], ["edges that are none", { stixCyberObservables: { edges: {} }, indicators: listOf([]) }],
    ["null entries", { stixCyberObservables: { edges: [null] }, indicators: listOf([]) }], ["entries of text", { stixCyberObservables: { edges: [{ node: "x" }] }, indicators: listOf([]) }],
  ])("%s: unknown, and not 'no record'", async (_, body) => {
    on = await withOpencti()
    expect(on.known.entryOf(body as Record<string, unknown> | null, 1)).toEqual({ at: 1, known: null, reports: null, indicators: null, score: null, id: null })
  })

  it("only two valid and empty lists are 'no record'", async () => {
    on = await withOpencti()
    expect(on.known.entryOf(nothing.data, 1)).toEqual({ at: 1, known: false, reports: null, indicators: null, score: null, id: null })
  })

  it.each<[string, object, Partial<Entry>]>([
    ["no counts", { reports: undefined, indicators: null }, { reports: null, indicators: null, score: 10 }],
    ["counts as text", { reports: { pageInfo: { globalCount: "3" } } }, { reports: null }],
    ["negative and huge counts", { reports: { pageInfo: { globalCount: -1 } }, indicators: { edges: [], pageInfo: { globalCount: 1e15 } } }, { reports: null, indicators: null }],
    ["a fraction", { reports: { pageInfo: { globalCount: 1.5 } } }, { reports: null }],
    ["no score", { x_opencti_score: null }, { score: null }],
    ["scores out of range", { x_opencti_score: 101 }, { score: null }],
    ["a score of 0", { x_opencti_score: 0 }, { score: 0 }],
    ["an ID that is none", { id: "../../x" }, { id: null }],
  ])("%s", async (_, more, wanted) => {
    on = await withOpencti()
    expect(on.known.entryOf(observable(more), 1)).toMatchObject({ known: true, ...wanted })
  })

  it("counts an indicator once, and takes the largest numbers of several entries", async () => {
    on = await withOpencti()
    const total = (globalCount: number) => ({ pageInfo: { globalCount } })
    const body = {
      stixCyberObservables: listOf([
        { id: id(1), x_opencti_score: 20, reports: total(2), indicators: { ...listOf([{ id: id(8) }]) } },
        { id: id(2), x_opencti_score: 60, reports: total(1), indicators: listOf([]) },
      ]),
      indicators: listOf([{ id: id(8), x_opencti_score: 40, reports: total(5) }, { id: id(9), x_opencti_score: 90, reports: total(0) }]),
    }
    expect(on.known.entryOf(body, 1)).toEqual({ at: 1, known: true, reports: 5, indicators: 2, score: 90, id: id(1) })
    expect(on.known.entryOf({ ...body, stixCyberObservables: listOf([]) }, 1)).toMatchObject({ known: true, indicators: 2, id: id(8) })
  })

  it("no text of the server's is kept or shown", async () => {
    on = await withOpencti({ events: [ev({ DateTime: iso(at), ID: "s-1", SourceIp: pub(1), Command: "id" })] })
    on.cti.known = json({ data: { ...observable({ name: "Text of the other side", entity_type: "<b>x</b>" }), more: "Text of the other side" } })
    await on.own.get("/api/threads?range=all")
    await requests(1)
    await on.own.get(`/api/insights/ip?ip=${pub(1)}`)
    await on.known.purgeKnown((await import("@/lib/server/purge-stores")).ownOf({ ips: [], usernames: [], userAgents: [], strings: [] }))
    await until(() => fs.existsSync(on.file("opencti-known.json")))
    expect([...on.own.sent, fs.readFileSync(on.file("opencti-known.json"), "utf8")].join("\n")).not.toMatch(/Text of the other side|<b>/)
  })

  it.each(["{", "[]", "null", `{"values":{"${pub(1)}":{"at":1,"known":"yes"}}}`, `{"values":{"${pub(1)}":{"at":1,"known":true,"reports":-1,"indicators":0,"score":null,"id":null}}}`, `{"values":{"${pub(1)}":{"at":1,"known":true,"reports":1,"indicators":0,"score":null,"id":"//example.com"}}}`])("a damaged file is started over: %s", async (text) => {
    on = await withOpencti()
    fs.writeFileSync(on.file("opencti-known.json"), text)
    Reflect.deleteProperty(globalThis, "__openctiKnown")
    expect(await known(pub(1))).toEqual({ known: null })
  })
})

describe("files", () => {
  const MINE = pub(9)
  const OTHERS = hash(0xa1)
  const events = [
    capture(1, pub(1), OTHERS),
    capture(2, pub(2), hash(0xb2)), capture(3, MINE, hash(0xb2)), // left by both
    capture(4, MINE, hash(0xc3)),
    capture(5, undefined, hash(0xd4), { Source: "operator_upload" }),
    capture(6, pub(3), "not a hash"),
  ]

  it("are asked about only when nobody but others left them", async () => {
    on = await withOpencti({ events, lists: { ips: [MINE] } })
    const hashes = [OTHERS, hash(0xb2), hash(0xc3), hash(0xd4), "not a hash", hash(0xee)]
    expect(await on.known.knownOf({ hashes })).toEqual({ [OTHERS]: { known: null } })
    await requests(1)
    await on.own.get("/api/artifacts?range=all")
    for (const h of hashes) await on.own.get(`/api/insights/context?sha256=${encodeURIComponent(h)}`)
    await pause(2300)
    expect(on.cti.values()).toEqual([OTHERS])
    const shown = { [OTHERS]: { known: true, at: expect.any(Number), reports: 3, indicators: 2, score: 75, id: id(1) } }
    expect((await on.own.get<{ opencti: object }>("/api/artifacts?range=all")).opencti).toEqual(shown)
    expect((await on.own.get<{ opencti: object }>(`/api/insights/context?sha256=${OTHERS}`)).opencti).toEqual(shown)
  })

  it("aren't asked about when their source did something else of the operator's", async () => {
    const login = ev({ DateTime: iso(at), ID: "s-1", SourceIp: pub(1), User: "example-operator" })
    on = await withOpencti({ events: [login, capture(1, pub(1), OTHERS), capture(2, pub(2), hash(0xb2))], purge: "usernames:\n  - example-operator\n" })
    expect(await on.known.knownOf({ hashes: [OTHERS, hash(0xb2)] })).toEqual({ [hash(0xb2)]: { known: null } })
    await pause(2300)
    expect(on.cti.values()).toEqual([hash(0xb2)])
  })

  it("aren't asked about when a list changes just before the request", async () => {
    on = await withOpencti({ events })
    const { stamp } = on.client.gate()
    on.saveLists({ ips: [pub(1)] })
    expect(await on.client.lookupValue(OTHERS, stamp)).toEqual({ kind: "refused" })
    expect(on.server.seen).toEqual([])
  })

  it("aren't asked about when they became the operator's while they waited, and then go with a purge", async () => {
    on = await withOpencti({ events: [capture(1, pub(1), OTHERS), capture(2, pub(2), hash(0xb2))] })
    fakeClock()
    await on.known.knownOf({ hashes: [OTHERS, hash(0xb2)] })
    await pass(0)
    await requests(1)
    on.saveLists({ ips: [pub(2)] })
    await pass(4000)
    expect(on.cti.values()).toEqual([OTHERS])
    on.saveLists({ ips: [pub(1)] })
    await on.known.purgeKnown((await import("@/lib/server/purge-stores")).ownOf({ ips: [pub(1)], usernames: [], userAgents: [], strings: [] }))
    expect(fs.existsSync(on.file("opencti-known.json"))).toBe(false)
  })
})

describe("a value that is listed later", () => {
  async function lookedUp() {
    on = await withOpencti({ events: [ev({ DateTime: iso(at), ID: "s-1", SourceIp: pub(1), Command: "id" })] })
    fakeClock()
    await ask(pub(1), pub(2))
    await pass(0)
    await requests(1)
    await pass(2000)
    await requests(2)
    await pass(11_000)
    expect(Object.keys(saved())).toEqual([pub(1), pub(2)])
  }

  it("is shown no more, and dropped from the file", async () => {
    await lookedUp()
    on.saveLists({ ips: [pub(1)] })
    expect(Object.keys((await on.known.knownNow([pub(1), pub(2)]))!)).toEqual([pub(2)])
    expect(Object.keys(saved())).toEqual([pub(2)])
  })

  it("is dropped too when it is the address of the server", async () => {
    await lookedUp()
    on.store.writeSettings({ ...on.store.readSettings()!, address: `https://${pub(2)}` })
    expect(Object.keys((await on.known.knownNow([pub(1), pub(2)]))!)).toEqual([pub(1)])
  })

  it("is purged after the operator's confirmation, from memory and from the file", async () => {
    await lookedUp()
    const before = fs.readFileSync(on.file("opencti-known.json"), "utf8")
    vi.useRealTimers()
    on.saveLists({ ips: [pub(1)] })
    fs.writeFileSync(on.file("opencti-known.json"), before)
    Reflect.deleteProperty(globalThis, "__openctiKnown")
    type Preview = import("@/lib/purge/kinds").PurgePreview
    const { body } = await on.own.post<Preview>("/api/purge", { action: "preview" })
    expect((await on.own.post("/api/purge", { action: "confirm", previewToken: body.token, selected: [...body.rows.keys()] })).status).toBe(200)
    expect(Object.keys(saved())).toEqual([pub(2)])
    expect(fs.readFileSync(on.file("opencti.key"), "utf8")).toBe(TOKEN)
  })
})

describe("the routes", () => {
  it("give what is known of the addresses they show, and leave out what is not public", async () => {
    on = await withOpencti({ events: [ev({ DateTime: iso(at), ID: "s-1", SourceIp: pub(1), Command: "id" }), ev({ DateTime: iso(at), ID: "s-2", SourceIp: "198.51.100.20", Command: "id" }), ev({ DateTime: iso(at), ID: "s-3", SourceIp: "constructor", Command: "id" })] })
    await on.own.get("/api/threads?range=all")
    await requests(1)
    const wanted = { [pub(1)]: { known: true, at: expect.any(Number), reports: 3, indicators: 2, score: 75, id: id(1) } }
    const urls = [
      "/api/events?range=all&withStats=1", "/api/threads?range=all", "/api/threads?range=all&view=sessions", `/api/threads/attacker?range=all&ip=${pub(1)}`, "/api/insights/session?id=s-1", `/api/insights/ip?ip=${pub(1)}`, `/api/opencti/known?values=${pub(1)},constructor,__proto__`,
    ]
    for (const url of urls) expect((await on.own.get<{ opencti?: object }>(url)).opencti, url).toEqual(wanted)
    expect(await on.own.get("/api/events?range=all")).not.toHaveProperty("opencti") // the live feed
    expect(on.server.seen).toHaveLength(1)
  })
})
