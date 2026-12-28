import type { GideonEvent, Counted, Stats } from "@/lib/types"
import { ANNOTATION_MSGS } from "@/lib/analysis"
import { ARTIFACT_MSG } from "@/lib/artifacts"
import { BAIT_FIELD } from "@/lib/bait/types"
import { FIELD_FILTERS, type EventFilter, type FieldFilterKey } from "@/lib/filters"
import { BAIT_READS, RANGES, TIMELINE_PROTOCOLS, type RangeKey } from "./stats"
import { cutText } from "./always-mask"
import { gideonEnv } from "./paths"
import { annotateKinds, llmServiceDescriptions } from "./kinds"
import { isLlmKind, LLM_PLUGIN, LLM_SUFFIX } from "@/lib/protocols"
import { normalizeQuery } from "@/lib/search"

/**
 * Loki data source. gideon logs every event as a logrus JSON line on stdout;
 * a collector (e.g. Grafana Alloy) ships those to Loki. For busy honeypots this
 * scales far beyond tailing a local file, and keeps Loki's retention window.
 */
export const LOKI_URL = gideonEnv("LOKI_URL")?.replace(/\/$/, "")
const STREAM = gideonEnv("LOKI_SELECTOR") ?? '{container="gideon"}'
export const SEL = `${STREAM} |= "New Event"`
/** Traffic only: without the events gideon added about other events (see lib/analysis). */
const SEL_TRAFFIC = `${SEL} !~ \`"Msg":"(${ANNOTATION_MSGS.join("|")})"\``

export type Vector = { metric: Record<string, string>; value: [number, string] }[]
type Matrix = { metric: Record<string, string>; values: [number, string][] }[]
export type Streams = { stream: Record<string, string>; values: [string, string][] }[]

export async function loki<T>(path: string, params: Record<string, string>): Promise<T> {
  const res = await fetch(`${LOKI_URL}${path}?${new URLSearchParams(params)}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  })
  const text = await res.text()
  // It can quote the query, with the values that were searched for.
  if (!res.ok) throw new Error(`Loki: ${cutText(text.trim(), 300) ?? text.trim()}`)
  return JSON.parse(text).data.result as T
}

export const instant = (query: string) => loki<Vector>("/loki/api/v1/query", { query })
const num = (v: Vector) => Number(v[0]?.value[1] ?? 0)

/** Field extraction: only the needed keys are parsed out of (possibly large) lines. */
const field = (label: string, key: string) => `| json ${label}="event.${key}"`

async function topk(sel: string, key: string, range: string, n = 10, extra = ""): Promise<Counted[]> {
  try {
    const v = await instant(
      `topk(${n}, sum by (f) (count_over_time(${sel} ${field("f", key)} | f!="" ${extra} [${range}])))`,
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

/** Without the requests to web decoys (isWebRequest in lib/protocols; gideon writes the method after the protocol). */
const NOT_WEB = '!~ `"Protocol":"(HTTP"|MCP".*"HTTPMethod":"[^"])`'

/** Protocol, service and handler labels: enough to tell SSH from SSH-LLM (see kinds.ts). */
const KIND_FIELDS = `| json p="event.Protocol", d="event.Description", h="event.Handler"`

/** Maps a (protocol, description, handler) series to its kind, LLM-backed services split out. */
function kindFolder(configured: Set<string>, series: { metric: Record<string, string> }[]) {
  const llm = new Set(configured)
  for (const s of series) if (s.metric.h === LLM_PLUGIN && s.metric.d) llm.add(s.metric.d)
  return (m: Record<string, string>) => {
    const base = (m.p ?? "").toUpperCase()
    return base && llm.has(m.d ?? "") ? base + LLM_SUFFIX : base
  }
}

async function kindCounts(sel: string, range: string, configured: Set<string>): Promise<Counted[]> {
  try {
    const v = await instant(`sum by (p, d, h) (count_over_time(${sel} ${KIND_FIELDS} [${range}]))`)
    const kind = kindFolder(configured, v)
    const m = new Map<string, number>()
    for (const r of v) {
      const k = kind(r.metric)
      if (k) m.set(k, (m.get(k) ?? 0) + Number(r.value[1]))
    }
    return [...m].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count).slice(0, 12)
  } catch (e) {
    console.error("protocol kinds failed:", (e as Error).message)
    return []
  }
}

export async function lokiStats(range: RangeKey, q = "", qIps: ReadonlySet<string> | null = null): Promise<Stats> {
  const configured = await llmServiceDescriptions()
  const SEL = `${SEL_TRAFFIC}${searchLineFilter(q, qIps)}`
  const { ms, bucket } = RANGES[range]
  const now = Date.now()
  const step = bucket / 1000
  // Ceil keeps the queried span within Loki's max_query_length (default 30d+1h).
  const start = Math.ceil((now - ms) / bucket) * bucket
  const last = Math.floor((now - start) / bucket) * bucket + start
  const r = range

  const [events, ips, creds, cmds, sessions, timelineRaw, protocols, topIps, topUsers, topPasswords, topCommands, topUris, topUserAgents, services, baitReads] =
    await Promise.all([
      instant(`sum(count_over_time(${SEL} [${r}]))`).then(num),
      instant(`count(sum by (f) (count_over_time(${SEL} ${field("f", "SourceIp")} [${r}])))`).then(num).catch(() => 0),
      instant(`sum(count_over_time(${SEL} ${field("f", "Password")} | f!="" [${r}]))`).then(num),
      instant(`sum(count_over_time(${SEL} ${NOT_WEB} ${field("f", "Command")} | f!="" [${r}]))`).then(num),
      instant(`count(sum by (f) (count_over_time(${SEL} |~ \`"Status":"(Start|Interaction)"\` ${field("f", "ID")} [${r}])))`).then(num).catch(() => 0),
      loki<Matrix>("/loki/api/v1/query_range", {
        query: `sum by (p, d, h) (count_over_time(${SEL} ${KIND_FIELDS} [${step}s]))`,
        // Each point counts the window that ends at it: point t+bucket ⇒ bucket [t, t+bucket).
        start: String((start + bucket) * 1e6),
        end: String((last + bucket) * 1e6),
        step: `${step}s`,
      }),
      kindCounts(SEL, r, configured),
      topk(SEL, "SourceIp", r),
      topk(SEL, "User", r),
      topk(SEL, "Password", r),
      topk(SEL, "Command", r, 10, NOT_WEB),
      topk(SEL, "RequestURI", r),
      topk(SEL, "UserAgent", r, 8),
      topk(SEL, "Description", r),
      topk(`${SEL} |= \`"${BAIT_FIELD}":\``, `Metadata.${BAIT_FIELD}`, r, BAIT_READS),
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
  const kindOfSeries = kindFolder(configured, timelineRaw)
  for (const series of timelineRaw) {
    const p = kindOfSeries(series.metric)
    for (const [ts, v] of series.values) {
      const t = Math.round(ts * 1000) - bucket
      const row = index.get(t)
      if (row && p in row) row[p] = (row[p] as number) + Number(v)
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
    baitReads,
  }
}

export const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Exact `"Field":"value"` line filter. The value is JSON-encoded the way it appears
 * in the log line, then written as a regex inside a backtick string (backticks dropped).
 */
function exactField(field: string, value: string) {
  const encoded = JSON.stringify(value).slice(1, -1).replace(/`/g, "")
  return ` |~ \`"${field}":"${reEscape(encoded)}"\``
}

function lineFilters(opts: LokiFilter, llm: Set<string>) {
  let f = ""
  if (opts.protocol) {
    // A kind is its base protocol plus, for SSH-LLM etc., one of the LLM-backed services;
    // plain SSH excludes those services so the two never merge.
    const wantLlm = isLlmKind(opts.protocol)
    const base = wantLlm ? opts.protocol.slice(0, -LLM_SUFFIX.length) : opts.protocol
    f += ` |= \`"Protocol":"${base.replace(/[`"\\]/g, "")}"\``
    const alt = [...llm].map((d) => reEscape(JSON.stringify(d).slice(1, -1).replace(/`/g, ""))).join("|")
    if (wantLlm) f += alt ? ` |~ \`"Description":"(${alt})"\`` : ` |= \`"Handler":"${LLM_PLUGIN}"\``
    else if (alt) f += ` !~ \`"Description":"(${alt})"\``
  }
  if (opts.status) f += ` |= \`"Status":"${opts.status.replace(/[`"\\]/g, "")}"\``
  if (opts.artifacts) f += ` |= \`"Msg":"${ARTIFACT_MSG}"\``
  if (opts.analyses) f += ` |~ \`"Msg":"(${opts.analyses.map(reEscape).join("|")})"\``
  for (const [k, v] of Object.entries(opts.fields ?? {})) {
    if (v === undefined) continue
    f += exactField(FIELD_FILTERS[k as FieldFilterKey].field, v)
  }
  if (opts.ips) {
    const alt = [...opts.ips].slice(0, 300).map((ip) => reEscape(ip.replace(/[`"\\]/g, ""))).join("|")
    f += alt ? ` |~ \`"SourceIp":"(${alt})"\`` : ` |= \`"SourceIp":"-none-"\``
  }
  f += searchLineFilter(opts.q, opts.qIps)
  return f
}

/**
 * Global search as one LogQL line filter: the query, literal and case-insensitive, as it
 * appears inside the JSON log line (JSON string escapes plus Go's escaping of < > &),
 * or a source IP whose geo entry matched. Loki sees the raw line, so unlike the file
 * source this also matches JSON key names and fields the dashboard doesn't search, and
 * not the derived kind (e.g. "SSH-LLM"); at most 300 geo-matched IPs are included.
 */
export function searchLineFilter(q: string | undefined, qIps?: ReadonlySet<string> | null): string {
  const query = normalizeQuery(q)
  if (!query) return ""
  const inLine = JSON.stringify(query).slice(1, -1).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
  const ips = [...(qIps ?? [])].slice(0, 300).map((ip) => reEscape(ip))
  const regex = `(?i)(?:${reEscape(inLine)}${ips.length ? `|"SourceIp":"(?:${ips.join("|")})"` : ""})`
  // A double-quoted LogQL string: JSON string syntax is valid there, so nothing is dropped.
  return ` |~ ${JSON.stringify(regex)}`
}

type LokiFilter = Pick<EventFilter, "protocol" | "status" | "q" | "from" | "to" | "artifacts" | "analyses"> & {
  fields?: EventFilter["fields"]
  /** Restrict to these source IPs (country / ASN filters resolved through the geo file). */
  ips?: Set<string> | null
  /** Source IPs whose geo entry matches the search query. */
  qIps?: ReadonlySet<string> | null
}

export async function lokiEvents(
  opts: LokiFilter & {
    range: RangeKey | "all"
    limit: number
    cursor?: string // nanosecond timestamp: return events strictly older than this
  },
) {
  const ms = opts.range === "all" ? 30 * 24 * 3600_000 : RANGES[opts.range].ms
  const now = Date.now()
  const startMs = Math.max(now - ms, opts.from ?? 0)
  const endMs = Math.min(now, opts.to ?? now)
  const rangeStr = opts.from || opts.to ? `${Math.max(1, Math.ceil((endMs - startMs) / 1000))}s` : opts.range === "all" ? "30d" : opts.range
  const configured = await llmServiceDescriptions()
  const query = `${SEL}${lineFilters(opts, configured)}`
  const end = opts.cursor ?? String(endMs * 1e6)

  const [streams, total] = await Promise.all([
    loki<Streams>("/loki/api/v1/query_range", {
      query,
      start: String(startMs * 1e6),
      end,
      limit: String(opts.limit),
      direction: "backward",
    }),
    opts.cursor ? Promise.resolve(-1) : loki<Vector>("/loki/api/v1/query", { query: `sum(count_over_time(${query} [${rangeStr}]))`, time: String(endMs / 1000) }).then(num),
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
  const items = rows.map((r) => r.event)
  annotateKinds(items, configured)
  return {
    total,
    items,
    nextCursor: rows.length >= opts.limit && last ? String(BigInt(last.ns) - BigInt(1)) : null,
  }
}
