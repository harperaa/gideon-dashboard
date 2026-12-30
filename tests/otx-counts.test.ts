import fs from "node:fs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PulsesByIp } from "@/lib/otx"
import type { Entry } from "@/lib/server/otx/counts"
import { endless, fakeClock, json, KEY, pause, pub, pulses, SENSOR, until, withOtx, type WithOtx } from "./otx-util"
import { cpu } from "./perf/timed"
import { ev, iso } from "./thread-events"

// The queue and the cache: when OTX is asked, what is made of its answers, and what pages get.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MINUTE = 60_000
const HOUR = 60 * MINUTE
let on: WithOtx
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

const pageOf = (ip: string) => `https://otx.alienvault.com/indicator/ip/${ip}`
/** What is known of one, which always has its page. */
function rest(ip: string, all: PulsesByIp | undefined) {
  if (!all?.[ip]) return undefined
  const { page, ...known } = all[ip]
  expect(page).toBe(pageOf(ip))
  return known
}
const one = async (ip: string, detail = false) => rest(ip, await on.counts.pulsesOf([ip], { detail }))
const known = async (ip: string) => rest(ip, await on.counts.knownPulses([ip]))
/** Moves the clock, and gives the sockets a moment. */
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await pause(40)
}
const requests = async (n: number) => {
  await until(() => on.otx.seen.length >= n, `request ${n}`)
  await pause(40)
  expect(on.otx.seen).toHaveLength(n)
}
const waiting = () => {
  const { queue, later, busy } = (globalThis as unknown as { __otxCounts: { queue: Set<string>; later: Map<string, unknown>; busy: boolean } }).__otxCounts
  return { queue: [...queue], later: [...later.keys()], busy }
}
const saved = () => (JSON.parse(fs.readFileSync(on.file("otx-counts.json"), "utf8")) as { ips: Record<string, Entry> }).ips

describe("the queue", () => {
  it("answers a page at once, and looks up in the background", async () => {
    on = await withOtx()
    on.otx.reply = endless
    const started = performance.now()
    expect(await on.counts.pulsesOf([pub(1), "10.0.0.1", SENSOR, "x"])).toEqual({ [pub(1)]: { count: null, page: pageOf(pub(1)) } })
    expect(performance.now() - started).toBeLessThan(1000)
    await requests(1)
    expect(await one(pub(1))).toEqual({ count: null })
  })

  it("asks one at a time, at most 30 a minute, the page that is open first", async () => {
    on = await withOtx()
    fakeClock()
    let running = 0
    let most = 0
    const times: number[] = []
    on.otx.reply = (req, res) => {
      times.push(Date.now())
      most = Math.max(most, ++running)
      res.on("close", () => running--)
      json(pulses(2))(req, res)
    }
    await on.counts.pulsesOf(Array.from({ length: 60 }, (_, i) => pub(i + 1)))
    await pass(0)
    await requests(1)
    await on.counts.pulsesOf([pub(101), pub(102)])
    await pass(1900)
    expect(on.otx.seen).toHaveLength(1)
    for (let i = 0; i < 30; i++) await pass(2000)
    expect(times.length).toBeGreaterThan(20)
    expect(Math.min(...times.slice(1).map((t, i) => t - times[i]))).toBeGreaterThanOrEqual(2000)
    expect(on.otx.asked().slice(0, 4)).toEqual([pub(1), pub(101), pub(102), pub(2)])
    expect(new Set(on.otx.asked()).size).toBe(on.otx.seen.length)
    expect(most).toBe(1)
  })

  it("keeps a count for 24 h, in a file of its own that survives a restart", async () => {
    on = await withOtx()
    fakeClock()
    await one(pub(1))
    await pass(0)
    await requests(1)
    const at = (await known(pub(1)))!.at!
    expect(await one(pub(1))).toEqual({ count: 3, at })
    await pass(11_000)
    expect(fs.statSync(on.file("otx-counts.json")).mode & 0o777).toBe(0o600)
    expect(Object.keys(saved())).toEqual([pub(1)])
    Reflect.deleteProperty(globalThis, "__otxCounts")
    expect(await one(pub(1))).toEqual({ count: 3, at })
    await pass(23 * HOUR)
    expect(await one(pub(1))).toEqual({ count: 3, at })
    expect(on.otx.seen).toHaveLength(1)
    await pass(HOUR)
    expect(await one(pub(1))).toEqual({ count: 3, at, old: true })
    await pass(0)
    await requests(2)
    expect(await known(pub(1))).toEqual({ count: 3, at: expect.any(Number) })
  })

  it("keeps 10,000 addresses, the newest", async () => {
    on = await withOtx()
    const entry: Entry = { at: Date.now(), count: 1, names: [], falsePositive: false, whitelisted: false, flagsKnown: true }
    const ips = Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`2001:db8::${(i + 1).toString(16)}`, entry]))
    fs.writeFileSync(on.file("otx-counts.json"), JSON.stringify({ version: 1, ips }))
    Reflect.deleteProperty(globalThis, "__otxCounts")
    fakeClock()
    expect(await known("2001:db8::1")).toMatchObject({ count: 1 })
    await one(pub(1))
    await pass(0)
    await requests(1)
    expect(await known("2001:db8::1")).toEqual({ count: null })
    await pass(11_000)
    expect(Object.keys(saved())).toHaveLength(10_000)
  })

  it("can read the largest file it writes", async () => {
    on = await withOtx()
    // Each character takes four bytes, or six with the escape that JSON has for a half of one.
    for (const c of ["\u{1f41d}", "\ud83d", "\"", "\u0e01"]) {
      const entry = on.counts.entryOf(pulses(1_000_000, Array<string>(50).fill(c.repeat(500))), Date.now())
      expect(entry.names.length, c).toBeGreaterThan(0)
      const one = JSON.stringify({ "2001:0db8:ffff:ffff:ffff:ffff:ffff:ffff": entry })
      expect(10_000 * (Buffer.byteLength(one) + 1), c).toBeLessThan(32 * 1024 * 1024)
    }
    const entry = on.counts.entryOf(pulses(10, Array<string>(10).fill("\u{1f41d}".repeat(500))), Date.now())
    const file = JSON.stringify({ version: 1, ips: Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`2001:db8:ffff:ffff:ffff:ffff:ffff:${(i + 1).toString(16)}`, entry])) })
    fs.writeFileSync(on.file("otx-counts.json"), file)
    Reflect.deleteProperty(globalThis, "__otxCounts")
    expect(await known("2001:db8:ffff:ffff:ffff:ffff:ffff:1")).toMatchObject({ count: 10 })
  })

  it.each(["{", "[]", "null", `{"ips":{"${pub(1)}":{"at":"x","count":0}}}`, `{"ips":{"${pub(1)}":{"at":1,"count":-1,"names":[],"falsePositive":false,"whitelisted":false,"flagsKnown":true}}}`])("starts over with a damaged cache: %s", async (text) => {
    on = await withOtx()
    fs.writeFileSync(on.file("otx-counts.json"), text)
    Reflect.deleteProperty(globalThis, "__otxCounts")
    expect(await known(pub(1))).toEqual({ count: null })
  })

  it("does nothing for the demo", async () => {
    on = await withOtx({ env: { GIDEON_DEMO: "true", GIDEON_LOG_FILE: "/nonexistent/events.log" } })
    expect(on.client.gate().problems).toEqual([])
    expect(await one(pub(1))).toBeUndefined()
    await on.own.get("/api/threads?range=all")
    await pause(100)
    expect(on.otx.seen).toEqual([])
  })

  it("does nothing without a key, and after a shutdown began", async () => {
    on = await withOtx({ key: null })
    expect(await one(pub(1))).toBeUndefined()
    on.client.setKey(KEY)
    const shutdown = (globalThis as unknown as { __shutdown: { stopping: boolean; onStop: Set<() => void> } }).__shutdown
    await on.counts.pulsesOf([pub(1), pub(2)])
    await requests(1)
    await until(() => !!(globalThis as unknown as { __otxCounts: { entries: Map<string, unknown> } }).__otxCounts.entries.size)
    shutdown.stopping = true
    try {
      shutdown.onStop.forEach((fn) => fn())
      expect(Object.keys(saved())).toEqual([pub(1)]) // what was known is written
      await one(pub(3))
      await pause(2300)
      expect(on.otx.seen).toHaveLength(1)
    } finally {
      shutdown.stopping = false
    }
  })
})

describe("when OTX doesn't answer", () => {
  it("keeps the last count with its age, never 0, and tries after 1, 2, 4 … 60 minutes", async () => {
    on = await withOtx()
    fakeClock()
    await one(pub(1))
    await pass(0)
    await requests(1)
    await pass(25 * HOUR)
    on.otx.reply = (req) => req.socket.destroy()
    expect(await one(pub(1))).toMatchObject({ count: 3, old: true })
    expect(await one(pub(2))).toEqual({ count: null })
    await pass(0)
    await requests(2)
    expect(await on.config()).toMatchObject({ down: true, retryAt: Date.now() + MINUTE })
    let n = 2
    for (const minutes of [1, 2, 4, 8, 16, 32, 60, 60]) {
      await pass(minutes * MINUTE - 1000)
      expect(on.otx.seen, `before ${minutes} min`).toHaveLength(n)
      await pass(1000)
      await requests(++n)
    }
    expect(await known(pub(1))).toMatchObject({ count: 3, old: true })
    expect(await known(pub(2))).toEqual({ count: null })
    on.otx.reply = json(pulses(0))
    await pass(HOUR)
    await requests(++n)
    await pass(2000)
    await requests(++n)
    expect(await known(pub(1))).toEqual({ count: 0, at: expect.any(Number) })
    expect(await known(pub(2))).toEqual({ count: 0, at: expect.any(Number) })
    expect(await on.config()).toMatchObject({ down: false, retryAt: null })
    expect(logged.filter((l) => l.startsWith("otx:"))).toEqual(["otx: no answer; the last counts stay", "otx: answers again"])
  })

  it("goes on with the others when it has an error for one address", async () => {
    on = await withOtx()
    fakeClock()
    on.otx.reply = (req, res) => (req.url!.includes(`/${pub(1)}/`) ? json("down", 503) : json(pulses(1)))(req, res)
    await on.counts.pulsesOf([pub(1), pub(2)])
    await pass(0)
    await requests(1)
    await pass(MINUTE)
    await requests(2)
    expect(on.otx.asked()).toEqual([pub(1), pub(2)])
    expect(await known(pub(1))).toEqual({ count: null })
    expect(await known(pub(2))).toMatchObject({ count: 1 })
  })

  it("goes on with the others when one address always takes too long", async () => {
    on = await withOtx()
    fakeClock()
    on.otx.reply = (req, res) => (req.url!.includes(`/${pub(1)}/`) ? endless : json(pulses(1)))(req, res)
    await on.counts.pulsesOf([pub(1), pub(2), pub(3), pub(4)])
    await pass(0)
    await requests(1)
    await pass(15_000)
    await until(() => waiting().later.length === 1)
    expect(await on.config()).toMatchObject({ down: true })
    await pass(MINUTE)
    await requests(2)
    // One answer ends the wait for everyone.
    expect(await on.config()).toMatchObject({ down: false, retryAt: null })
    for (let i = 0; i < 4; i++) await pass(2000)
    expect(on.otx.asked().slice(0, 4)).toEqual([pub(1), pub(2), pub(3), pub(4)])
    for (const n of [2, 3, 4]) expect(await known(pub(n))).toMatchObject({ count: 1 })
    expect(await known(pub(1))).toEqual({ count: null })
    // It is tried again, less and less often, and doesn't hold up a new one for long.
    await pass(15_000)
    await until(() => !waiting().busy)
    await one(pub(5))
    await pass(MINUTE)
    expect(on.otx.asked().filter((ip) => ip === pub(5))).toHaveLength(1)
    expect(await known(pub(5))).toMatchObject({ count: 1 })
  })

  /**
   * A page with these addresses, loaded again every `every` ms, or once. The first `slow` of them
   * never get an answer. Gives after how many minutes all others have a count.
   */
  async function minutesFor({ slow, others, every, reply = endless, step = 2000 }: { slow: number; others: number; every?: number; reply?: typeof endless; step?: number }) {
    on = await withOtx()
    fakeClock()
    const ips = Array.from({ length: slow + others }, (_, i) => pub(i + 1))
    const isSlow = (url: string) => ips.slice(0, slow).some((ip) => url.includes(`/${ip}/`))
    const times: number[] = []
    on.otx.reply = (req, res) => {
      times.push(Date.now())
      ;(isSlow(req.url!) ? reply : json(pulses(1)))(req, res)
    }
    const started = Date.now()
    let loaded = -Infinity
    const isDone = async () => Object.values((await on.counts.knownPulses(ips.slice(slow)))!).every((p) => p.count === 1)
    while (Date.now() - started < HOUR && !(await isDone())) {
      if (Date.now() - loaded >= (every ?? Infinity)) {
        loaded = Date.now()
        await on.counts.pulsesOf(ips)
      }
      await pass(step)
    }
    expect(await isDone()).toBe(true)
    expect(Math.min(...times.slice(1).map((t, i) => t - times[i]))).toBeGreaterThanOrEqual(2000)
    return (Date.now() - started) / MINUTE
  }
  const reset: typeof endless = (req) => void req.socket.destroy()

  it.each([["takes too long", endless], ["is cut off", reset]])("one address that always %s doesn't hold up the others, with a page that loads again every 15 s", async (_, reply) => {
    expect(await minutesFor({ slow: 1, others: 10, every: 15_000, reply })).toBeLessThan(3)
  }, 60_000)

  it.each([["take too long", endless], ["are cut off", reset]])("nor do four that always %s, every 10 min", async (_, reply) => {
    expect(await minutesFor({ slow: 4, others: 10, every: 10 * MINUTE, reply, step: 5000 })).toBeLessThan(12)
  }, 60_000)

  it("nor do ten in a page that is loaded once", async () => {
    expect(await minutesFor({ slow: 10, others: 5, step: 5000 })).toBeLessThan(25)
  }, 90_000)

  it("a new one every minute that is cut off doesn't hold up those that waited before", async () => {
    on = await withOtx()
    fakeClock()
    const waited = Array.from({ length: 5 }, (_, i) => pub(i + 1))
    on.otx.reply = (req, res) => (waited.some((ip) => req.url!.includes(`/${ip}/`)) ? json(pulses(1)) : reset)(req, res)
    await on.counts.pulsesOf([pub(100), ...waited])
    await pass(0)
    for (let i = 1; i <= 12; i++) {
      await on.counts.pulsesOf([pub(100 + i)])
      for (let s = 0; s < 60; s += 10) await pass(10_000)
    }
    expect(waited.filter((ip) => on.otx.asked().includes(ip))).toEqual(waited)
  })

  it("waits for a new address no longer than two minutes, but still as long as a 429 says", async () => {
    on = await withOtx()
    fakeClock()
    on.otx.reply = reset
    await one(pub(1))
    await pass(0)
    for (const minutes of [1, 2, 4, 8]) await pass(minutes * MINUTE)
    await requests(5)
    await one(pub(2)) // the next try of the first one is 16 minutes away
    expect(await on.config()).toMatchObject({ down: true, retryAt: Date.now() + 2 * MINUTE })
    on.otx.reply = json("", 429, { "Retry-After": "600" })
    await pass(2 * MINUTE)
    await requests(6)
    expect(on.otx.asked().at(-1)).toBe(pub(2))
    await one(pub(3))
    await pass(10 * MINUTE - 1000)
    expect(on.otx.seen).toHaveLength(6)
    await pass(1000)
    await requests(7)
  })

  it("remembers tries only of what waits: not of what was cut off, listed or purged", async () => {
    on = await withOtx()
    fakeClock()
    on.otx.reply = (req) => req.socket.destroy()
    await on.counts.pulsesOf([pub(1), pub(2), pub(3)])
    await pass(0)
    await requests(1)
    await pass(MINUTE)
    await requests(2)
    await pass(2 * MINUTE)
    await requests(3)
    const all = [pub(1), pub(2), pub(3)]
    expect(waiting()).toMatchObject({ queue: expect.arrayContaining(all), later: expect.arrayContaining(all) })
    await on.counts.purgeCounts((await import("@/lib/server/purge-stores")).ownOf({ ips: [pub(1)], usernames: [], userAgents: [], strings: [] }))
    expect(waiting().queue).not.toContain(pub(1))
    expect(waiting().later).not.toContain(pub(1))
    on.saveLists({ ips: [pub(2)] })
    await one(pub(3))
    expect(waiting()).toMatchObject({ queue: [pub(3)], later: [pub(3)] })
    await on.counts.pulsesOf(Array.from({ length: 1000 }, (_, i) => `2001:db8::${(i + 1).toString(16)}`))
    expect(waiting().queue).toHaveLength(1000)
    expect(waiting().later).toEqual([])
  })

  it.each([
    ["seconds", "300", 5 * MINUTE], ["none at all", "0", 2000], ["no number", "soon", MINUTE], ["nothing", undefined, MINUTE], ["more than a day", "9999999", 24 * HOUR],
  ])("waits as long as a 429 says: %s", async (_, header, wait) => {
    on = await withOtx()
    fakeClock()
    on.otx.reply = json("", 429, header === undefined ? {} : { "Retry-After": header })
    await on.counts.pulsesOf([pub(1), pub(2)])
    await pass(0)
    await requests(1)
    await one(pub(3)) // another page doesn't change that
    await pass(wait - 1000)
    expect(on.otx.seen).toHaveLength(1)
    await pass(1000)
    await requests(2)
    expect(await known(pub(1))).toEqual({ count: null })
  })

  it("waits longer after each 429 without a time", async () => {
    on = await withOtx()
    fakeClock()
    on.otx.reply = json("", 429)
    await one(pub(1))
    await pass(0)
    await requests(1)
    await pass(MINUTE)
    await requests(2)
    await pass(MINUTE)
    expect(on.otx.seen).toHaveLength(2)
    await pass(MINUTE)
    await requests(3)
  })

  it.each([401, 403])("stops after a %i until the key is tested or replaced", async (status) => {
    on = await withOtx()
    fakeClock()
    on.otx.reply = json("", status)
    await on.counts.pulsesOf([pub(1), pub(2)])
    await pass(0)
    await requests(1)
    expect(await on.config()).toMatchObject({ set: true, paused: true, problems: [] })
    await one(pub(3))
    await pass(48 * HOUR)
    expect(on.otx.seen).toHaveLength(1)
    on.otx.reply = json(pulses(5))
    await on.own.post("/api/config/otx", { action: "set", key: "another-example-key" })
    expect(await on.config()).toMatchObject({ paused: false })
    await one(pub(1))
    await pass(2000)
    await requests(2)
    expect(await known(pub(1))).toMatchObject({ count: 5 })
  })
})

describe("odd answers", () => {
  const good = pulses(1)
  it.each<[string, unknown]>([
    ["no body", null], ["no pulse_info", {}], ["null", { pulse_info: null }], ["a list", { pulse_info: [] }], ["text", { pulse_info: "3" }],
    ["no count", { pulse_info: { pulses: [] } }], ["a count of null", { pulse_info: { count: null, pulses: [] } }], ["a count as text", { pulse_info: { count: "0", pulses: [] } }],
    ["a negative count", { pulse_info: { count: -1, pulses: [] } }], ["a fraction", { pulse_info: { count: 1.5, pulses: [] } }], ["a huge count", { pulse_info: { count: 1e12, pulses: [] } }],
    ["false", { pulse_info: { count: false, pulses: [] } }], ["no list", { pulse_info: { count: 0 } }], ["a list that is none", { pulse_info: { count: 2, pulses: {} } }],
    ["fewer than are listed", { pulse_info: { count: 0, pulses: [{ id: "a", name: "b" }] } }],
  ])("%s: unknown, and not 0", async (_, body) => {
    on = await withOtx()
    const entry = on.counts.entryOf(body as Record<string, unknown> | null, 1)
    expect(entry).toMatchObject({ count: null, names: [], falsePositive: false, whitelisted: false })
  })

  it("only a valid 0 is 0, and a list may be shorter than the count", async () => {
    on = await withOtx()
    expect(on.counts.entryOf(pulses(0), 1)).toEqual({ at: 1, count: 0, names: [], falsePositive: false, whitelisted: false, flagsKnown: true })
    expect(on.counts.entryOf(pulses(500), 1).count).toBe(500)
  })

  it("are asked for again after an hour, and so is a 404", async () => {
    on = await withOtx()
    fakeClock()
    on.otx.reply = json({ detail: "x" }, 404)
    await one(pub(1))
    await pass(0)
    await requests(1)
    expect(await one(pub(1))).toEqual({ count: null, at: expect.any(Number) })
    await pass(HOUR - MINUTE)
    await one(pub(1))
    await pass(0)
    expect(on.otx.seen).toHaveLength(1)
    await pass(MINUTE)
    await one(pub(1))
    await pass(0)
    await requests(2)
  })

  it.each<[string, object, boolean, boolean, boolean]>([
    ["both sources", { validation: [{ source: "false_positive", message: "x" }, { source: "whitelist" }] }, true, true, true],
    ["the list of false positives", { false_positive: [{ assessment: "anything" }] }, true, false, true],
    ["another source", { validation: [{ source: "majestic", message: "Whitelisted IP" }] }, false, false, true],
    ["no lists", { validation: undefined, false_positive: undefined }, false, false, false],
    ["null", { validation: null, false_positive: null }, false, false, false],
    ["odd entries", { validation: [null, 1, { source: 2 }], false_positive: [] }, false, false, false],
    ["text", { validation: "whitelist", false_positive: "yes" }, false, false, false],
  ])("flags: %s", async (_, more, falsePositive, whitelisted, flagsKnown) => {
    on = await withOtx()
    expect(on.counts.entryOf({ ...good, ...more }, 1)).toMatchObject({ count: 1, falsePositive, whitelisted, flagsKnown })
  })

  it("names are few and short, and never have the key in them", async () => {
    on = await withOtx()
    const names = ["<b>x</b>", "y".repeat(5000), `with ${KEY}`, " ", ...Array.from({ length: 500 }, (_, i) => `n${i}`)]
    const { names: kept } = on.counts.entryOf({ pulse_info: { count: 9000, pulses: [null, 1, { name: 5 }, { name: { a: 1 } }, ...names.map((name) => ({ name }))] } }, 1)
    expect(kept.length).toBeLessThanOrEqual(10)
    expect(kept[0]).toBe("<b>x</b>")
    expect(Math.max(...kept.map((n) => n.length))).toBeLessThanOrEqual(121)
    expect(kept.join()).not.toContain(KEY)
  })

  const hide = (text: string) => [...text].join("\u{e0100}")
  const name = (text: string) => on.counts.entryOf({ pulse_info: { count: 1, pulses: [{ name: text }] } }, 1).names
  it("names are cut however they are written", async () => {
    on = await withOtx()
    const [long] = name(`\u{e0110}a${" \u{e0100}b".repeat(400)}\u{e0100}`)
    expect(long.length).toBeLessThanOrEqual(121)
    expect(long).not.toMatch(/[\u{e0100}-\u{e01ef}]/u)
    expect(name("caf\u00e9 \u{1f41d} botnet")).toEqual(["caf\u00e9 \u{1f41d} botnet"])
    for (const part of [" \u200bb", "b\u0301", "b\u3164 ", " \u0085b"]) {
      const [cut] = name(part.repeat(2000 / part.length))
      expect(cut.length, part).toBeGreaterThan(100)
      expect(cut.length, part).toBeLessThanOrEqual(121)
    }
    for (const nothing of ["\u0335", "\u3164", "\u200b"]) expect(name(nothing.repeat(2000))).toEqual([])
    expect(name("y".repeat(2000))[0]).toMatch(/^y{100}/)
    expect(name("y".repeat(2001))).toEqual([])
  })

  it("names that are too long are not even read, for some of them would take the square of their length", async () => {
    on = await withOtx()
    // Marks of two kinds in turn, which have to be put in order. It ends at the first size that takes too long.
    for (const length of [2000, 20_000, 200_000, 4_000_000]) {
      // Of the processor, for this machine may have a lot else to do.
      expect(await cpu(async () => void on.counts.entryOf(pulses(10, Array<string>(10).fill(`a${"\u0301\u0316".repeat(length / 2 - 1)}`)), 1)), `${length}`).toBeLessThan(500)
    }
  })

  it("names with a listed value in them are not kept", async () => {
    const mine = pub(9)
    on = await withOtx({ lists: { ips: [mine], hostnames: ["unlisted-lab.example"] } })
    const { maskOut } = await import("@/lib/server/always-mask")
    for (const text of [mine, `from ${mine} port`, hide(mine), [...mine].join("\u0301"), `${[...mine].join("\u0335")}\u0335`, `\u{e0110}${hide(`from ${mine}`)}`, "at unlisted-lab.example", `${"x".repeat(115)} ${mine}`]) expect(name(text), text).toEqual([])
    for (const listed of [mine, "unlisted-lab.example"]) {
      const split = `${listed.slice(0, 4)}\u00ad${listed.slice(4)}`
      const texts = ["\u3164", "\uffa0", "\u0085", "\ufffd", "\u200b"].flatMap((c) => [[...listed].join(c), `lab${c}${listed}${c}x7`, `7${c}${listed}`, `x${c}${split}`, `${c} ${listed} ${c}`])
      for (const text of [...texts, `a${"\u200b".repeat(5000)}b\u3164${listed}\u3164c`]) expect(name(text), text).toEqual([])
    }
    const wide = (text: string) => [...text].map((c) => String.fromCodePoint(c.charCodeAt(0) + 0xfee0)).join("")
    for (const text of [wide(mine), wide("unlisted-lab.example"), `x ${wide(mine)} y`]) expect(name(text), text).toEqual([])
    // With a colour too, which a terminal doesn't show and a browser shows in part.
    for (const listed of [mine, "unlisted-lab.example"]) for (const colour of ["\u001b[0m", "\u001b[31m", "\u001b[1;32m"]) {
      for (const text of [`\u26a0\ufe0f scan ${colour}${listed}`, `${colour}${listed}\u3164`, `\u3164${colour}${listed} x`, `scan \ufe0f${colour}${listed}\u001b[0m`, `\u200b ${colour}${wide(listed)}`]) expect(name(text), text).toEqual([])
    }
    expect(name("\u26a0\ufe0f scan of a botnet")).toHaveLength(1)
    // Others stay as they are written.
    for (const text of [`${wide("botnet")} ${wide("7")}`, "one \u2013 two\u2013three \u2122 \u2460"]) expect(name(text)).toEqual([text])
    expect(name(maskOut(mine)).join()).not.toMatch(/[\u{e0100}-\u{e01ef}]/u) // no reference
  })

  it("names with a character that doesn't show inside a word are not kept, whatever they say", async () => {
    on = await withOtx()
    for (const c of ["\u3164", "\u00ad", "\u200b", "\u0085", "\ufeff", "\u{e0101}", "\u034f"]) {
      expect(name(`bot${c}net`), c).toEqual([])
      expect(name(`a b${c}\u0301${c}c`), c).toEqual([])
      expect(name(`${c}botnet ${c} two${c} `), c).toEqual([expect.stringMatching(/^botnet\s+two\s*$/)])
    }
    // Accents and the vowel signs of a script belong to their words.
    for (const text of ["cafe\u0301", "\u0e20\u0e32\u0e29\u0e32 \u0e01\u0e47", "\ud55c\uad6d\uc5b4".normalize("NFD")]) expect(name(text), text).toHaveLength(1)
  })

  it("names with the key in them are not kept, also when it would be cut", async () => {
    on = await withOtx()
    for (const text of [`${"x".repeat(110)}${KEY}`, hide(KEY), [...KEY].join("\u0335"), [...KEY].join("\u3164"), [...KEY].join("\u0085"), `a\u3164${KEY}\u3164b`, `\u{e0110}${hide(KEY)}`]) expect(name(text)).toEqual([])
  })
})

describe("an address that is listed later", () => {
  async function lookedUp(reply = json(pulses(4))) {
    on = await withOtx({ events: [ev({ DateTime: iso(Date.now() - 9000), ID: "s-1", SourceIp: pub(1), Command: "id" })] })
    fakeClock()
    on.otx.reply = reply
    await on.counts.pulsesOf([pub(1), pub(2)])
    await pass(0)
    await requests(1)
    await pass(2000)
    await requests(2)
    await pass(11_000)
    expect(Object.keys(saved())).toEqual([pub(1), pub(2)])
  }

  it("has no count any more, and is dropped from the file", async () => {
    await lookedUp()
    on.saveLists({ ips: [pub(1)] })
    expect(await on.counts.knownPulses([pub(1), pub(2)])).toEqual({ [pub(2)]: { count: 4, at: expect.any(Number), page: pageOf(pub(2)) } })
    expect(Object.keys(saved())).toEqual([pub(2)])
    on.saveLists({})
    expect(await known(pub(1))).toEqual({ count: null })
  })

  it("is never shown while a full cache is still compared with the list, and is dropped from the file soon", async () => {
    on = await withOtx()
    const entry: Entry = { at: Date.now(), count: 1, names: [], falsePositive: false, whitelisted: false, flagsKnown: true }
    const others = Array.from({ length: 1500 }, (_, i) => `2001:db8::${(i + 1).toString(16)}`)
    fs.writeFileSync(on.file("otx-counts.json"), JSON.stringify({ version: 1, ips: Object.fromEntries([pub(3), ...others, pub(1), pub(2)].map((ip) => [ip, entry])) }))
    Reflect.deleteProperty(globalThis, "__otxCounts")
    fakeClock()
    on.saveLists({ ips: [pub(1), pub(3)] })
    const all = [pub(1), pub(2), pub(3)]
    expect(Object.keys((await on.counts.knownPulses(all))!)).toEqual([pub(2)])
    expect(Object.keys(saved())).toContain(pub(1)) // not yet
    await pass(60)
    // Another change in between, and then lists that can't be read: nothing of the others is lost.
    on.saveLists({ ips: [pub(1)] })
    expect(Object.keys((await on.counts.knownPulses(all))!)).toEqual([pub(2), pub(3)])
    fs.writeFileSync(on.file("owner-identifiers.json"), "{")
    await pass(60)
    expect(await on.counts.knownPulses(all)).toBeUndefined()
    on.saveLists({ ips: [pub(1)] })
    expect(Object.keys((await on.counts.knownPulses(all))!)).toEqual([pub(2), pub(3)])
    for (let i = 0; i < 12; i++) await pass(60)
    await pass(10_000)
    expect(Object.keys(saved())).toEqual([...others, pub(2)])
  })

  it("is dropped too when it becomes one of the dashboard's own", async () => {
    await lookedUp()
    fs.writeFileSync(on.file("llm.json"), JSON.stringify({ global: { host: `http://${pub(1)}:11434` } }))
    await known(pub(2))
    expect(Object.keys(saved())).toEqual([pub(2)])
    fs.writeFileSync(on.file("alerts.json"), JSON.stringify({ channels: [{ url: `https://${pub(2)}/hook` }] }))
    await known(pub(3))
    expect(saved()).toEqual({})
  })

  const PICKED = { ips: [pub(1)], usernames: [], userAgents: [], strings: [] }
  const purge = async () => on.counts.purgeCounts((await import("@/lib/server/purge-stores")).ownOf(PICKED))
  it("is purged from a file that can't be read, and from what a crash left behind", async () => {
    on = await withOtx()
    const file = on.file("otx-counts.json")
    const left = on.file("otx-counts.json.0123456789ab.tmp")
    for (const content of [`{"ips":{"${pub(1)}":`, `{"ips":{"${pub(1)}":{"at":1}}}`, `"${pub(1)}${" ".repeat(33 * 1024 * 1024)}"`]) {
      Reflect.deleteProperty(globalThis, "__otxCounts")
      fs.writeFileSync(file, content)
      fs.writeFileSync(left, pub(1))
      await purge()
      expect(fs.existsSync(file)).toBe(false)
      expect(fs.existsSync(left)).toBe(false)
    }
  })

  /** A full cache with three addresses and a hash that matter, two of them at its end. */
  const full = async () => {
    on = await withOtx()
    const entry: Entry = { at: Date.now(), count: 1, names: [], falsePositive: false, whitelisted: false, flagsKnown: true }
    const others = Array.from({ length: 5000 }, (_, i) => `2001:db8::${(i + 1).toString(16)}`)
    fs.writeFileSync(on.file("otx-counts.json"), JSON.stringify({ version: 1, ips: Object.fromEntries([...others, pub(1), pub(2), pub(3), "a".repeat(64)].map((ip) => [ip, entry])) }))
    Reflect.deleteProperty(globalThis, "__otxCounts")
    return others
  }

  it("is gone from the file when the purge says so, with all else that the list has by now, and every hash", async () => {
    const others = await full()
    on.saveLists({ ips: [pub(1), pub(2)] })
    expect(Object.keys((await on.counts.knownPulses([pub(1), pub(2), pub(3)]))!)).toEqual([pub(3)]) // the rest goes on in the background
    expect(Object.keys(saved())).toContain(pub(2))
    await purge() // of address 1 alone
    expect(Object.keys(saved())).toEqual([...others, pub(3)])
  })

  it("doesn't come back when the key is removed during a purge", async () => {
    await full()
    const file = on.file("otx-counts.json")
    const purged = purge()
    on.counts.forgetCounts()
    expect(fs.existsSync(file)).toBe(false)
    await purged
    expect(fs.existsSync(file)).toBe(false)

    // Nor is anything skipped that is there by then.
    await on.close()
    await full()
    const text = fs.readFileSync(on.file("otx-counts.json"), "utf8")
    const again = purge()
    on.counts.forgetCounts()
    fs.writeFileSync(on.file("otx-counts.json"), text)
    await again
    expect(Object.keys(saved())).toContain(pub(2))
    expect(Object.keys(saved())).not.toContain(pub(1))
  })

  it("is compared again from the start when a stop came in between", async () => {
    const others = await full()
    on.saveLists({ ips: [pub(1), pub(2)] })
    await on.counts.knownPulses([pub(3)])
    expect(Object.keys(saved())).toContain(pub(1))
    // Without a chance to save: a crash.
    const before = fs.readFileSync(on.file("otx-counts.json"), "utf8")
    on.counts.forgetCounts()
    fs.writeFileSync(on.file("otx-counts.json"), before)
    vi.resetModules()
    const again = await import("@/lib/server/otx/counts")
    await again.knownPulses([pub(3)])
    await until(() => !Object.keys(saved()).some((ip) => [pub(1), pub(2)].includes(ip)), "the comparison")
    expect(Object.keys(saved())).toEqual([...others, pub(3), "a".repeat(64)])
    again.forgetCounts()
  })

  it("isn't said to be purged when the file could not be written", async () => {
    await lookedUp()
    vi.useRealTimers()
    fs.chmodSync(on.own.dir, 0o500)
    try {
      await expect(purge()).rejects.toThrow()
    } finally {
      fs.chmodSync(on.own.dir, 0o700)
    }
    expect(fs.readFileSync(on.file("otx-counts.json"), "utf8")).toContain(pub(1))
    await purge() // the next try does it
    expect(Object.keys(saved())).toEqual([pub(2)])
  })

  it("is not looked up when it was waiting, and its answer is dropped when it was on its way", async () => {
    on = await withOtx()
    let answer = () => {}
    on.otx.reply = (req, res) => void (answer = () => json(pulses(4))(req, res))
    await on.counts.pulsesOf([pub(1), pub(2)])
    await requests(1)
    on.saveLists({ ips: [pub(1), pub(2)] })
    answer()
    await pause(2300)
    expect(on.otx.asked()).toEqual([pub(1)])
    on.saveLists({})
    expect(await known(pub(1))).toEqual({ count: null })
  })

  it("is purged with the names of pulses that have a listed value in them", async () => {
    await lookedUp((req, res) => json(pulses(1, [req.url!.includes(pub(2)) ? `Seen from ${pub(1)}` : "x"]))(req, res))
    const before = fs.readFileSync(on.file("otx-counts.json"), "utf8")
    vi.useRealTimers()
    on.saveLists({ ips: [pub(1)] })
    fs.writeFileSync(on.file("otx-counts.json"), before)
    Reflect.deleteProperty(globalThis, "__otxCounts")
    type Preview = import("@/lib/purge/kinds").PurgePreview
    const { body } = await on.own.post<Preview>("/api/purge", { action: "preview" })
    expect((await on.own.post("/api/purge", { action: "confirm", previewToken: body.token, selected: [...body.rows.keys()] })).status).toBe(200)
    expect(fs.existsSync(on.file("otx-counts.json"))).toBe(false) // both were in it, and nothing else
  })
})

describe("the routes", () => {
  it("leave a mask out, whatever is written after it", async () => {
    on = await withOtx({ lists: { ips: [pub(9)] } })
    on.otx.reply = json(pulses(3))
    await one(pub(77))
    await requests(1)
    await until(() => !waiting().busy)
    const { maskOut } = await import("@/lib/server/always-mask")
    const { linkForm } = await import("@/lib/mask-ref")
    const mask = maskOut(pub(9))
    const link = linkForm(`${mask}0`)
    expect(link).toMatch(/^m:.*;0$/)
    for (const ip of [link, `${linkForm(mask)};1`, `${mask}2`, linkForm(mask)]) {
      const { otx } = await on.own.get<{ otx: object }>(`/api/otx/counts?ips=${encodeURIComponent(`${ip},${pub(77)}`)}`)
      expect(otx, ip).toEqual({ [pub(77)]: { count: 3, at: expect.any(Number), page: pageOf(pub(77)) } })
    }
    expect(on.own.sent.join("\n")).not.toMatch(/203\.0\.113\.9(?!\d)/)
  })

  it("give the same for a listed address as for one that nothing is known of", async () => {
    on = await withOtx({ lists: { ips: [pub(9)] } })
    for (const detail of ["", "&detail=1"]) {
      const [listed, unknown] = [await on.own.get(`/api/otx/counts?ips=${pub(9)}${detail}`), await on.own.get(`/api/otx/counts?ips=${pub(8)}${detail}`)]
      expect(listed).toEqual({ otx: {} })
      expect(unknown).toEqual(listed)
    }
  })

  it("give what is a name of a property elsewhere as nothing", async () => {
    on = await withOtx()
    for (const ip of ["constructor", "__proto__", "toString"]) expect((await on.own.get<{ otx: object }>(`/api/otx/counts?ips=${ip}`)).otx).toEqual({})
    const { lookedUp } = await import("@/components/use-looked-up")
    for (const ip of ["constructor", "__proto__", "toString"]) expect(lookedUp({}, ip)).toBeUndefined()
    expect(lookedUp(JSON.parse(`{"__proto__":{"count":1}}`), "count")).toBeUndefined()
  })

  it("give the counts of the addresses they show, each with its link, and names for one", async () => {
    const at = Date.now() - 9000
    on = await withOtx({ events: [ev({ DateTime: iso(at), ID: "s-1", SourceIp: pub(1), Command: "id" }), ev({ DateTime: iso(at), ID: "s-2", SourceIp: "198.51.100.20", Command: "id" })] })
    on.otx.reply = json(pulses(2, ["<b>One</b>", "Two"], { validation: [{ source: "whitelist" }] }))
    const urls = ["/api/events?range=all&withStats=1", "/api/threads?range=all", "/api/threads?range=all&view=sessions", `/api/threads/attacker?range=all&ip=${pub(1)}`, "/api/insights/session?id=s-1"]
    await on.own.get(urls[1])
    await requests(1)
    const count = { count: 2, at: expect.any(Number), whitelisted: true, page: pageOf(pub(1)) }
    const detail = { ...count, names: ["<b>One</b>", "Two"] }
    for (const url of urls) expect((await on.own.get<{ otx?: object }>(url)).otx, url).toEqual({ [pub(1)]: count })
    expect((await on.own.get<{ otx: object }>(`/api/insights/ip?ip=${pub(1)}`)).otx).toEqual({ [pub(1)]: detail })
    expect((await on.own.get<{ otx: object }>(`/api/otx/counts?ips=${pub(1)}&detail=1`)).otx).toEqual({ [pub(1)]: detail })
    expect(on.otx.seen).toHaveLength(1)
  })
})
