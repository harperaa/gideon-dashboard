import type { Stats } from "@/lib/types"
import { loadEvents } from "./events"
import { loadGeo } from "./geo"
import { LOKI_URL, lokiStats } from "./loki"
import { computeStats, RANGES, type RangeKey } from "./stats"

/**
 * Stale-while-revalidate cache for overview stats. A Loki round for one range is
 * ~14 concurrent queries (1–4s), so requests are answered from memory and refreshed
 * in the background; a warmer keeps recently viewed ranges (and 24h, the default) fresh.
 */
const TTL: Record<RangeKey, number> = { "1h": 15_000, "24h": 15_000, "7d": 60_000, "30d": 300_000 }
/** Older than this, a request waits for fresh data instead of showing stale numbers. */
const MAX_STALE = 10 * 60_000
/** Ranges nobody has asked for in this long stop being refreshed. */
const IDLE = 10 * 60_000

type Entry = { at: number; data?: Stats; inflight?: Promise<Stats>; lastAsked: number }
const g = globalThis as unknown as {
  __statsCache?: Map<RangeKey, Entry>
  __statsWarmer?: NodeJS.Timeout
  __statsCompute?: (range: RangeKey) => Promise<Stats>
}
const cache = (g.__statsCache ??= new Map())

async function computeNow(range: RangeKey): Promise<Stats> {
  if (LOKI_URL) return lokiStats(range)
  const [{ events, source, file }, geo] = await Promise.all([loadEvents(), loadGeo()])
  return computeStats(events, range, { source, logFile: file }, geo)
}

// The cache and warmer live on globalThis (they survive dev hot reloads); always call the
// latest compute, and in dev drop numbers computed by the previous version of this code.
g.__statsCompute = computeNow
if (process.env.NODE_ENV === "development") for (const e of cache.values()) e.at = 0
const compute = (range: RangeKey) => (g.__statsCompute ?? computeNow)(range)

function entry(range: RangeKey) {
  let e = cache.get(range)
  if (!e) cache.set(range, (e = { at: 0, lastAsked: 0 }))
  return e
}

function refresh(range: RangeKey): Promise<Stats> {
  const e = entry(range)
  e.inflight ??= compute(range)
    .then((data) => {
      e.data = data
      e.at = Date.now()
      return data
    })
    .finally(() => {
      e.inflight = undefined
    })
  return e.inflight
}

/**
 * Forgets cached stats (used after a purge) so the next request recomputes them.
 * Entries keep their lastAsked so the warmer goes on refreshing viewed ranges.
 */
export function invalidateStatsCache() {
  for (const e of cache.values()) {
    e.data = undefined
    e.at = 0
  }
}

export async function getStats(range: RangeKey): Promise<Stats> {
  const e = entry(range)
  e.lastAsked = Date.now()
  const age = Date.now() - e.at
  if (e.data && age < MAX_STALE) {
    if (age >= TTL[range]) refresh(range).catch((err) => console.error(`stats ${range}:`, err.message))
    return e.data
  }
  return refresh(range)
}

export function startStatsWarmer() {
  if (g.__statsWarmer) return
  entry("24h").lastAsked = Number.MAX_SAFE_INTEGER // the default view is always warm
  const tick = () => {
    const now = Date.now()
    for (const range of Object.keys(RANGES) as RangeKey[]) {
      const e = cache.get(range)
      if (!e || e.inflight || now - e.lastAsked > IDLE || now - e.at < TTL[range]) continue
      refresh(range).catch((err) => console.error(`stats warm ${range}:`, err.message))
    }
  }
  g.__statsWarmer = setInterval(tick, 5_000)
  g.__statsWarmer.unref?.()
  // Fill every range once at boot (one at a time, to go easy on Loki) so the first visit is instant.
  ;(async () => {
    for (const range of Object.keys(RANGES) as RangeKey[]) await refresh(range).catch(() => {})
  })()
}
