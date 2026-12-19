import type { GideonEvent, Counted, Stats } from "@/lib/types"
import { RANGES, TIMELINE_PROTOCOLS, type RangeKey } from "./stats"
import { gideonEnv } from "./paths"

/**
 * Loki data source. gideon logs every event as a logrus JSON line on stdout;
 * a collector (e.g. Grafana Alloy) ships those to Loki. For busy honeypots this
 * scales far beyond tailing a local file, and keeps Loki's retention window.
 */
export const LOKI_URL = gideonEnv("LOKI_URL")?.replace(/\/$/, "")
const STREAM = gideonEnv("LOKI_SELECTOR") ?? '{container="gideon"}'
export const SEL = `${STREAM} |= "New Event"`

export type Vector = { metric: Record<string, string>; value: [number, string] }[]
type Matrix = { metric: Record<string, string>; values: [number, string][] }[]
export type Streams = { stream: Record<string, string>; values: [string, string][] }[]

export async function loki<T>(path: string, params: Record<string, string>): Promise<T> {
  const res = await fetch(`${LOKI_URL}${path}?${new URLSearchParams(params)}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`Loki: ${text.trim().slice(0, 300)}`)
  return JSON.parse(text).data.result as T
}

export const instant = (query: string) => loki<Vector>("/loki/api/v1/query", { query })
const num = (v: Vector) => Number(v[0]?.value[1] ?? 0)

/** Field extraction: only the needed keys are parsed out of (possibly large) lines. */
const field = (label: string, key: string) => `| json ${label}="event.${key}"`

async function topk(key: string, range: string, n = 10, extra = ""): Promise<Counted[]> {
  try {
    const v = await instant(
      `topk(${n}, sum by (f) (count_over_time(${SEL} ${field("f", key)} | f!="" ${extra} [${range}])))`,
    )
    return v
      .map((r) => ({ key: r.metric.f, count: Number(r.value[1]) }))
      .sort((a, b) => b.count - a.count)
  } catch (e) {
    // e.g. "maximum of series reached": degrade one panel, not the whole page.
    console.error(`topk(${key}) failed:`, (e as Error).message)
    return []
  }
}

export async function lokiStats(range: RangeKey): Promise<Stats> {
  const { ms, bucket } = RANGES[range]
  const now = Date.now()
  const step = bucket / 1000
  // Ceil keeps the queried span within Loki's max_query_length (default 30d+1h).
  const start = Math.ceil((now - ms) / bucket) * bucket
  const last = Math.floor((now - start) / bucket) * bucket + start
  const r = range

  const [events, ips, creds, cmds, sessions, timelineRaw, protocols, topIps, topUsers, topPasswords, topCommands, topUris, topUserAgents, services] =
    await Promise.all([
      instant(`sum(count_over_time(${SEL} [${r}]))`).then(num),
      instant(`count(sum by (f) (count_over_time(${SEL} ${field("f", "SourceIp")} [${r}])))`).then(num).catch(() => 0),
      instant(`sum(count_over_time(${SEL} ${field("f", "Password")} | f!="" [${r}]))`).then(num),
      instant(`sum(count_over_time(${SEL} !~ \`"Protocol":"HTTP"\` ${field("f", "Command")} | f!="" [${r}]))`).then(num),
      instant(`count(sum by (f) (count_over_time(${SEL} |~ \`"Status":"(Start|Interaction)"\` ${field("f", "ID")} [${r}])))`).then(num).catch(() => 0),
      loki<Matrix>("/loki/api/v1/query_range", {
        query: `sum by (p) (count_over_time(${SEL} ${field("p", "Protocol")} [${step}s]))`,
        // Each point counts the window that ends at it: point t+bucket ⇒ bucket [t, t+bucket).
        start: String((start + bucket) * 1e6),
        end: String((last + bucket) * 1e6),
        step: `${step}s`,
      }),
      topk("Protocol", r, 10),
      topk("SourceIp", r),
      topk("User", r),
      topk("Password", r),
      topk("Command", r, 10, '!~ `"Protocol":"HTTP"`'),
      topk("RequestURI", r),
      topk("UserAgent", r, 8),
      topk("Description", r),
    ])

  // Loki stamps each window by its end; shift to window start to match the file source.
  const timeline: Stats["timeline"] = []
  const index = new Map<number, Record<string, number | string>>()
  for (let t = start; t <= last; t += bucket) {
    const row: Record<string, number | string> = { t }
    for (const p of TIMELINE_PROTOCOLS) row[p] = 0
    timeline.push(row)
    index.set(t, row)
  }
  for (const series of timelineRaw) {
    const p = (series.metric.p ?? "").toUpperCase()
    for (const [ts, v] of series.values) {
      const t = Math.round(ts * 1000) - bucket
      const row = index.get(t)
      if (row && p in row) row[p] = Number(v)
    }
  }

  return {
    source: "log",
    logFile: `Loki ${STREAM}`,
    range,
    totals: { events, uniqueIps: ips, sessions, credentials: creds, commands: cmds },
    timeline,
    protocols,
    topIps,
    topUsers,
    topPasswords,
    topCommands,
    topUris,
    topUserAgents,
    services,
  }
}

function lineFilters(opts: { protocol?: string; status?: string; q?: string }) {
  let f = ""
  if (opts.protocol) f += ` |= \`"Protocol":"${opts.protocol.replace(/[`"\\]/g, "")}"\``
  if (opts.status) f += ` |= \`"Status":"${opts.status.replace(/[`"\\]/g, "")}"\``
  if (opts.q) {
    const escaped = opts.q.replace(/`/g, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    f += ` |~ \`(?i)${escaped}\``
  }
  return f
}

export async function lokiEvents(opts: {
  range: RangeKey | "all"
  protocol?: string
  status?: string
  q?: string
  limit: number
  cursor?: string // nanosecond timestamp: return events strictly older than this
}) {
  const ms = opts.range === "all" ? 30 * 24 * 3600_000 : RANGES[opts.range].ms
  const rangeStr = opts.range === "all" ? "30d" : opts.range
  const now = Date.now()
  const query = `${SEL}${lineFilters(opts)}`
  const end = opts.cursor ?? String(now * 1e6)

  const [streams, total] = await Promise.all([
    loki<Streams>("/loki/api/v1/query_range", {
      query,
      start: String((now - ms) * 1e6),
      end,
      limit: String(opts.limit),
      direction: "backward",
    }),
    opts.cursor ? Promise.resolve(-1) : instant(`sum(count_over_time(${query} [${rangeStr}]))`).then(num),
  ])

  const rows: { ns: string; event: GideonEvent }[] = []
  for (const s of streams) {
    for (const [ns, line] of s.values) {
      try {
        const entry = JSON.parse(line)
        if (entry.event) rows.push({ ns, event: entry.event })
      } catch {
        // skip non-JSON lines
      }
    }
  }
  rows.sort((a, b) => (BigInt(b.ns) > BigInt(a.ns) ? 1 : BigInt(b.ns) < BigInt(a.ns) ? -1 : 0))
  const last = rows.at(-1)
  return {
    total,
    items: rows.map((r) => r.event),
    nextCursor: rows.length >= opts.limit && last ? String(BigInt(last.ns) - BigInt(1)) : null,
  }
}
