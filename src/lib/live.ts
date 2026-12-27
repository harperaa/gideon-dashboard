// Live events: gideon's event stream relayed to the browser (see lib/server/live).
// Shared by the server relay and the browser hooks.
import { isAnnotation } from "@/lib/analysis"
import { isCommand, isCredential } from "@/lib/event-facts"
import { eventMatcher, parseFilter } from "@/lib/filters"
import type { GideonEvent, TotalsKey } from "@/lib/types"

/**
 * Relay state, as the browser sees it:
 * - off: no live source configured, so pages keep polling as before;
 * - connecting / connected: first connection, then streaming;
 * - reconnecting: the stream dropped or gideon is busy, and a retry is scheduled;
 * - unauthorized: gideon rejected the token;
 * - misconfigured: a bad URL, or gideon refused the request (e.g. 405).
 */
export type LiveState = "off" | "connecting" | "connected" | "reconnecting" | "unauthorized" | "misconfigured"

export interface LiveStatus {
  state: LiveState
  /** When the next attempt is due (epoch ms), while not connected. */
  retryAt?: number
}

/** Location of the source IP, looked up on the server from the IP alone. */
export interface LiveGeo {
  country?: string
  countryName?: string
  lat?: number
  lon?: number
  asn?: string
}

/**
 * One relayed event. `event` holds the fields the dashboard knows, always as their
 * expected types; `extra` passes through any newer fields gideon sends untouched, for
 * later features. The UI renders only known fields,
 * as text.
 */
export interface LiveEvent {
  event: GideonEvent
  geo?: LiveGeo
  extra?: Record<string, unknown>
}

/** Larger events are dropped, not truncated. */
export const MAX_LIVE_EVENT_BYTES = 64 * 1024

const STRING_FIELDS = [
  "DateTime", "RemoteAddr", "Protocol", "Command", "CommandOutput", "Status", "Msg", "ID", "Environ", "User", "Password",
  "Client", "Headers", "Cookies", "UserAgent", "HostHTTPRequest", "Body", "HTTPMethod", "RequestURI", "Description",
  "SourceIp", "SourcePort", "TLSServerName", "Handler",
] as const satisfies readonly (keyof GideonEvent)[]
/** Sent only when they have a value. */
const OPTIONAL_STRING_FIELDS = ["Severity", "CommandRaw", "SessionID", "Stage", "ReplySource"] as const satisfies readonly (keyof GideonEvent)[]
const STRING_SET = new Set<string>([...STRING_FIELDS, ...OPTIONAL_STRING_FIELDS])
/** Known fields that aren't plain strings, and the derived one gideon never sends. */
const OTHER_KNOWN = new Set(["HeadersMap", "Metadata", "Artifact", "ArtifactURLs", "Analysis", "Static", "Enrichment", "Canary", "Gate", "Trail", "MCP", "Alerts", "MaxSeverity", "Kind"])

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

function stringRecord(v: unknown): Record<string, string> | undefined {
  if (!isObject(v)) return undefined
  const out: Record<string, string> = {}
  for (const [k, x] of Object.entries(v)) if (typeof x === "string") out[k] = x
  return out
}

function headersMap(v: unknown): Record<string, string[]> | undefined {
  if (!isObject(v)) return undefined
  const out: Record<string, string[]> = {}
  for (const [k, x] of Object.entries(v)) if (Array.isArray(x)) out[k] = x.filter((s): s is string => typeof s === "string")
  return out
}

/**
 * Validates one stream message: gideon's log line (`{"msg":"New Event","event":{…}}`) or
 * a bare event. Known fields of the wrong type become "" (or are left out); a missing
 * or unreadable DateTime or (except for analysis and enrichment) Protocol rejects the event. Other event fields go to `extra`.
 */
export function toLiveEvent(raw: unknown): Pick<LiveEvent, "event" | "extra"> | null {
  const src = isObject(raw) && isObject(raw.event) ? raw.event : raw
  if (!isObject(src)) return null
  const event = {} as GideonEvent
  for (const k of STRING_FIELDS) event[k] = typeof src[k] === "string" ? (src[k] as string) : ""
  // Events about a file or an IP rather than a connection have no protocol.
  if ((!event.Protocol && !isAnnotation(event)) || !event.DateTime || !Number.isFinite(Date.parse(event.DateTime))) return null
  const hm = headersMap(src.HeadersMap)
  if (hm) event.HeadersMap = hm
  const md = stringRecord(src.Metadata)
  if (md) event.Metadata = md
  for (const k of OPTIONAL_STRING_FIELDS) {
    const v = src[k]
    if (typeof v === "string" && v) event[k] = v
  }
  // Their contents are checked where they are used (lib/artifacts, lib/analysis, lib/static-analysis, lib/canary, lib/gate, lib/trail, lib/mcp).
  for (const k of ["Artifact", "Analysis", "Static", "Enrichment", "Canary", "Gate", "Trail", "MCP"] as const) if (isObject(src[k])) event[k] = src[k]
  for (const k of ["ArtifactURLs", "Alerts"] as const) if (Array.isArray(src[k])) event[k] = src[k]
  if (typeof src.MaxSeverity === "string" && src.MaxSeverity) event.MaxSeverity = src.MaxSeverity
  let extra: Record<string, unknown> | undefined
  for (const [k, v] of Object.entries(src)) {
    if (STRING_SET.has(k) || OTHER_KNOWN.has(k) || k === "__proto__") continue
    ;(extra ??= {})[k] = v
  }
  return extra ? { event, extra } : { event }
}

/**
 * Whether a live event belongs on a filtered events view (`params` as the events page
 * sends them to /api/events). The global search is already applied by the server relay;
 * country / ASN filters use the location the server attached to the event.
 */
export function liveViewMatcher(params: Record<string, string>): (e: LiveEvent) => boolean {
  const f = parseFilter(new URLSearchParams(params))
  const base = eventMatcher({ ...f, q: undefined })
  return (e) => base(e.event) && (!f.country || e.geo?.country === f.country) && (!f.asn || e.geo?.asn === f.asn)
}

export type LiveTotals = Partial<Record<TotalsKey, number>>

/**
 * Adds one live event to the overview's running counts since its last refresh. Unique
 * IPs aren't counted: that needs the full set of IPs, so it waits for the next refresh.
 */
export function addLiveTotals(totals: LiveTotals, e: GideonEvent): LiveTotals {
  if (isAnnotation(e)) return totals
  const out = { ...totals, events: (totals.events ?? 0) + 1 }
  if (isCredential(e)) out.credentials = (out.credentials ?? 0) + 1
  if (isCommand(e)) out.commands = (out.commands ?? 0) + 1
  if (e.Status === "Start" && e.ID) out.sessions = (out.sessions ?? 0) + 1
  return out
}

/** Parses one SSE data payload; null when too large, not JSON or not an event. */
export function parseLiveData(data: string): Pick<LiveEvent, "event" | "extra"> | null {
  if (data.length > MAX_LIVE_EVENT_BYTES || new TextEncoder().encode(data).length > MAX_LIVE_EVENT_BYTES) return null
  try {
    return toLiveEvent(JSON.parse(data))
  } catch {
    return null
  }
}
