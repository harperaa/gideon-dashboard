// The incremental reader behind the log-file source (lib/server/events). Documentation IPs only.
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GideonEvent } from "@/lib/types"
import { buildMatcher, processLogs } from "@/lib/purge/core"

let dir: string
let log: string

const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString().replace(/\.\d+Z$/, "Z")
const line = (id: string, over: Partial<GideonEvent> = {}, msg = "New Event") =>
  JSON.stringify({
    event: { DateTime: at(60), Protocol: "SSH", Status: "Stateless", Msg: "New SSH Login Attempt", ID: id, SourceIp: "192.0.2.10", User: "root", Password: "example", Command: "", Description: "SSH", Handler: "", ...over },
    level: "info",
    msg,
  }) + "\n"

async function setup(env: Record<string, string> = {}) {
  const all = { GIDEON_LOG_FILE: log, GIDEON_DEMO: "false", GIDEON_SERVICES_DIR: path.join(dir, "services"), DASHBOARD_DATA_DIR: dir, ...env }
  for (const [k, v] of Object.entries(all)) vi.stubEnv(k, v)
  vi.resetModules()
  const mod = await import("@/lib/server/events")
  mod.invalidateEventsCache()
  const ids = async () => (await mod.loadEvents()).events.map((e) => e.ID)
  /** What a first read of the file gives. */
  const reread = async () => {
    mod.invalidateEventsCache()
    return ids()
  }
  return { ...mod, ids, reread }
}

/** Counts opens of the log and records each read as [position, bytes]. */
function spyReads() {
  const seen = { opens: 0, reads: [] as [number, number][] }
  const open = fs.open.bind(fs)
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args)
    if (args[0] !== log) return handle
    seen.opens++
    const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<{ bytesRead: number }>
    handle.read = (async (...a: unknown[]) => {
      const r = await read(...a)
      seen.reads.push([a[3] as number, r.bytesRead])
      return r
    }) as unknown as typeof handle.read
    return handle
  })
  return seen
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "events-cache-"))
  log = path.join(dir, "gideon.log")
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

describe("appends", () => {
  it("reads only the new bytes and keeps the parsed events", async () => {
    await fs.writeFile(log, Array.from({ length: 2000 }, (_, i) => line(`a${i}`)).join(""))
    const { loadEvents } = await setup()
    const before = (await loadEvents()).events
    const { size } = await fs.stat(log)
    const END = 64 * 1024 // compared, to see that it is the same log
    expect(size).toBeGreaterThan(4 * END)
    const more = line("b0") + line("b1")
    await fs.appendFile(log, more)
    const seen = spyReads()
    const after = (await loadEvents()).events
    expect(after.map((e) => e.ID).slice(0, 3)).toEqual(["b1", "b0", "a1999"])
    expect(after[2]).toBe(before[0])
    expect(before).toHaveLength(2000) // a snapshot callers hold never changes
    expect(seen.reads.every(([pos]) => pos >= size - END)).toBe(true)
    expect(seen.reads.reduce((n, [, b]) => n + b, 0)).toBeLessThanOrEqual(more.length + END)
  })

  it("returns the same array while nothing new is logged", async () => {
    await fs.writeFile(log, line("a"))
    const { loadEvents } = await setup()
    const { events } = await loadEvents()
    const seen = spyReads()
    expect((await loadEvents()).events).toBe(events)
    expect(seen.opens).toBe(0)
    await fs.appendFile(log, line("a", {}, "Event published") + "not json\n")
    expect((await loadEvents()).events).toBe(events)
  })

  it("completes a partial last line, split inside a character", async () => {
    await fs.writeFile(log, line("a"))
    const { ids, loadEvents } = await setup()
    const b = Buffer.from(line("b", { Command: "echo é€😀" }))
    const cut = b.indexOf(Buffer.from("😀")) + 2
    await fs.appendFile(log, b.subarray(0, cut))
    expect(await ids()).toEqual(["a"])
    await fs.appendFile(log, b.subarray(cut, cut + 1))
    expect(await ids()).toEqual(["a"])
    await fs.appendFile(log, b.subarray(cut + 1))
    expect((await loadEvents()).events[0].Command).toBe("echo é€😀")
    expect(await ids()).toEqual(["b", "a"])
  })

  it("shows a complete last line without a newline once", async () => {
    await fs.writeFile(log, line("a") + line("b").trimEnd())
    const { ids } = await setup()
    expect(await ids()).toEqual(["b", "a"])
    await fs.appendFile(log, "\n" + line("c"))
    expect(await ids()).toEqual(["c", "b", "a"])
  })

  it("orders late events by time and keeps the newest line first within a second", async () => {
    const t = at(100)
    await fs.writeFile(log, line("a", { DateTime: t }) + line("z", { DateTime: at(10) }))
    const { ids, reread } = await setup()
    await ids()
    await fs.appendFile(log, line("b", { DateTime: t }) + line("old", { DateTime: at(500) }))
    expect(await ids()).toEqual(["z", "b", "a", "old"])
    expect(await reread()).toEqual(["z", "b", "a", "old"])
  })

  it("marks earlier events of a service as LLM-backed when a later event shows it", async () => {
    await fs.writeFile(log, line("a", { Description: "shell" }))
    const { loadEvents } = await setup()
    expect((await loadEvents()).events[0].Kind).toBe("SSH")
    await fs.appendFile(log, line("b", { Description: "shell", Handler: "LLMHoneypot" }))
    expect((await loadEvents()).events.map((e) => e.Kind)).toEqual(["SSH-LLM", "SSH-LLM"])
  })

  it("matches a first read after any sequence of appends", async () => {
    let seed = 7
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    await fs.writeFile(log, "")
    const { ids, reread, loadEvents } = await setup({ GIDEON_LOG_MAX_BYTES: "9000", GIDEON_LOG_MAX_EVENTS: "25" })
    expect(await ids()).toEqual([])
    let pending = Buffer.alloc(0)
    for (let i = 0; i < 150; i++) {
      const kind = rnd(10)
      const text = kind === 0 ? "noise\n" : kind === 1 ? line(`e${i}`, {}, "Event published") : line(`e${i}`, { DateTime: at(rnd(50)), Command: "é".repeat(rnd(300)) })
      pending = Buffer.concat([pending, Buffer.from(text)])
      const n = rnd(3) ? pending.length : rnd(pending.length + 1)
      await fs.appendFile(log, pending.subarray(0, n))
      pending = pending.subarray(n)
      const incremental = await ids()
      if (i % 5 === 0) {
        expect(incremental).toEqual(await reread())
        expect((await loadEvents()).events.length).toBeLessThanOrEqual(25)
      }
    }
  })
})

describe("rotation, truncation and rewrites", () => {
  it("goes on after a rename and a new file, with both of them", async () => {
    await fs.writeFile(log, line("a") + line("b"))
    const { ids } = await setup()
    expect(await ids()).toEqual(["b", "a"])
    await fs.rename(log, `${log}.1`)
    await fs.writeFile(log, line("c") + line("d") + line("e"))
    expect(await ids()).toEqual(["e", "d", "c", "b", "a"])
    await fs.appendFile(log, line("f"))
    expect(await ids()).toEqual(["f", "e", "d", "c", "b", "a"])
  })

  it("starts over when truncated in place, also when already longer again", async () => {
    await fs.writeFile(log, line("a") + line("b"))
    const { ids } = await setup()
    await ids()
    await fs.truncate(log, 0)
    expect(await ids()).toEqual([])
    await fs.appendFile(log, line("c"))
    expect(await ids()).toEqual(["c"])
    const { ino } = await fs.stat(log)
    await fs.writeFile(log, line("d") + line("e") + line("f"))
    expect((await fs.stat(log)).ino).toBe(ino)
    expect(await ids()).toEqual(["f", "e", "d"])
  })

  it("starts over when rewritten to the same size", async () => {
    await fs.writeFile(log, line("a"))
    const { ids } = await setup()
    await ids()
    await fs.writeFile(log, line("b"))
    await fs.utimes(log, new Date(), new Date(Date.now() + 5000))
    expect(await ids()).toEqual(["b"])
  })

  it("starts over after a purge rewrote the log", async () => {
    await fs.writeFile(log, line("a") + line("mine", { SourceIp: "203.0.113.7" }) + line("b"))
    const { ids } = await setup()
    expect(await ids()).toEqual(["b", "mine", "a"])
    await processLogs(log, buildMatcher({ ips: ["203.0.113.7"], usernames: [], userAgents: [], strings: [] }), "apply")
    expect(await ids()).toEqual(["b", "a"])
    await fs.appendFile(log, line("c") + line("d"))
    expect(await ids()).toEqual(["d", "c", "b", "a"])
  })

  it("picks up a log that appears later, and one that goes away", async () => {
    const { ids, loadEvents } = await setup()
    expect(await loadEvents()).toMatchObject({ events: [], source: "log" })
    await fs.writeFile(log, line("a"))
    expect(await ids()).toEqual(["a"])
    await fs.rm(log)
    expect(await ids()).toEqual([])
  })
})

describe("concurrency", () => {
  it("parses once for 20 concurrent callers, on the first read and after an append", async () => {
    await fs.writeFile(log, line("a"))
    const { loadEvents } = await setup()
    const seen = spyReads()
    const first = await Promise.all(Array.from({ length: 20 }, () => loadEvents()))
    expect(seen.opens).toBe(1)
    expect(new Set(first.map((r) => r.events)).size).toBe(1)
    await fs.appendFile(log, line("b"))
    const second = await Promise.all(Array.from({ length: 20 }, () => loadEvents()))
    expect(seen.opens).toBe(2)
    expect(new Set(second.map((r) => r.events)).size).toBe(1)
    expect(second[0].events).toHaveLength(2)
  })

  it("does not join or keep a read that an invalidation outdated, nor run next to it", async () => {
    await fs.writeFile(log, line("a"))
    const { loadEvents, invalidateEventsCache } = await setup()
    const seen = spyReads()
    const old = loadEvents()
    invalidateEventsCache()
    await fs.writeFile(log, line("b") + line("c"))
    const fresh = loadEvents()
    await old
    expect((await fresh).events.map((e) => e.ID)).toEqual(["c", "b"])
    expect((await loadEvents()).events).toBe((await fresh).events)
    expect(seen.opens).toBe(2)
  })

  it("recovers after a failed read", async () => {
    await fs.writeFile(log, line("a"))
    const { loadEvents, ids } = await setup()
    vi.spyOn(fs, "open").mockRejectedValueOnce(new Error("read failed"))
    await expect(Promise.all([loadEvents(), loadEvents()])).rejects.toThrow("read failed")
    expect(await ids()).toEqual(["a"])
  })

  it("is shared by separately loaded copies of the module", async () => {
    await fs.writeFile(log, line("a"))
    const one = await setup()
    const { events } = await one.loadEvents()
    vi.resetModules()
    const two = await import("@/lib/server/events")
    expect((await two.loadEvents()).events).toBe(events)
  })
})

describe("retention", () => {
  it("evicts the oldest events beyond GIDEON_LOG_MAX_EVENTS", async () => {
    await fs.writeFile(log, Array.from({ length: 12 }, (_, i) => line(`a${i}`)).join(""))
    const { ids } = await setup({ GIDEON_LOG_MAX_EVENTS: "10" })
    expect(await ids()).toEqual(["a11", "a10", "a9", "a8", "a7", "a6", "a5", "a4", "a3", "a2"])
    await fs.appendFile(log, line("b0") + line("b1"))
    expect(await ids()).toEqual(["b1", "b0", "a11", "a10", "a9", "a8", "a7", "a6", "a5", "a4"])
  })

  it("keeps to the tail window as the log grows, without its first partial line", async () => {
    const one = line("x00").length
    await fs.writeFile(log, line("x00") + line("x01") + line("x02"))
    const { ids, reread } = await setup({ GIDEON_LOG_MAX_BYTES: String(Math.floor(one * 2.5)) })
    expect(await ids()).toEqual(["x02", "x01"])
    await fs.appendFile(log, line("x03"))
    expect(await ids()).toEqual(["x03", "x02"])
    expect(await reread()).toEqual(["x03", "x02"])
  })

  it("falls back to the defaults for limits that are not positive numbers", async () => {
    await fs.writeFile(log, line("a") + line("b"))
    const { ids } = await setup({ GIDEON_LOG_MAX_EVENTS: "none", GIDEON_LOG_MAX_BYTES: "0" })
    expect(await ids()).toEqual(["b", "a"])
  })

  it("keeps ranges and stats correct as events are added and evicted", async () => {
    const HOUR = 3600
    await fs.writeFile(log, line("d3", { DateTime: at(72 * HOUR) }) + line("d2", { DateTime: at(48 * HOUR) }) + line("h5", { DateTime: at(5 * HOUR) }) + line("m9", { DateTime: at(540) }))
    await setup({ GIDEON_LOG_MAX_EVENTS: "4" })
    const { findEvents } = await import("@/lib/server/query")
    const { getStats, invalidateStatsCache } = await import("@/lib/server/stats-cache")
    invalidateStatsCache()
    const list = async (range: "1h" | "24h" | "7d" | "all") => (await findEvents({ fields: {} }, range, { limit: 50 })).items.map((e) => e.ID)
    expect(await list("7d")).toEqual(["m9", "h5", "d2", "d3"])
    await fs.appendFile(log, line("m1", { DateTime: at(60) }))
    expect(await list("1h")).toEqual(["m1", "m9"])
    expect(await list("24h")).toEqual(["m1", "m9", "h5"])
    expect(await list("7d")).toEqual(["m1", "m9", "h5", "d2"])
    expect(await list("all")).toEqual(["m1", "m9", "h5", "d2"])
    expect((await getStats("24h")).totals.events).toBe(3)
    expect((await getStats("7d")).totals.events).toBe(4)
  })
})
