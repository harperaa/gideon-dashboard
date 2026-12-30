import type { Stats } from "@/lib/types"
import { normalizeQuery, searchMatcher } from "@/lib/search"
import { loadEvents, whenLogReplaced } from "./events"
import { loadGeo } from "./geo"
import { LOKI_URL, lokiStats } from "./loki"
import { searchGeoIps } from "./query"
import { computeStats, oldestTime, RANGES, type RangeKey } from "./stats"

/**
 * Stale-while-revalidate cache for overview stats. A Loki round for one range is
 * ~14 concurrent queries (1–4s), so requests are answered from memory and refreshed
 * in the background; a warmer keeps recently viewed ranges (and 24h, the default) fresh.
 * Stats for a search query live in a separate, bounded cache and are never warmed.
 */
const TTL: Record<RangeKey, number> = { "1h": 15_000, "24h": 15_000, "7d": 60_000, "30d": 300_000 }
/** Older than this, a request waits for fresh data instead of showing stale numbers. */
const MAX_STALE = 10 * 60_000
/** Ranges nobody has asked for in this long stop being refreshed. */
const IDLE = 10 * 60_000
/** Most (range, query) results kept; the least recently used goes first. */
export const SEARCH_CACHE_MAX = 20

type Entry = { at: number; data?: Stats; inflight?: Promise<Stats>; lastAsked: number }
const g = globalThis as unknown as {
  __statsCache?: Map<RangeKey, Entry>
  __statsSearchCache?: Map<string, Entry>
  __statsWarmer?: NodeJS.Timeout
  __statsCompute?: (range: RangeKey, q: string) => Promise<Stats>
}
const cache = (g.__statsCache ??= new Map())
const searchCache = (g.__statsSearchCache ??= new Map())

async function computeNow(range: RangeKey, q: string): Promise<Stats> {
  const [qIps, geo] = await Promise.all([searchGeoIps(q), loadGeo()])
  // Whether a geo file with at least one entry is loaded (the map shows its attribution then).
  const geoLoaded = !!geo && geo.size > 0
  if (LOKI_URL) return { ...(await lokiStats(range, q, qIps)), geoLoaded }
  const { events, source, file } = await loadEvents()
  return { ...computeStats(q ? events.filter(searchMatcher(q, qIps)) : events, range, { source, logFile: file }, geo, oldestTime(events)), geoLoaded }
}

// The cache and warmer live on globalThis (they survive dev hot reloads); always call the
// latest compute, and in dev drop numbers computed by the previous version of this code.
g.__statsCompute = computeNow
if (process.env.NODE_ENV === "development") {
  for (const e of cache.values()) e.at = 0
  searchCache.clear()
}
const compute = (range: RangeKey, q: string) => (g.__statsCompute ?? computeNow)(range, q)

function entry(range: RangeKey, q: string) {
  if (!q) {
    let e = cache.get(range)
    if (!e) cache.set(range, (e = { at: 0, lastAsked: 0 }))
    return e
  }
  const key = `${range}\u0000${q}`
  let e = searchCache.get(key)
  if (e) searchCache.delete(key) // re-insert: Map order is recency order
  else e = { at: 0, lastAsked: 0 }
  searchCache.set(key, e)
  while (searchCache.size > SEARCH_CACHE_MAX) searchCache.delete(searchCache.keys().next().value!)
  return e
}

function refresh(range: RangeKey, q: string, e = entry(range, q)): Promise<Stats> {
  e.inflight ??= compute(range, q)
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
  searchCache.clear()
}

// The host purges the log some time after a purge was confirmed, and up to then the old
// numbers are computed again.
whenLogReplaced("stats", invalidateStatsCache)

/** Stats for a range, filtered by the global search query when one is given. */
export async function getStats(range: RangeKey, rawQ = ""): Promise<Stats> {
  const q = normalizeQuery(rawQ)
  const e = entry(range, q)
  e.lastAsked = Date.now()
  const age = Date.now() - e.at
  if (e.data && age < MAX_STALE) {
    if (age >= TTL[range]) refresh(range, q, e).catch((err) => console.error(`stats ${range}:`, err.message))
    return e.data
  }
  return refresh(range, q, e)
}

export function startStatsWarmer() {
  if (g.__statsWarmer) return
  entry("24h", "").lastAsked = Number.MAX_SAFE_INTEGER // the default view is always warm
  const tick = () => {
    const now = Date.now()
    for (const range of Object.keys(RANGES) as RangeKey[]) {
      const e = cache.get(range)
      if (!e || e.inflight || now - e.lastAsked > IDLE || now - e.at < TTL[range]) continue
      refresh(range, "", e).catch((err) => console.error(`stats warm ${range}:`, err.message))
    }
  }
  g.__statsWarmer = setInterval(tick, 5_000)
  g.__statsWarmer.unref?.()
  // Fill every range once at boot (one at a time, to go easy on Loki) so the first visit is instant.
  ;(async () => {
    for (const range of Object.keys(RANGES) as RangeKey[]) await refresh(range, "").catch(() => {})
  })()
}
