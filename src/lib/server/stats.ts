import type { GideonEvent, Counted, GeoInfo, MapPoint, Stats, StatsExtra, TotalsKey } from "@/lib/types"
import { isAnnotation } from "@/lib/analysis"
import { baitTemplateOf } from "@/lib/bait/types"
import { isLlmKind, isWebRequest, kindOf, PROTOCOL_KINDS, serviceKindOf } from "@/lib/protocols"
import { isCommand, isCredential, isSessionActivity } from "@/lib/event-facts"
import { withText } from "@/lib/event-text"
import { topCredentials } from "./insights-core"

export const RANGES = {
  "1h": { ms: 3600_000, bucket: 5 * 60_000 },
  "24h": { ms: 24 * 3600_000, bucket: 3600_000 },
  "7d": { ms: 7 * 24 * 3600_000, bucket: 6 * 3600_000 },
  "30d": { ms: 30 * 24 * 3600_000, bucket: 24 * 3600_000 },
} as const
export type RangeKey = keyof typeof RANGES

/** Timeline series: every protocol kind, LLM-backed variants (SSH-LLM, …) as their own series. */
export const TIMELINE_PROTOCOLS = PROTOCOL_KINDS

const HOUR = 3600_000
/** Bait templates counted at most: the built-in ones and some of the operator's. */
export const BAIT_READS = 50

export function filterByRange(events: GideonEvent[], range: RangeKey, now = Date.now()) {
  const since = now - RANGES[range].ms
  return events.filter((e) => Date.parse(e.DateTime) >= since)
}

function top(values: Iterable<string>, n = 10): Counted[] {
  const m = new Map<string, number>()
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1)
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([key, count]) => ({ key, count }))
}

const isSessionEvent = isSessionActivity

function totalsOf(events: GideonEvent[]): Record<TotalsKey, number> {
  const ips = new Set<string>()
  const sessions = new Set<string>()
  let credentials = 0
  let commands = 0
  for (const e of events) {
    ips.add(e.SourceIp)
    if (isSessionEvent(e)) sessions.add(e.ID)
    if (isCredential(e)) credentials++
    if (isCommand(e)) commands++
  }
  return { events: events.length, uniqueIps: ips.size, sessions: sessions.size, credentials, commands }
}

/** An event from more than a year ago or from the future has a wrong time: of a computer whose clock was not set, for example. */
export const isPlausible = (t: number, now = Date.now()) => t > now - 365 * 86400_000 && t <= now + 5 * 60_000

/**
 * Time of the oldest of these events (newest first), or null. gideon writes year 1 when there is
 * no time. That and other impossible times count only if there are no others.
 */
export function oldestTime(events: GideonEvent[]): number | null {
  let oldest: number | null = null
  for (let i = events.length - 1; i >= 0; i--) {
    const t = Date.parse(events[i].DateTime)
    if (isPlausible(t)) return t
    if (t > 0) oldest ??= t
  }
  return oldest
}

function extraStats(
  dataFrom: number | null,
  all: GideonEvent[],
  events: GideonEvent[],
  range: RangeKey,
  now: number,
  start: number,
  buckets: number,
  geo: Map<string, GeoInfo> | null,
  topIps: Counted[],
): StatsExtra {
  const { ms, bucket } = RANGES[range]

  // Previous period of the same length, for KPI deltas. A part of it says nothing about the change.
  const prevFrom = now - 2 * ms
  const prevTo = now - ms
  const prevTotals = dataFrom !== null && dataFrom <= prevFrom
    ? totalsOf(
        all.filter((e) => {
          const t = Date.parse(e.DateTime)
          return t >= prevFrom && t < prevTo
        }),
      )
    : null

  // Per-bucket KPI series.
  const spark: StatsExtra["spark"] = { events: [], uniqueIps: [], sessions: [], credentials: [], commands: [] }
  const ipSets: Set<string>[] = []
  const sessionSets: Set<string>[] = []
  for (let i = 0; i < buckets; i++) {
    for (const k of Object.keys(spark) as TotalsKey[]) spark[k].push(0)
    ipSets.push(new Set())
    sessionSets.push(new Set())
  }
  const countries = new Map<string, { count: number; label: string }>()
  const asns = new Map<string, { count: number; label: string }>()
  const perIp = new Map<string, number>()
  const perService = new Map<string, { kind: string; count: number; ips: Set<string>; lastSeen: string; spark: number[] }>()
  for (const e of events) {
    const i = Math.floor((Date.parse(e.DateTime) - start) / bucket)
    if (e.Description) {
      let s = perService.get(e.Description)
      if (!s) perService.set(e.Description, (s = { kind: serviceKindOf(e), count: 0, ips: new Set(), lastSeen: e.DateTime, spark: new Array(buckets).fill(0) }))
      s.count++
      s.ips.add(e.SourceIp)
      if (e.DateTime > s.lastSeen) s.lastSeen = e.DateTime
      if (i >= 0 && i < buckets) s.spark[i]++
    }
    if (i >= 0 && i < buckets) {
      spark.events[i]++
      ipSets[i].add(e.SourceIp)
      if (isSessionEvent(e)) sessionSets[i].add(e.ID)
      if (isCredential(e)) spark.credentials[i]++
      if (isCommand(e)) spark.commands[i]++
    }
    perIp.set(e.SourceIp, (perIp.get(e.SourceIp) ?? 0) + 1)
    const g = geo?.get(e.SourceIp)
    if (g) {
      if (g.country) {
        const c = countries.get(g.country) ?? { count: 0, label: g.countryName }
        c.count++
        countries.set(g.country, c)
      }
      if (g.asn) {
        const a = asns.get(g.asn) ?? { count: 0, label: g.org }
        a.count++
        asns.set(g.asn, a)
      }
    }
  }
  for (let i = 0; i < buckets; i++) {
    spark.uniqueIps[i] = ipSets[i].size
    spark.sessions[i] = sessionSets[i].size
  }
  const ranked = (m: Map<string, { count: number; label: string }>, n: number): Counted[] =>
    [...m.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, n)
      .map(([key, v]) => ({ key, count: v.count, label: v.label }))

  const mapPoints: MapPoint[] = []
  if (geo) {
    for (const [ip, count] of [...perIp.entries()].sort((a, b) => b[1] - a[1]).slice(0, 400)) {
      const g = geo.get(ip)
      if (g?.lat === undefined || g.lon === undefined) continue
      mapPoints.push({ ip, lat: g.lat, lon: g.lon, count, country: g.country, countryName: g.countryName, city: g.city })
    }
  }

  // Hour-by-hour activity of the last 7 days (independent of the selected range).
  const hourlyStart = Math.floor((now - 7 * 24 * HOUR) / HOUR) * HOUR
  const hourly = new Array<number>(Math.floor((now - hourlyStart) / HOUR) + 1).fill(0)
  for (const e of all) {
    const t = Date.parse(e.DateTime)
    if (t < hourlyStart) break // newest first
    const i = Math.floor((t - hourlyStart) / HOUR)
    if (i < hourly.length) hourly[i]++
  }

  const geoOut: Record<string, GeoInfo> = {}
  if (geo) for (const { key } of topIps) {
    const g = geo.get(key)
    if (g) geoOut[key] = g
  }

  return {
    dataFrom,
    rangeLoaded: dataFrom !== null && dataFrom <= prevTo,
    prevTotals,
    spark,
    statuses: top(events.map((e) => e.Status), 6),
    countries: ranked(countries, 10),
    countryCounts: ranked(countries, 300),
    asns: ranked(asns, 10),
    mapPoints,
    credentials: topCredentials(events, 10),
    hourly,
    hourlyStart,
    geo: geoOut,
    llmTotals: totalsOf(events.filter((e) => isLlmKind(kindOf(e)))),
    serviceActivity: [...perService.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 50)
      .map(([key, s]) => ({ key, kind: s.kind, count: s.count, ips: s.ips.size, lastSeen: s.lastSeen, spark: s.spark })),
  }
}

/**
 * Traffic numbers: events gideon added about other events (analyses, IP enrichment) don't count.
 * `dataFrom`: see StatsExtra; to be given when `logged` isn't all that is loaded.
 */
export function computeStats(
  logged: GideonEvent[],
  range: RangeKey,
  meta: { source: "log" | "demo"; logFile: string },
  geo: Map<string, GeoInfo> | null = null,
  dataFrom = oldestTime(logged),
): Stats {
  const now = Date.now()
  const all = logged.filter((e) => !isAnnotation(e)).map(withText)
  const events = filterByRange(all, range, now)
  const { ms, bucket } = RANGES[range]

  const start = Math.floor((now - ms) / bucket) * bucket
  const timeline: Stats["timeline"] = []
  for (let t = start; t <= now; t += bucket) {
    const row: Record<string, number | string> = { t }
    for (const p of TIMELINE_PROTOCOLS) row[p] = 0
    timeline.push(row)
  }
  for (const e of events) {
    const idx = Math.floor((Date.parse(e.DateTime) - start) / bucket)
    const row = timeline[idx]
    if (!row) continue
    const p = kindOf(e)
    if (p in row) row[p] = (row[p] as number) + 1
  }

  const topIps = top(events.map((e) => e.SourceIp))
  return {
    ...meta,
    range,
    totals: totalsOf(events),
    timeline,
    protocols: top(events.map(kindOf), 12),
    topIps,
    topUsers: top(events.map((e) => e.User)),
    topPasswords: top(events.map((e) => e.Password)),
    topCommands: top(events.filter((e) => !isWebRequest(e)).map((e) => e.Command.trim())),
    topUris: top(events.filter(isWebRequest).map((e) => e.RequestURI)),
    topUserAgents: top(events.map((e) => e.UserAgent), 8),
    services: top(events.map((e) => e.Description), 10),
    baitReads: top(events.map(baitTemplateOf), BAIT_READS),
    extra: extraStats(dataFrom, all, events, range, now, start, timeline.length, geo, topIps),
  }
}
