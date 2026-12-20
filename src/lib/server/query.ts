import type { GideonEvent } from "@/lib/types"
import { eventMatcher, type EventFilter } from "@/lib/filters"
import { geoIpsMatching, normalizeQuery } from "@/lib/search"
import { loadEvents } from "./events"
import { loadGeo } from "./geo"
import { LOKI_URL, lokiEvents } from "./loki"
import { filterByRange, type RangeKey } from "./stats"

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

/** One page of events matching `f`, newest first, from the file log or Loki. */
export async function findEvents(
  f: EventFilter,
  range: RangeKey | "all",
  opts: { limit: number; cursor?: string },
): Promise<EventPage> {
  const [ips, qIps] = await Promise.all([geoIps(f), searchGeoIps(f.q)])
  if (LOKI_URL) {
    return { source: "log", ...(await lokiEvents({ ...f, ips, qIps, range, limit: opts.limit, cursor: opts.cursor })) }
  }
  const { events, source } = await loadEvents()
  const scoped = range === "all" ? events : filterByRange(events, range)
  const list = scoped.filter(eventMatcher(f, ips, qIps))
  const offset = Number(opts.cursor ?? 0) || 0
  return {
    source,
    total: opts.cursor ? -1 : list.length,
    items: list.slice(offset, offset + opts.limit),
    nextCursor: offset + opts.limit < list.length ? String(offset + opts.limit) : null,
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
