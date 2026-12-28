// Analyst output and IP enrichment. gideon logs both as separate events that describe
// other events: an analysis joins by session ID (or by file hash), enrichment by source IP.
//
// The values are written by a language model that read attacker input, or come from
// systems the attacker controls (reverse DNS), and arrive as unchecked JSON. Every field
// is checked here, and the UI shows all of it as escaped text, never as links.
import { isTechniqueId } from "@/lib/attack/ids"
import { CANARY_MSG } from "@/lib/canary"
import { clipText } from "@/lib/mask-ref"
import { staticText } from "@/lib/static-analysis"
import { readReport, readSophistication, readTiming, type Report, type SessionSkill, type Timing } from "@/lib/threads/automation-report"
import type { GideonEvent } from "@/lib/types"

export const SESSION_ANALYSIS_MSG = "Session analysis"
export const ARTIFACT_ANALYSIS_MSG = "Artifact analysis"
export const DETONATION_ANALYSIS_MSG = "Detonation analysis"
export const ENRICHMENT_MSG = "IP enrichment"
/** Report of a sandbox run of a captured file. It names the file, but isn't another capture. */
export const DETONATION_MSG = "Detonation"
/** A step of a reasoning gate. It has the ID of the web request it belongs to, which is logged by itself. */
export const GATE_MSG = "Reasoning gate"
/** A step of the trail of planted credentials. It has the ID of the request, login or command it belongs to. */
export const TRAIL_MSG = "Credential trail"
/** A step of the tools of an MCP decoy that ask for an answer. It has the ID of its tool call, which can have two. */
export const TOOL_CHAIN_MSG = "MCP tool chain"
export const ANNOTATION_MSGS = [SESSION_ANALYSIS_MSG, ARTIFACT_ANALYSIS_MSG, DETONATION_ANALYSIS_MSG, ENRICHMENT_MSG, DETONATION_MSG, CANARY_MSG, GATE_MSG, TRAIL_MSG, TOOL_CHAIN_MSG] as const
const MSGS = new Set<string>(ANNOTATION_MSGS)

/** Steps that are shown in the session of the event with their ID. */
const STEP_MSGS = new Set<string>([GATE_MSG, TOOL_CHAIN_MSG, TRAIL_MSG])
export const isStep = (e: { Msg?: string }) => STEP_MSGS.has(e.Msg ?? "")

/**
 * An event gideon added about other events, rather than something a client did. These are
 * left out of traffic counts, session replays and attacker profiles. A used canary is one:
 * the login, request or command it was used in is logged, and counted, as its own event.
 */
export const isAnnotation = (e: { Msg?: string }) => MSGS.has(e.Msg ?? "")

export interface AnalysisPayload {
  encoding: string
  excerpt: string
  explanation: string
}

export interface Analysis {
  /** False when the model could not be reached or its answer wasn't valid. */
  ok: boolean
  summary: string
  intent: string
  /** "low", "medium" or "high"; shown as it is when it is anything else. */
  risk: string
  /** MITRE ATT&CK technique IDs, and ATLAS ones; unchecked, see lib/attack/ids. */
  techniques: string[]
  iocs: string[]
  payloads: AnalysisPayload[]
  provider: string
  model: string
  relatedIds: string[]
  truncated: boolean
  /** Who gideon thinks drove the session, and how fast the input came. Not in older versions. */
  automation: Report | null
  timing: Timing | null
  /** How skilled gideon thinks they were. Not in older versions. */
  sophistication: SessionSkill | null
  /** Made by gideon's rules alone, without a language model: there is no summary, intent or risk. */
  rulesOnly: boolean
  /** Any other fields (how the analysis was triggered, newer ones), as text. */
  other: [string, string][]
}

export interface Reputation {
  source: string
  /** 0 to 100, when the service has one. */
  score: number | null
  categories: string[]
}

export interface Enrichment {
  /** "AS64500", or empty. */
  asn: string
  asOrg: string
  reverseDns: string[]
  reputation: Reputation[]
  other: [string, string][]
}

type Obj = Record<string, unknown>
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === "string" ? v : "")
/** gideon's own limits are lower; these only bound what a malformed event can render. */
const MAX_LIST = 100
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "").slice(0, MAX_LIST) : [])
const objects = (v: unknown) => (Array.isArray(v) ? v.filter(isObject).slice(0, MAX_LIST) : [])
const otherFields = (o: Obj, known: Set<string>): [string, string][] =>
  Object.entries(o)
    .filter(([k, v]) => !known.has(k) && v !== null && v !== "")
    .slice(0, MAX_LIST)
    .map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])

const ANALYSIS_KNOWN = new Set([
  "Status", "Summary", "Intent", "Risk", "Techniques", "IOCs", "Payloads", "Provider", "Model", "RelatedIDs", "Truncated",
])

/** The analysis an event carries, or null. */
export function analysisOf(e: Pick<GideonEvent, "Analysis">): Analysis | null {
  const a = e.Analysis
  if (!isObject(a)) return null
  const automation = readReport(a)
  const timing = readTiming(a)
  const sophistication = readSophistication(a)
  const provider = str(a.Provider)
  // What can't be read stays among the other fields.
  const known = new Set([...ANALYSIS_KNOWN, ...(automation ? ["Automation"] : []), ...(timing ? ["Timing"] : []), ...(sophistication ? ["Sophistication"] : [])])
  return {
    ok: a.Status === "ok",
    summary: str(a.Summary),
    intent: str(a.Intent),
    risk: str(a.Risk),
    techniques: strings(a.Techniques),
    iocs: strings(a.IOCs),
    payloads: objects(a.Payloads).map((p) => ({ encoding: str(p.Encoding), excerpt: str(p.Excerpt), explanation: str(p.Explanation) })),
    provider,
    model: str(a.Model),
    relatedIds: strings(a.RelatedIDs),
    truncated: a.Truncated === true,
    automation,
    timing,
    sophistication,
    rulesOnly: !!(automation || timing || sophistication) && (provider === "" || provider === "none") && !a.Summary && !a.Intent && !a.Risk,
    other: otherFields(a, known),
  }
}

/** The valid ATT&CK and ATLAS technique IDs several analyses name, each once; null when there are none. */
export function techniquesOf(analyses: readonly Pick<GideonEvent, "Analysis">[]): string[] | null {
  const ids = new Set<string>()
  for (const { Analysis: a } of analyses) if (isObject(a)) for (const id of strings(a.Techniques)) if (isTechniqueId(id)) ids.add(id)
  return ids.size ? [...ids].sort() : null
}

/** In ascending order. */
export const ALERT_SEVERITIES = ["low", "medium", "high", "critical"] as const
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number]
const alertSeverity = (v: unknown) => ALERT_SEVERITIES.find((s) => s === v) ?? null

export interface SandboxAlert {
  rule: string
  severity: AlertSeverity | null
  title: string
  count: number
  /** RFC 3339, or empty. */
  firstAt: string
}

/** The rules that matched what a file did in the sandbox, or null when the event has none. */
export function alertsOf(e: Pick<GideonEvent, "Alerts" | "MaxSeverity">): { alerts: SandboxAlert[]; max: AlertSeverity | null } | null {
  const alerts = objects(e.Alerts)
    .map((a) => ({
      rule: clipText(a.rule, 200),
      severity: alertSeverity(a.severity),
      title: clipText(a.title, 300),
      count: typeof a.count === "number" && Number.isSafeInteger(a.count) && a.count > 0 ? a.count : 1,
      // gideon writes year 1 when there is no time.
      firstAt: Date.parse(str(a.firstTs)) > 0 ? str(a.firstTs) : "",
    }))
    .filter((a) => a.rule || a.title)
  const rank = (s: AlertSeverity | null) => (s ? ALERT_SEVERITIES.indexOf(s) : -1)
  const max = alertSeverity(e.MaxSeverity) ?? alerts.reduce<AlertSeverity | null>((m, a) => (rank(a.severity) > rank(m) ? a.severity : m), null)
  return alerts.length || max ? { alerts, max } : null
}

const ENRICHMENT_KNOWN = new Set(["ASN", "ASOrg", "ReverseDNS", "Reputation"])

/** What is known about an event's source IP, or null when the event has no enrichment. */
export function enrichmentOf(e: Pick<GideonEvent, "Enrichment">): Enrichment | null {
  const r = e.Enrichment
  if (!isObject(r)) return null
  const asn = typeof r.ASN === "number" && Number.isInteger(r.ASN) && r.ASN > 0 ? `AS${r.ASN}` : str(r.ASN)
  return {
    asn,
    asOrg: str(r.ASOrg),
    reverseDns: strings(r.ReverseDNS),
    reputation: objects(r.Reputation).map((x) => ({
      source: str(x.Source),
      score: typeof x.Score === "number" && Number.isFinite(x.Score) ? x.Score : null,
      categories: strings(x.Categories),
    })),
    other: otherFields(r, ENRICHMENT_KNOWN),
  }
}

/** The highest reputation score, or null when no service gave one. */
export function topScore(e: Enrichment): number | null {
  const scores = e.reputation.flatMap((r) => r.score ?? [])
  return scores.length ? Math.max(...scores) : null
}

export const analysisSummary = (a: Analysis) => (a.risk ? `[${a.risk}] ${a.summary}` : a.summary)

export const enrichmentSummary = (e: Enrichment) =>
  [
    [e.asn, e.asOrg].filter(Boolean).join(" "),
    e.reverseDns.join(", "),
    ...e.reputation.map((r) => [r.source, r.score ?? "", ...r.categories].filter((x) => x !== "").join(" ")),
  ]
    .filter(Boolean)
    .join(" · ")

/** Text of these fields for the global search, including the ASN as "AS64500". */
export function annotationText(e: GideonEvent): string[] {
  const out: string[] = []
  const a = analysisOf(e)
  if (a) out.push(a.summary, a.intent, a.risk, ...a.techniques, ...a.iocs, ...a.payloads.flatMap((p) => [p.excerpt, p.explanation]), ...(a.automation ? [a.automation.driver, ...a.automation.reasons] : []), ...(a.sophistication?.reasons ?? []), ...a.other.map(([, v]) => v))
  out.push(...staticText(e))
  for (const x of alertsOf(e)?.alerts ?? []) out.push(x.rule, x.title)
  const n = enrichmentOf(e)
  if (n) out.push(n.asn, n.asOrg, ...n.reverseDns, ...n.reputation.flatMap((r) => [r.source, ...r.categories]), ...n.other.map(([, v]) => v))
  return out.filter(Boolean)
}

/** Answer of /api/insights/context: the newest matching events, or null. */
export interface EventContext {
  /** By session ID, or by file hash. */
  analysis: GideonEvent | null
  /** What a captured file did in a sandbox, by file hash. */
  detonationAnalysis: GideonEvent | null
  /** By source IP. */
  enrichment: GideonEvent | null
}
