// Event filters shared by the events page (URL search params) and /api/events.
// Field filters are exact matches on one event field; `q` is a substring search.
import type { GideonEvent } from "@/lib/types"
import { analysisOf } from "@/lib/analysis"
import { artifactOf } from "@/lib/artifacts"
import { BAIT_FIELD, baitTemplateOf } from "@/lib/bait/types"
import { linkForm } from "@/lib/mask-ref"
import { kindOf } from "@/lib/protocols"
import { normalizeQuery, searchMatcher } from "@/lib/search"

/** URL param -> event field it matches exactly, with its (Chinese key) label. */
export const FIELD_FILTERS = {
  ip: { field: "SourceIp", label: "来源 IP" },
  user: { field: "User", label: "用户名" },
  password: { field: "Password", label: "密码" },
  command: { field: "Command", label: "命令" },
  uri: { field: "RequestURI", label: "请求路径" },
  method: { field: "HTTPMethod", label: "HTTP 方法" },
  ua: { field: "UserAgent", label: "User-Agent" },
  service: { field: "Description", label: "服务" },
  session: { field: "ID", label: "会话" },
  // In the event's Metadata.
  bait: { field: BAIT_FIELD, label: "诱饵模板" },
} as const satisfies Record<string, { field: keyof GideonEvent | typeof BAIT_FIELD; label: string }>
export type FieldFilterKey = keyof typeof FIELD_FILTERS
export const FIELD_FILTER_KEYS = Object.keys(FIELD_FILTERS) as FieldFilterKey[]

/** Filters resolved through the optional geo file rather than an event field. */
export const GEO_FILTERS = {
  country: { label: "国家/地区" },
  asn: { label: "ASN" },
} as const
export type GeoFilterKey = keyof typeof GEO_FILTERS

export interface EventFilter {
  protocol?: string
  status?: string
  q?: string
  fields: Partial<Record<FieldFilterKey, string>>
  country?: string
  asn?: string
  /** Epoch ms, inclusive. */
  from?: number
  /** Epoch ms, exclusive. */
  to?: number
  /** Only events with a captured file. Set by /api/artifacts, not a URL parameter. */
  artifacts?: boolean
  /** Only analyses with one of these `Msg` values. Set by /api/analyses, not a URL parameter. */
  analyses?: readonly string[]
}

const MAX_VALUE = 2000

function clip(v: string | null): string | undefined {
  if (v == null || v === "") return undefined
  return v.slice(0, MAX_VALUE)
}

export function parseFilter(sp: URLSearchParams): EventFilter {
  const protocol = sp.get("protocol")?.toUpperCase()
  const status = sp.get("status")
  const fields: EventFilter["fields"] = {}
  for (const k of FIELD_FILTER_KEYS) {
    const v = clip(sp.get(k))
    if (v !== undefined) fields[k] = v
  }
  const time = (k: string) => {
    const n = Number(sp.get(k))
    return sp.get(k) && Number.isFinite(n) && n > 0 ? n : undefined
  }
  return {
    protocol: protocol && protocol !== "ALL" ? protocol : undefined,
    status: status && status !== "all" ? status : undefined,
    q: normalizeQuery(sp.get("q")) || undefined,
    fields,
    country: clip(sp.get("country")),
    asn: clip(sp.get("asn")),
    from: time("from"),
    to: time("to"),
  }
}

/** Builds an events-page URL for the given filter params (values are encoded, never interpreted; masks as in lib/mask-ref). */
export function eventsHref(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") sp.set(k, linkForm(String(v)))
  const s = sp.toString()
  return s ? `/events?${s}` : "/events"
}

/**
 * In-memory matcher for the log-file source. `ipsInGeo` resolves country/asn filters;
 * `qGeoIps` are the IPs whose geo entry matches the search query (see lib/search).
 */
export function eventMatcher(f: EventFilter, ipsInGeo?: Set<string> | null, qGeoIps?: ReadonlySet<string> | null): (e: GideonEvent) => boolean {
  const search = f.q ? searchMatcher(f.q, qGeoIps) : null
  const fieldChecks = Object.entries(f.fields).map(([k, raw]) => {
    const field = FIELD_FILTERS[k as FieldFilterKey].field
    if (field === BAIT_FIELD) return (e: GideonEvent) => baitTemplateOf(e) === raw
    // In the browser both can have masks: the filter as in a URL, the event as it was sent.
    const v = linkForm(raw)
    return k === "command"
      ? (e: GideonEvent) => linkForm(String(e[field] ?? "")).trim() === v.trim()
      : (e: GideonEvent) => linkForm(String(e[field] ?? "")) === v
  })
  return (e) => {
    if (f.artifacts && !artifactOf(e)) return false
    if (f.analyses && !(f.analyses.includes(e.Msg) && analysisOf(e))) return false
    // Kind, not raw Protocol: SSH and SSH-LLM (LLM-backed services) are separate.
    if (f.protocol && kindOf(e) !== f.protocol) return false
    if (f.status && e.Status !== f.status) return false
    if (f.from || f.to) {
      const t = Date.parse(e.DateTime)
      if (f.from && t < f.from) return false
      if (f.to && t >= f.to) return false
    }
    for (const check of fieldChecks) if (!check(e)) return false
    if (ipsInGeo && !ipsInGeo.has(e.SourceIp)) return false
    if (search && !search(e)) return false
    return true
  }
}
