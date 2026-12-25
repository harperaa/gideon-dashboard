// Memory and latency of the thread index at the log reader's limit of 100,000 events (vitest project "perf").
import fs from "node:fs/promises"
import path from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import type { ThreadIndex } from "@/lib/server/threads"
import { parseThreadFilter } from "@/lib/threads/types"
import { manySessionsLine, syntheticLine, writeSyntheticLog } from "./synthetic-log"

const MB = 1024 * 1024
const EVENTS = 100_000
const dir = path.resolve(import.meta.dirname, "../../.tmp", `perf-threads-${process.pid}`)
const log = path.join(dir, "gideon.log")

const heap = () => {
  const { gc } = globalThis as { gc?: () => void }
  if (!gc) throw new Error("run with --expose-gc")
  gc()
  gc()
  return process.memoryUsage().heapUsed / MB
}
async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now()
  return [await fn(), performance.now() - t]
}

/** Writes a log of these lines for the reader; returns what appends more of them. */
async function start(line: typeof syntheticLine) {
  let next = (await writeSyntheticLog(log, (line(0, Date.now()).length + 1) * EVENTS * 1.05, { line })).lines
  vi.stubEnv("GIDEON_LOG_FILE", log)
  vi.stubEnv("GIDEON_LOG_MAX_BYTES", String(256 * MB)) // so that the number of events is the limit
  vi.stubEnv("GIDEON_DEMO", "false")
  vi.stubEnv("GIDEON_SERVICES_DIR", path.join(dir, "services"))
  vi.stubEnv("DASHBOARD_DATA_DIR", dir)
  vi.resetModules()
  return async (n: number) => {
    let text = ""
    for (let i = 0; i < n; i++) text += line(next++, Date.now()) + "\n"
    await fs.appendFile(log, text)
  }
}
afterEach(async () => {
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

it.each([
  ["", syntheticLine, 120],
  ["with a SessionID each, half from one IP, ", manySessionsLine, 250],
])("indexes 100,000 events %sin bounded memory and keeps up with appends", async (kind, line, maxMb) => {
  const append = await start(line)
  const { loadEvents, derivedFromEvents } = await import("@/lib/server/events")
  const threads = await import("@/lib/server/threads")
  const opts = { sort: { key: "score", dir: "desc" as const }, limit: 25 }
  const f = parseThreadFilter(new URLSearchParams("range=all"))
  const index = () => derivedFromEvents.get("threads") as ThreadIndex

  const count = (await loadEvents()).events.length
  const base = heap()
  const [first, buildMs] = await timed(() => threads.listAttackers(f, opts))
  const built = heap() - base
  const { ip } = first.items[0]
  const [, sessionsMs] = await timed(() => threads.listSessions(f, opts))
  const [, threadMs] = await timed(() => threads.attackerThread({ ...f, ip }))
  const [, stepsMs] = await timed(() => threads.threadSteps({ ...f, ip }, {}, opts))
  const [, relatedMs] = await timed(() => threads.sharedValues(ip))
  const [, repeatMs] = await timed(() => threads.listAttackers(f, opts))

  // Appends, each followed by the requests of open pages. Every one evicts as many old events.
  const times: number[] = []
  for (let i = 0; i < 15; i++) {
    await append(20)
    await loadEvents()
    const [, ms] = await timed(() => Promise.all(Array.from({ length: 5 }, () => threads.listAttackers(f, opts))))
    times.push(ms)
  }
  const { rebuilds, updates } = index()
  // As much again as a few hours of heavy traffic.
  for (let i = 0; i < 10; i++) {
    await append(2000)
    await threads.listSessions(f, opts)
  }
  await threads.attackerThread({ ...f, ip })
  const steady = heap() - base
  times.sort((a, b) => a - b)

  console.log(
    `thread index: ${count} events, ${kind}${first.total} attackers; build + first list ${buildMs.toFixed(0)} ms, +${built.toFixed(0)} MB on ${base.toFixed(0)} MB; after 20,300 appended +${steady.toFixed(0)} MB; ` +
      `sessions ${sessionsMs.toFixed(0)} ms, thread ${threadMs.toFixed(0)} ms, steps ${stepsMs.toFixed(0)} ms, shared values ${relatedMs.toFixed(0)} ms, repeated list ${repeatMs.toFixed(1)} ms; ` +
      `20 events appended + 5 requests: median ${times[7].toFixed(0)} ms, max ${times[14].toFixed(0)} ms`,
  )
  expect(count).toBeGreaterThanOrEqual(EVENTS)
  expect(rebuilds).toBe(1)
  expect(updates).toBe(15)
  expect(built).toBeLessThan(maxMb)
  expect(steady).toBeLessThan(built + 40)
  // Several times what a laptop needs; CI runners are slower.
  expect(buildMs).toBeLessThan(8000)
  expect(times[7]).toBeLessThan(500)
  expect(repeatMs).toBeLessThan(100)
})
