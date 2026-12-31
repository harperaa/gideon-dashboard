import type { GideonEvent } from "@/lib/types"
import { ANALYSIS_SORT_TYPES, analysisSortValue, type AnalysisSortKey } from "@/lib/analysis-list"
import { ARTIFACT_SORT_TYPES, artifactSortValue, type ArtifactSortKey } from "@/lib/artifacts"
import { EVENT_SORT_TYPES, eventSortValue, type EventSortKey } from "@/lib/event-sort"
import { eventMatcher, type EventFilter } from "@/lib/filters"
import { geoIpsMatching, normalizeQuery } from "@/lib/search"
import { sortRows, type Sort } from "@/lib/sort"
import { derivedFromEvents, loadEvents } from "./events"
import { loadGeo } from "./geo"
import { LOKI_URL, lokiEvents } from "./loki"
import { filterByRange, type RangeKey } from "./stats"
import { bytesResolver } from "./turns"

export interface EventPage {
  source: "log" | "demo"
  total: number // -1 on pages after the first
  items: GideonEvent[]
  nextCursor: string | null
  /** Log-file source, first page only. */
  histogram?: { start: number; bucket: number; counts: number[] }
  /** Conversation turns per session ID on this page (added by /api/events; see lib/turns). */
  turns?: Record<string, number>
  /** Bytes per item, in order: its session's total, or the event's own outside a session (added by /api/events). */
  bytes?: (number | null)[]
  /** Loki only: a sort covered just this many newest matching events (fewer than `total`). */
  sortWindow?: number
}

/** Source IPs matching the country / ASN filter, or null when neither is set. */
async function geoIps(f: EventFilter): Promise<Set<string> | null> {
  if (!f.country && !f.asn) return null
  const geo = await loadGeo()
  const ips = new Set<string>()
  if (!geo) return ips
  for (const [ip, g] of geo) {
    if (f.country && g.country !== f.country) continue
    if (f.asn && g.asn !== f.asn) continue
    ips.add(ip)
  }
  return ips
}

/** Source IPs whose geo entry matches the search query, or null without a query. */
export async function searchGeoIps(q: string | undefined): Promise<ReadonlySet<string> | null> {
  const needle = normalizeQuery(q).toLowerCase()
  return needle ? geoIpsMatching(needle, await loadGeo()) : null
}

/**
 * With Loki a sort covers only the newest LOKI_SORT_WINDOW matching events: Loki returns
 * lines in time order, so ordering by any other column means reading them all first.
 */
export const LOKI_SORT_WINDOW = 1000

/** Sorted lists, reused while paging through them so each page comes from the same order. */
const SORT_TTL = 15_000
const SORT_CACHE_MAX = 16
type SortedList = { at: number; items: GideonEvent[]; total: number; window?: number }
/** With the other data made from the events, so that no list keeps what a purge or a rotation took away. */
function sortedLists(): Map<string, SortedList> {
  let lists = derivedFromEvents.get("sorted") as Map<string, SortedList> | undefined
  if (!lists) derivedFromEvents.set("sorted", (lists = new Map()))
  return lists
}
/** Per loaded events array, so a reloaded log file never reuses an old order. */
const fileGeneration = new WeakMap<GideonEvent[], number>()
let generations = 0

async function cachedSort(key: string, make: () => Promise<Omit<SortedList, "at">>): Promise<SortedList> {
  const now = Date.now()
  const sortCache = sortedLists() // the same one all along: a list made from what was let go meanwhile is not kept
  const hit = sortCache.get(key)
  if (hit && now - hit.at < SORT_TTL) return hit
  const fresh = { ...(await make()), at: now }
  // Expired lists go now: each one keeps events alive that the log cache has let go.
  for (const [k, v] of sortCache) if (now - v.at >= SORT_TTL) sortCache.delete(k)
  sortCache.delete(key)
  sortCache.set(key, fresh)
  while (sortCache.size > SORT_CACHE_MAX) sortCache.delete(sortCache.keys().next().value!)
  return fresh
}

/** The columns of the table that lists what `f` selects. */
const sortTypes = (f: EventFilter) => (f.artifacts ? ARTIFACT_SORT_TYPES : f.analyses ? ANALYSIS_SORT_TYPES : EVENT_SORT_TYPES)

/** `list` ordered by an allowlisted column of that table. */
async function sortEvents(list: GideonEvent[], sort: Sort, f: EventFilter): Promise<GideonEvent[]> {
  if (f.artifacts) {
    const col = sort.key as ArtifactSortKey
    return sortRows(list, (e) => artifactSortValue(col, e), ARTIFACT_SORT_TYPES[col], sort.dir)
  }
  if (f.analyses) {
    const col = sort.key as AnalysisSortKey
    return sortRows(list, (e) => analysisSortValue(col, e), ANALYSIS_SORT_TYPES[col], sort.dir)
  }
  const key = sort.key as EventSortKey
  const bytesOf = key === "bytes" ? await bytesResolver(list) : undefined
  return sortRows(list, (e) => eventSortValue(key, e, bytesOf), EVENT_SORT_TYPES[key], sort.dir)
}

/**
 * One page of events matching `f`, from the file log or Loki: newest first, or by `sort`
 * (already checked against the column allowlist). A sorted list is ordered as a whole
 * before it is paginated, and its cursor is an offset into that order.
 */
export async function findEvents(
  f: EventFilter,
  range: RangeKey | "all",
  opts: { limit: number; cursor?: string; sort?: Sort | null },
): Promise<EventPage> {
  const [ips, qIps] = await Promise.all([geoIps(f), searchGeoIps(f.q)])
  const sort = opts.sort && Object.hasOwn(sortTypes(f), opts.sort.key) ? opts.sort : null
  const offset = Math.max(0, Math.floor(Number(opts.cursor ?? 0)) || 0)
  const slice = (list: GideonEvent[]) => ({
    items: list.slice(offset, offset + opts.limit),
    nextCursor: offset + opts.limit < list.length ? String(offset + opts.limit) : null,
  })
  if (LOKI_URL) {
    if (!sort) return { source: "log", ...(await lokiEvents({ ...f, ips, qIps, range, limit: opts.limit, cursor: opts.cursor })) }
    const sorted = await cachedSort(`loki\0${JSON.stringify([f, range, sort])}`, async () => {
      const newest = await lokiEvents({ ...f, ips, qIps, range, limit: LOKI_SORT_WINDOW })
      const items = await sortEvents(newest.items, sort, f)
      return { items, total: newest.total, window: newest.total > items.length ? items.length : undefined }
    })
    return { source: "log", total: opts.cursor ? -1 : sorted.total, ...slice(sorted.items), ...(sorted.window ? { sortWindow: sorted.window } : {}) }
  }
  const { events, source } = await loadEvents()
  const scoped = range === "all" ? events : filterByRange(events, range)
  const list = scoped.filter(eventMatcher(f, ips, qIps))
  let gen = fileGeneration.get(events)
  if (gen === undefined) fileGeneration.set(events, (gen = ++generations))
  const ordered = sort ? (await cachedSort(`file${gen}\0${JSON.stringify([f, range, sort])}`, async () => ({ items: await sortEvents(list, sort, f), total: list.length }))).items : list
  return {
    source,
    total: opts.cursor ? -1 : ordered.length,
    ...slice(ordered),
    histogram: opts.cursor ? undefined : histogram(list, f.to),
  }
}

const NICE_BUCKETS = [60_000, 5 * 60_000, 15 * 60_000, 3600_000, 3 * 3600_000, 6 * 3600_000, 12 * 3600_000, 86400_000]

/** Matching events per time bucket (about 60 buckets) for the events-page histogram. */
function histogram(list: GideonEvent[], to?: number): EventPage["histogram"] {
  if (!list.length) return undefined
  const end = Math.min(Date.now(), to ?? Date.now())
  const oldest = Date.parse(list[list.length - 1].DateTime)
  const bucket = NICE_BUCKETS.find((b) => (end - oldest) / b <= 60) ?? 86400_000
  const start = Math.floor(oldest / bucket) * bucket
  const counts = new Array<number>(Math.floor((end - start) / bucket) + 1).fill(0)
  for (const e of list) {
    const i = Math.floor((Date.parse(e.DateTime) - start) / bucket)
    if (i >= 0 && i < counts.length) counts[i]++
  }
  return { start, bucket, counts }
}

/** Up to `max` matching events (newest first) for drill-down summaries. */
export async function collectEvents(f: EventFilter, range: RangeKey | "all", max: number) {
  const out: GideonEvent[] = []
  let cursor: string | undefined
  let total = 0
  while (out.length < max) {
    const page = await findEvents(f, range, { limit: Math.min(LOKI_URL ? 2000 : max, max - out.length), cursor })
    if (!cursor) total = page.total
    out.push(...page.items)
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }
  return { events: out, total: Math.max(total, out.length), truncated: total > out.length }
}
