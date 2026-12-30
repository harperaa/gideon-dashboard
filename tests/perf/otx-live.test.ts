// After a change of the masking list all of a full cache is compared with it, and a purge does the
// same before it is done. Meanwhile the live feed has to deliver its events, and the dashboard has
// to answer (vitest project "perf", run by `pnpm test`).
import fs from "node:fs"
import { afterEach, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import type { Entry } from "@/lib/server/otx/counts"
import { LiveUpstream } from "@/lib/server/live/upstream"
import { pause, pub, until, withOtx, type WithOtx } from "../otx-util"
import { ev, iso } from "../thread-events"
import { cpu, timed } from "./timed"

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

const ENTRIES = 10_000
const ROWS = 50
/** In ms of processor time. A slice has 20; reading the lists, and writing the file at the end, can't be split. */
const MOST = 100
const LISTED = [pub(101), pub(102)]
const others = Array.from({ length: ENTRIES - ROWS - LISTED.length }, (_, i) => `2001:db8:5::${(i + 1).toString(16)}`)

let on: WithOtx
let feed: LiveUpstream | undefined
afterEach(async () => {
  feed?.stop()
  Reflect.deleteProperty(globalThis, "__liveUpstream")
  await on.close()
})

/** A full cache that was compared with the list as it is, and two addresses at its end that will be on it. */
async function full() {
  const at = Date.now() - 60_000
  on = await withOtx({ events: Array.from({ length: ROWS }, (_, i) => ev({ DateTime: iso(at - i * 1000), ID: `s-${i}`, SourceIp: pub(i + 1), Command: "uname -a" })) })
  const entry: Entry = { at: Date.now(), count: 3, names: Array.from({ length: 5 }, (_, i) => `SSH brute force, part ${i}`), falsePositive: false, whitelisted: false, flagsKnown: true }
  fs.writeFileSync(on.file("otx-counts.json"), JSON.stringify({ version: 1, ips: Object.fromEntries([...Array.from({ length: ROWS }, (_, i) => pub(i + 1)), ...others, ...LISTED].map((ip) => [ip, entry])) }))
  Reflect.deleteProperty(globalThis, "__otxCounts")
}
const page = () => on.own.get<{ otx?: object }>("/api/events?range=all&withStats=1")
const inFile = (ip: string) => fs.readFileSync(on.file("otx-counts.json"), "utf8").includes(`"${ip}"`)

/** Whether the file was written anew since now. */
function isReplaced() {
  const { ino } = fs.statSync(on.file("otx-counts.json"))
  return () => fs.statSync(on.file("otx-counts.json")).ino !== ino
}

type Watched = { event: number; answer: number; n: number }
const report = ({ event, answer, n }: Watched) => `${n} events, the slowest after ${event.toFixed(0)} ms, and answers at most ${answer.toFixed(0)} ms late`
/** By the clock, so with room for what else the machine does. All of it takes seconds. */
function expectQuick({ event, answer, n }: Watched) {
  expect(n).toBeGreaterThan(5)
  expect(Math.max(event, answer)).toBeLessThan(1000)
}

/** A browser that listens to the live feed. `late` has how long each event was on its way. */
async function listen() {
  let gideon!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (gideon = c) })
  feed = new LiveUpstream({ fetch: (async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } })) as typeof fetch, log: () => {}, idleCloseMs: 10 })
  ;(globalThis as unknown as { __liveUpstream?: LiveUpstream }).__liveUpstream = feed
  vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113")
  vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
  const browser = new AbortController()
  const reader = (await on.own.call("/api/live", { signal: browser.signal })).body!.getReader()
  let text = ""
  const late: number[] = []
  const sent = new Map<string, number>()
  void (async () => {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      text += new TextDecoder().decode(r.value)
      for (const [id, at] of sent) if (text.includes(id) && sent.delete(id)) late.push(performance.now() - at)
    }
  })().catch(() => {})
  await until(() => text.includes("connected"), "the feed")
  let n = 0
  return {
    late, waiting: () => sent.size, close: () => browser.abort(),
    send() {
      const id = `live-event-${n++}-end`
      sent.set(id, performance.now())
      gideon.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ msg: "New Event", event: ev({ DateTime: iso(Date.now()), ID: id, SourceIp: pub(1), Command: id }) })}\n\n`))
    },
  }
}

/** Until `isDone`: an event and a request without a login every 25 ms. Gives how long each of them took. */
async function meanwhile(isDone: () => boolean) {
  const { proxy } = await import("@/proxy")
  const live = await listen()
  const answers: number[] = []
  live.send()
  await until(() => !live.waiting(), "the first event")
  return async () => {
    while (!isDone()) {
      live.send()
      const due = performance.now() + 25
      await pause(25)
      expect(proxy(new NextRequest("http://localhost/")).status).toBeGreaterThanOrEqual(200)
      answers.push(performance.now() - due)
    }
    await until(() => !live.waiting(), "the last event")
    live.close()
    return { event: Math.max(...live.late), answer: Math.max(...answers), n: answers.length }
  }
}

it("a changed list: the first page is quick, and nothing waits while the rest is compared", async () => {
  await full()
  await page()
  await page()
  // What a change of the list costs a page without OTX: it is read, and the page is masked anew.
  fs.renameSync(on.file("otx.key"), on.file("otx.key.off"))
  await page()
  on.saveLists({ ips: [pub(150)] })
  const plain = await cpu(page)
  fs.renameSync(on.file("otx.key.off"), on.file("otx.key"))
  await page()
  on.saveLists({ ips: [pub(151), LISTED[0]] })
  const more = (await cpu(page)) - plain
  while (inFile(LISTED[0])) await pause(100)
  const watch = await meanwhile(isReplaced())
  on.saveLists({ ips: LISTED })
  const { result, blocked, ms } = await timed(async () => (await Promise.all([watch(), page()]))[0])
  console.log(`10,000 entries after a change: compared within ${ms.toFixed(0)} ms, at most ${blocked.toFixed(0)} ms in one go; ${report(result)}; the first page ${more.toFixed(0)} ms more than without OTX`)
  expect(inFile(LISTED[1])).toBe(false)
  expect(inFile(others[0])).toBe(true)
  expect(more).toBeLessThan(200)
  expect(blocked).toBeLessThan(MOST)
  expectQuick(result)
}, 60_000)

it("a purge that compares all of them", async () => {
  await full()
  await page()
  const { ownOf } = await import("@/lib/server/purge-stores")
  let done = false
  const watch = await meanwhile(() => done)
  const { result, blocked, ms } = await timed(async () => {
    const watched = watch()
    await on.counts.purgeCounts(ownOf({ ips: LISTED, usernames: [], userAgents: [], strings: [] }))
    done = true
    return watched
  })
  console.log(`a purge with 10,000 entries: ${ms.toFixed(0)} ms, at most ${blocked.toFixed(0)} ms in one go; ${report(result)}`)
  for (const ip of LISTED) expect(inFile(ip)).toBe(false)
  expect(inFile(others[0])).toBe(true)
  expect(blocked).toBeLessThan(MOST)
  expectQuick(result)
}, 60_000)
