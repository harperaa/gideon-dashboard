// How much processor time a page of events takes whose texts can be read in very many ways: one
// part again and again, or other parts each time, long or short (vitest project "perf", run by
// `pnpm test`).
import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { setup, type Own } from "../always-mask-fixture"
import { HEADER, mixes, oddTexts, PIECES, repeated } from "../mixed-texts"
import { pub } from "../otx-util"
import { ev, http, iso } from "../thread-events"
import { cpu, inReferences } from "./timed"

const ROWS = 50
const LENGTH = 8000
const LISTS = { version: 1, ips: ["192.0.2.10", "198.51.100.0/24", "2001:db8::10", "2001:db8:5::/48"], hostnames: ["host.example.com", "nasbox"], usernames: ["caseyops", "casey"] }
const inBase64 = (text: string) => Buffer.from(text).toString("base64").slice(0, LENGTH - 4)
const same = (text: string) => Array<string>(ROWS).fill(text)
/** A quarter of the page in short texts, each as a value of its own. */
const short = (length: number) => mixes(length, (ROWS * LENGTH) / 4 / length, length)

let own: Own
beforeEach(async () => {
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
})
afterEach(() => own.cleanup())

// The limits are for a machine that is busy or slow: on a fast one, all of these take less than half of it.
it.each<[string, () => string[], number]>([
  ["one piece", () => same(repeated(PIECES[0], LENGTH)), 5000],
  ["one piece with other backslashes", () => same(repeated(PIECES[1], LENGTH)), 5000],
  ["50 mixes", () => mixes(3, ROWS, LENGTH), 8000],
  ["50 others", () => mixes(4, ROWS, LENGTH), 8000],
  ["one piece in base64", () => same(inBase64(repeated(PIECES[0], 5900))), 5000],
  ["50 mixes in base64", () => mixes(3, ROWS, 5900).map(inBase64), 8000],
])("a page of 50 events with 8,000 characters each: %s", async (name, texts, most) => {
  const at = Date.now() - 60_000
  // The number at the end makes each another text.
  const events = texts().map((text, i) => ev({ DateTime: iso(at - i * 1000), ID: `s-${i}`, SourceIp: pub(i + 1), Command: `${text} ${i}` }))
  fs.writeFileSync(path.join(own.dir, "events.log"), events.map((e) => `${JSON.stringify({ msg: "New Event", event: e })}\n`).join(""))
  const load = async () => {
    let items: unknown[] = []
    const ms = await cpu(async () => void ({ items } = await own.get<{ items: unknown[] }>("/api/events?range=1h")))
    return { ms, items }
  }
  const first = await load()
  const { ms, items: shown } = await load()
  console.log(`${name}: ${ms.toFixed(0)} ms for a page, ${first.ms.toFixed(0)} ms the first time`)
  expect(shown).toHaveLength(ROWS)
  expect(ms).toBeLessThan(most)
}, 120_000)

const HEADERS = 133
/** By the number of events. A small page is over before all of the code is compiled, so it needs more of them. */
const ROUNDS: Record<number, number> = { 1: 25, 10: 6, [ROWS]: 3 }
// The limits are in times of the reference. They are between the most that was measured, on a laptop and
// in CI, with and without other work beside it, and twice the least: a page that takes twice as long fails.
it.each<[string, number, (count: number) => string[], number]>([
  ["the same one", 1, (count) => Array<string>(count).fill(HEADER), 1.5],
  ["the same one", 10, (count) => Array<string>(count).fill(HEADER), 12],
  ["the same one", ROWS, (count) => Array<string>(count).fill(HEADER), 55],
  ["the same one with a number", ROWS, (count) => Array.from({ length: count }, (_, i) => HEADER + i), 60],
  ["mixes of 60", ROWS, (count) => mixes(60, count, 60), 60],
  ["mixes of 120", ROWS, (count) => mixes(120, count, 120), 135],
  ["one piece, cut at other places", ROWS, (count) => Array.from({ length: count }, (_, i) => `${repeated(PIECES[i % 2], 100).slice(i % 40)}${i}`.slice(0, 60)), 50],
  ["values with something odd between them", ROWS, (count) => oddTexts(7, count), 46],
])("133 short headers in each event: %s, %i events", async (name, rows, textsOf, most) => {
  const at = Date.now() - 60_000
  const texts = textsOf(rows * HEADERS)
  // The modules are loaded before, or they count too.
  await own.get("/api/events?range=1h")
  const events = Array.from({ length: rows }, (_, i) => http({
    DateTime: iso(at - i * 1000), SourceIp: pub(i + 1), HeadersMap: Object.fromEntries(texts.slice(i * HEADERS, (i + 1) * HEADERS).map((text, k) => [`X-${k}`, [text]])),
  }))
  fs.writeFileSync(path.join(own.dir, "events.log"), events.map((e) => `${JSON.stringify({ msg: "New Event", event: e })}\n`).join(""))
  let items: { HeadersMap?: Record<string, string[]> }[] = []
  const { ms, unit, times } = await inReferences(async () => void ({ items } = await own.get<{ items: typeof items }>("/api/events?range=1h")), ROUNDS[rows])
  console.log(`133 headers, ${name}, ${rows} events: ${ms.toFixed(0)} ms for a page, ${times.toFixed(1)} times the reference of ${unit.toFixed(0)} ms`)
  expect(items).toHaveLength(rows)
  expect(Object.keys(items[0].HeadersMap ?? {})).toHaveLength(HEADERS)
  expect(times).toBeLessThan(most)
}, 120_000)

it.each([60, 125, 250, 500, 1000, 2000])("100,000 characters of mixes in texts of %i", async (length) => {
  const { maskOut } = await import("@/lib/server/always-mask")
  const texts = short(length)
  maskOut(mixes(1, 40, 500))
  const ms = await cpu(async () => void maskOut(texts))
  console.log(`texts of ${length}: ${ms.toFixed(0)} ms`)
  expect(ms).toBeLessThan(10_000)
}, 120_000)

it("one long text takes time in proportion to its length", async () => {
  const { maskOut } = await import("@/lib/server/always-mask")
  const of = (length: number) => [...PIECES.map((p) => repeated(p, length)), ...mixes(5, 6, length)]
  const time = (length: number) => cpu(async () => void maskOut(of(length)))
  await time(2000)
  const [less, more] = [await time(8000), await time(64_000)]
  console.log(`8,000 characters: ${less.toFixed(0)} ms, 64,000: ${more.toFixed(0)} ms`)
  expect(more).toBeLessThan(less * 8 * 2.5)
}, 120_000)

it("so does one with very many values in base64 that only hidden characters keep apart", async () => {
  const { maskOut } = await import("@/lib/server/always-mask")
  for (const piece of ["MTAwLjY0LjAuMQ\u200b", "xMTAwLjY0LjAuMQ\u0001", "caseyopsMTAwLjY0LjAuMQ\u3164", "caseyops\u200bMTAwLjY0LjAuMQ==\u0001"]) {
    const time = (length: number) => cpu(async () => void maskOut(repeated(piece, length)))
    await time(16_000)
    const [less, more] = [await time(16_000), await time(128_000)]
    console.log(`${JSON.stringify(piece)}: 16,000 characters: ${less.toFixed(0)} ms, 128,000: ${more.toFixed(0)} ms`)
    expect(more, piece).toBeLessThan(Math.max(less, 10) * 8 * 2.5)
  }
}, 120_000)
