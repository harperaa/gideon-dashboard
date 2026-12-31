// Memory and latency of the log-file source on a log of 60+ MB (vitest project "perf", run by `pnpm test`).
import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { syntheticLine, writeSyntheticLog } from "./synthetic-log"

const MB = 1024 * 1024
const WINDOW = 32 * MB
const dir = path.resolve(import.meta.dirname, "../../.tmp", `perf-${process.pid}`)
const log = path.join(dir, "gideon.log")

const gc = () => {
  const run = (globalThis as { gc?: () => void }).gc
  if (!run) throw new Error("run with --expose-gc")
  run()
  run()
}
const heap = () => {
  gc()
  return process.memoryUsage().heapUsed / MB
}
async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now()
  return [await fn(), performance.now() - t]
}

let lines = 0
let next = 0
const append = async (n: number) => {
  let text = ""
  for (let i = 0; i < n; i++) text += syntheticLine(next++, Date.now()) + "\n"
  await fs.appendFile(log, text)
  return text.length
}

/** Records every read of the log: [position, bytes]. */
function spyReads() {
  const reads: [number, number][] = []
  let opens = 0
  const open = fs.open.bind(fs)
  const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args)
    if (args[0] !== log) return handle
    opens++
    const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<{ bytesRead: number }>
    handle.read = (async (...a: unknown[]) => {
      const r = await read(...a)
      reads.push([a[3] as number, r.bytesRead])
      return r
    }) as unknown as typeof handle.read
    return handle
  })
  return { reads, opens: () => opens, restore: () => spy.mockRestore() }
}

/** Highest JS memory (heap plus buffers) seen while `fn` runs, sampled between its I/O steps. */
async function peakDuring<T>(fn: () => Promise<T>): Promise<[T, number]> {
  let peak = 0
  const sample = () => {
    const m = process.memoryUsage()
    peak = Math.max(peak, (m.heapUsed + m.external) / MB)
  }
  const timer = setInterval(sample, 2)
  try {
    const r = await fn()
    sample()
    return [r, peak]
  } finally {
    clearInterval(timer)
  }
}

beforeAll(async () => {
  ;({ lines } = await writeSyntheticLog(log, 62 * MB))
  next = lines
  vi.stubEnv("GIDEON_LOG_FILE", log)
  vi.stubEnv("GIDEON_LOG_MAX_BYTES", String(WINDOW))
  vi.stubEnv("GIDEON_DEMO", "false")
  vi.stubEnv("GIDEON_SERVICES_DIR", path.join(dir, "services"))
  vi.stubEnv("DASHBOARD_DATA_DIR", dir)
  vi.resetModules()
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

describe("a 60+ MB log", () => {
  it("keeps the heap bounded and parses appends incrementally", async () => {
    const { loadEvents } = await import("@/lib/server/events")
    const { findEvents } = await import("@/lib/server/query")
    const base = heap()

    const first = spyReads()
    const [[results, firstPeak], firstMs] = await timed(() => peakDuring(() => Promise.all(Array.from({ length: 20 }, () => loadEvents()))))
    first.restore()
    const count = results[0].events.length
    const sameArray = results.every((r) => r.events === results[0].events)
    results.length = 0
    const loaded = heap() - base

    // One small append at a time, each followed by the concurrent requests of an open page.
    const times: number[] = []
    let appended = 0
    let peak = 0
    const later = spyReads()
    for (let round = 0; round < 10; round++) {
      appended += await append(8)
      const [[, p], ms] = await timed(() => peakDuring(() => Promise.all(Array.from({ length: 5 }, () => findEvents({ fields: {} }, "24h", { limit: 50 })))))
      times.push(ms)
      peak = Math.max(peak, p)
    }
    later.restore()
    const readBytes = later.reads.reduce((n, [, b]) => n + b, 0)
    const steady = heap() - base
    times.sort((a, b) => a - b)
    const median = times[5]

    console.log(
      `synthetic log: ${count} events; first load (20 callers) ${firstMs.toFixed(0)} ms, ${first.opens()} read(s), peak ${firstPeak.toFixed(0)} MB; heap after load +${loaded.toFixed(0)} MB, ` +
        `after 10 appends +${steady.toFixed(0)} MB, peak ${peak.toFixed(0)} MB; append + 5 requests: median ${median.toFixed(0)} ms, max ${times[9].toFixed(0)} ms; ` +
        `${appended} bytes appended, ${readBytes} read`,
    )

    expect(sameArray).toBe(true)
    expect(first.opens()).toBe(1)
    expect(first.reads.reduce((n, [, b]) => n + b, 0)).toBeLessThanOrEqual(WINDOW)
    expect(count).toBeGreaterThan(20_000)
    // Only the appended bytes, plus the check of its last 64 KiB that the file is still the same one.
    expect(readBytes).toBeLessThanOrEqual(appended + 10 * 64 * 1024)
    expect(steady).toBeLessThan(loaded + 15)
    expect(loaded).toBeLessThan(200)
    expect(median).toBeLessThan(1000) // about 0.1 s on a laptop; CI runners are slower
  })

  it("stays flat while megabytes are appended", async () => {
    const { loadEvents } = await import("@/lib/server/events")
    await loadEvents()
    const before = heap()
    const count = (await loadEvents()).events.length
    for (let i = 0; i < 12; i++) {
      await append(2000)
      await loadEvents()
    }
    expect(Math.abs((await loadEvents()).events.length - count)).toBeLessThan(count * 0.05)
    expect(heap() - before).toBeLessThan(30)
  })
})
