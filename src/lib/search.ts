// Global search: one free-text query (`q` in the URL) that filters every view.
// Literal, case-insensitive substring match; the query is data, never a pattern.
import type { GeoInfo, GideonEvent } from "@/lib/types"
import { annotationText } from "@/lib/analysis"
import { canaryText } from "@/lib/canary"
import { gateText } from "@/lib/gate"
import { mcpText } from "@/lib/mcp"
import { kindOf } from "@/lib/protocols"
import { trailText } from "@/lib/trail"

export const MAX_QUERY = 200

/** Trimmed, control characters removed, at most MAX_QUERY characters; "" when empty. */
export function normalizeQuery(raw: string | null | undefined): string {
  if (!raw) return ""
  return raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, MAX_QUERY).trim()
}

/** Event fields searched (the purge matcher's string fields plus addresses and labels). */
export const SEARCH_FIELDS = [
  "SourceIp",
  "RemoteAddr",
  "SourcePort",
  "Protocol",
  "Description",
  "Handler",
  "Status",
  "ID",
  "HTTPMethod",
  "RequestURI",
  "HostHTTPRequest",
  "TLSServerName",
  "UserAgent",
  "Headers",
  "Cookies",
  "Body",
  "User",
  "Password",
  "Command",
  "CommandOutput",
  "Environ",
  "Client",
  "Msg",
  "CommandRaw",
  "Severity",
] as const satisfies readonly (keyof GideonEvent)[]

/** Joins field values; the separator can't occur in a normalised query, so no match spans two fields. */
const SEP = "\u0000"

function values(map: unknown): string[] {
  if (!map || typeof map !== "object") return []
  const out: string[] = []
  for (const v of Object.values(map as Record<string, unknown>)) {
    if (typeof v === "string") out.push(v)
    else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") out.push(x)
  }
  return out
}

/**
 * Lowercased search text per event, built the first time the event is searched and kept
 * for as long as the parsed event is (the events cache holds the objects; a reload
 * creates new objects, so stale entries go with the old ones).
 */
const haystacks = new WeakMap<GideonEvent, string>()

export function haystackOf(e: GideonEvent): string {
  let h = haystacks.get(e)
  if (h === undefined) {
    const parts: string[] = []
    for (const f of SEARCH_FIELDS) {
      const v = e[f]
      if (typeof v === "string" && v) parts.push(v)
    }
    // Artifact: hashes, MIME type and source; ArtifactURLs: an array, whose values are its URLs.
    parts.push(...values(e.HeadersMap), ...values(e.Metadata), ...values(e.Artifact), ...values(e.ArtifactURLs), ...annotationText(e), ...canaryText(e), ...gateText(e), ...trailText(e), ...mcpText(e))
    h = parts.join(SEP).toLowerCase()
    haystacks.set(e, h)
  }
  return h
}

/**
 * Recent geoIpsMatching results per geo map. A reloaded geo file is a new Map, so its
 * results start afresh and the old ones go with the old map.
 */
const GEO_MATCH_MAX = 50
const geoMatches = new WeakMap<Map<string, GeoInfo>, Map<string, Set<string>>>()

/**
 * Source IPs whose geo entry (country code / name, city, ASN, organisation) contains the
 * needle. Results are cached per (needle, geo map) and shared: callers must not modify them.
 */
export function geoIpsMatching(needle: string, geo: Map<string, GeoInfo> | null | undefined): ReadonlySet<string> {
  if (!geo || !needle) return new Set()
  let cache = geoMatches.get(geo)
  if (!cache) geoMatches.set(geo, (cache = new Map()))
  const hit = cache.get(needle)
  if (hit) {
    cache.delete(needle) // re-insert: Map order is recency order
    cache.set(needle, hit)
    return hit
  }
  const ips = scanGeo(needle, geo)
  cache.set(needle, ips)
  while (cache.size > GEO_MATCH_MAX) cache.delete(cache.keys().next().value!)
  return ips
}

function scanGeo(needle: string, geo: Map<string, GeoInfo>): Set<string> {
  const ips = new Set<string>()
  for (const [ip, g] of geo) {
    if (
      g.country.toLowerCase().includes(needle) ||
      g.countryName.toLowerCase().includes(needle) ||
      g.city.toLowerCase().includes(needle) ||
      g.asn.toLowerCase().includes(needle) ||
      g.org.toLowerCase().includes(needle)
    ) {
      ips.add(ip)
    }
  }
  return ips
}

/**
 * Alert history under a search: entries whose rule name matches keep all their groups;
 * otherwise only groups whose key (an event value such as an IP or username) matches
 * are kept, and entries left with none are dropped.
 */
export function filterHistory<T extends { ruleName: string; groups: { key: string; count: number }[] }>(entries: T[], q: string): T[] {
  const needle = normalizeQuery(q).toLowerCase()
  if (!needle) return entries
  const out: T[] = []
  for (const e of entries) {
    if (e.ruleName.toLowerCase().includes(needle)) {
      out.push(e)
      continue
    }
    const groups = e.groups.filter((g) => g.key.toLowerCase().includes(needle))
    if (groups.length) out.push({ ...e, groups })
  }
  return out
}

/**
 * Predicate for one query: true for every event when the query is empty. `geoIps` are
 * the source IPs matched through the geo file (see geoIpsMatching).
 */
export function searchMatcher(q: string, geoIps?: ReadonlySet<string> | null): (e: GideonEvent) => boolean {
  const needle = normalizeQuery(q).toLowerCase()
  if (!needle) return () => true
  return (e) => haystackOf(e).includes(needle) || kindOf(e).toLowerCase().includes(needle) || !!geoIps?.has(e.SourceIp)
}
