// What gideon found in a captured file without running it. It comes in two shapes:
//  - `Static`, with a risk score and grouped indicators: in analysis events, in stored
//    reports and from the analyst listener;
//  - the rest of the report `gideon analyze` stores per file, which is all that older versions
//    have: `fileType` is an object, `iocs` a flat list of { type, value }, and `rules` has the
//    matching rules.
// One parser reads both. All of it was read from a file an attacker sent, and arrives as
// unchecked JSON. Every field is checked and capped here; anything of a wrong type or out
// of range is left out. The UI shows it as escaped text only, never as links, and
// as received: URLs, addresses and domains stay defanged.
import type { Artifact } from "@/lib/artifacts"
import { clipText } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"

/**
 * The names gideon uses; the only place that knows them. They are looked up without regard
 * to case, since other event fields are written as "SHA256" or "MimeType".
 */
export const STATIC_FIELDS = {
  fileType: "fileType",
  mimeType: "mimeType",
  size: "size",
  truncated: "truncated",
  sha256: "sha256",
  sha1: "sha1",
  md5: "md5",
  ssdeep: "ssdeep",
  entropy: "entropy",
  strings: "strings",
  stringsTotal: "stringsTotal",
  stringsTruncated: "stringsTruncated",
  iocs: "iocs",
  rules: "rules",
  riskScore: "riskScore",
  riskReasons: "riskReasons",
  riskFactors: "riskFactors",
  analyzedAt: "analyzedAt",
  analyzerVersion: "analyzerVersion",
} as const
/** Indicator groups, in the order shown: the name of each list, and the `type` of its entries in a flat list. */
export const IOC_FIELDS = {
  urls: { list: "urls", type: "url" },
  ips: { list: "ips", type: "ip" },
  domains: { list: "domains", type: "domain" },
  wallets: { list: "wallets", type: "wallet" },
  emails: { list: "emails", type: "email" },
  keywords: { list: "keywords", type: "keyword" },
  /** Of a type not known here, written before the value. */
  other: { list: "other", type: "other" },
} as const
export type IocGroup = keyof typeof IOC_FIELDS
export const IOC_GROUPS = Object.keys(IOC_FIELDS) as IocGroup[]

// gideon's own limits: 500 strings of 200 characters in the summary, 200 of 256 bytes in the report.
export const MAX_STRINGS = 500
export const MAX_STRING_CHARS = 256
/** Per group. */
export const MAX_IOCS = 100
const MAX_IOC_CHARS = 1200
const MAX_REASONS = 40
export const MAX_RULES = 100
const MAX_TEXT_CHARS = 300

/** The start of a list, and how many entries the whole one has. */
export interface Capped<T = string> {
  items: T[]
  total: number
}

export interface MatchedRule {
  name: string
  /** "low", "medium", "high" or "critical"; empty when the rule has none. */
  severity: string
  description: string
}

export interface StaticAnalysis {
  /** Empty when missing, as all texts and hashes here. */
  fileType: string
  mimeType: string
  size: number | null
  /** Only the start of the file was captured. */
  truncated: boolean | null
  sha256: string
  sha1: string
  md5: string
  ssdeep: string
  /** Bits per byte, 0 to 8. */
  entropy: number | null
  strings: Capped
  /** gideon left some out without counting them. */
  moreStrings: boolean
  iocs: Record<IocGroup, Capped>
  rules: Capped<MatchedRule>
  /** 0 to 100. */
  riskScore: number | null
  riskReasons: Capped
  /** The parts of the score: it is their sum, but never above 100. */
  riskFactors: { factor: string; points: number }[]
  /** RFC 3339 as gideon wrote it, or empty. It changes with each analysis. */
  analyzedAt: string
  /** Scores of different versions don't compare. */
  analyzerVersion: string
}

type Obj = Record<string, unknown>
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)

function field(o: Obj, name: string): unknown {
  if (Object.hasOwn(o, name)) return o[name]
  const key = Object.keys(o).find((k) => k.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : o[key]
}

/**
 * At most `max` characters, the last one an ellipsis when something was cut. A mask stays
 * whole. The server masks a report before it is read here: a cut value is no longer found.
 */
const cut = (s: string, max: number): string => (s.length <= max || clipText(s, max) === s ? s : `${clipText(s, max - 1)}…`)

const text = (v: unknown) => (typeof v === "string" ? cut(v, MAX_TEXT_CHARS) : "")
const within = (v: unknown, min: number, max: number) => (typeof v === "number" && v >= min && v <= max ? v : null)
const hex = (v: unknown, length: number) => (typeof v === "string" && v.length === length && /^[0-9a-f]+$/i.test(v) ? v.toLowerCase() : "")
const fuzzyHash = (v: unknown) => (typeof v === "string" && v.length <= 200 && /^\d+:[A-Za-z0-9+/]*:[A-Za-z0-9+/]*$/.test(v) ? v : "")

function capped(v: unknown, maxItems: number, maxChars: number, claimed?: unknown): Capped {
  const all = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []
  const total = typeof claimed === "number" && Number.isSafeInteger(claimed) && claimed > all.length ? claimed : all.length
  return { items: all.slice(0, maxItems).map((s) => cut(s, maxChars)), total }
}

const scoreOf = (o: Obj) => {
  const score = within(field(o, STATIC_FIELDS.riskScore), 0, 100)
  return score === null ? null : Math.round(score)
}

/** A plain text, or { type, description, script }. */
function fileTypeOf(v: unknown): string {
  if (!isObject(v)) return text(v)
  const name = text(field(v, "description")) || text(field(v, "type"))
  const script = text(field(v, "script"))
  return script && !name.toLowerCase().includes(script.toLowerCase()) ? cut(name ? `${name} (${script})` : script, MAX_TEXT_CHARS) : name
}

/** A flat list of { type, value }, or an object with a list per group. */
function iocsOf(v: unknown): Record<IocGroup, Capped> {
  const lists: Record<IocGroup, unknown> = { urls: [], ips: [], domains: [], wallets: [], emails: [], keywords: [], other: [] }
  if (isObject(v)) for (const g of IOC_GROUPS) lists[g] = field(v, IOC_FIELDS[g].list)
  else if (Array.isArray(v)) {
    for (const ioc of v) {
      const value = isObject(ioc) ? field(ioc, "value") : null
      if (typeof value !== "string" || !value) continue
      const type = text(field(ioc, "type"))
      const group = IOC_GROUPS.find((g) => g !== "other" && IOC_FIELDS[g].type === type.toLowerCase())
      ;(lists[group ?? "other"] as string[]).push(group || !type ? value : `${type}: ${value}`)
    }
  }
  return Object.fromEntries(IOC_GROUPS.map((g) => [g, capped(lists[g], MAX_IOCS, MAX_IOC_CHARS)])) as Record<IocGroup, Capped>
}

function rulesOf(v: unknown): Capped<MatchedRule> {
  const all = Array.isArray(v) ? v.filter((r): r is Obj => isObject(r) && text(field(r, "name")) !== "") : []
  const items = all.slice(0, MAX_RULES).map((r) => ({ name: text(field(r, "name")), severity: text(field(r, "severity")), description: text(field(r, "description")) }))
  return { items, total: all.length }
}

const factorsOf = (v: unknown) =>
  (Array.isArray(v) ? v : [])
    .flatMap((f) => {
      const factor = isObject(f) ? text(field(f, "factor")) : ""
      const points = isObject(f) ? field(f, "points") : null
      return factor && typeof points === "number" && Number.isSafeInteger(points) ? [{ factor, points }] : []
    })
    .slice(0, MAX_REASONS)

/** Reads either shape; null when there is nothing to show. */
export function parseStatic(o: unknown): StaticAnalysis | null {
  if (!isObject(o)) return null
  const get = (k: keyof typeof STATIC_FIELDS) => field(o, STATIC_FIELDS[k])
  const truncated = get("truncated")
  const s: StaticAnalysis = {
    fileType: fileTypeOf(get("fileType")),
    mimeType: text(get("mimeType")),
    size: within(get("size"), 0, Number.MAX_SAFE_INTEGER),
    truncated: typeof truncated === "boolean" ? truncated : null,
    sha256: hex(get("sha256"), 64),
    sha1: hex(get("sha1"), 40),
    md5: hex(get("md5"), 32),
    ssdeep: fuzzyHash(get("ssdeep")),
    entropy: within(get("entropy"), 0, 8),
    strings: capped(get("strings"), MAX_STRINGS, MAX_STRING_CHARS, get("stringsTotal")),
    moreStrings: get("stringsTruncated") === true,
    iocs: iocsOf(get("iocs")),
    rules: rulesOf(get("rules")),
    riskScore: scoreOf(o),
    riskReasons: capped(get("riskReasons"), MAX_REASONS, MAX_TEXT_CHARS),
    riskFactors: factorsOf(get("riskFactors")),
    // Go writes an unset time as year 1.
    analyzedAt: Date.parse(text(get("analyzedAt"))) > 0 ? text(get("analyzedAt")) : "",
    analyzerVersion: text(get("analyzerVersion")),
  }
  const any =
    s.fileType || s.mimeType || s.size !== null || s.sha256 || s.sha1 || s.md5 || s.ssdeep || s.entropy !== null || s.riskScore !== null ||
    [s.strings, s.riskReasons, s.rules, ...Object.values(s.iocs)].some((l) => l.items.length)
  return any ? s : null
}

/** The static analysis an event carries, or null when there is none with anything to show. */
export const staticOf = (e: Pick<GideonEvent, "Static">): StaticAnalysis | null => parseStatic(e.Static)

/** A stored report. A newer one has `Static` too, which knows more, except for the rules and wallets. */
export function parseReport(report: unknown): StaticAnalysis | null {
  const own = parseStatic(report)
  const summary = isObject(report) ? parseStatic(report.Static) : null
  if (!own || !summary) return own
  return { ...summary, rules: own.rules, iocs: { ...summary.iocs, wallets: own.iocs.wallets, other: own.iocs.other } }
}

/** Only the risk score, for lists: the rest isn't read. */
export const staticScore = (e: Pick<GideonEvent, "Static">): number | null => (isObject(e.Static) ? scoreOf(e.Static) : null)

export type RiskLevel = "low" | "medium" | "high"
export const riskLevel = (score: number): RiskLevel => (score >= 75 ? "high" : score >= 25 ? "medium" : "low")

/** One description of the file: what the event says about it, completed by the static analysis. */
export function describeFile(a: Artifact | null, s: StaticAnalysis): Artifact {
  return {
    source: "", stored: null, other: [],
    ...a,
    truncated: a?.truncated ?? s.truncated,
    sha256: a?.sha256 || s.sha256,
    sha1: a?.sha1 || s.sha1,
    md5: a?.md5 || s.md5,
    ssdeep: a?.ssdeep || s.ssdeep,
    size: a?.size ?? s.size,
    mimeType: a?.mimeType || s.mimeType,
  }
}

/** Text for the global search. The extracted strings are left out: they can be large. */
export function staticText(e: Pick<GideonEvent, "Static">): string[] {
  const s = staticOf(e)
  if (!s) return []
  return [
    s.fileType, s.mimeType, s.sha256, s.sha1, s.md5, s.ssdeep, ...s.riskReasons.items,
    ...s.rules.items.flatMap((r) => [r.name, r.description]), ...Object.values(s.iocs).flatMap((l) => l.items),
  ]
}

/** Answer of /api/analyst/artifacts/{sha256}/analysis. */
export interface StoredStatic {
  static: StaticAnalysis | null
  /** gideon refused the dashboard's token: for the operator to fix, even when the report on disk was found. */
  problem?: "unauthorized"
}
