// What gideon found in a captured file without running it: the optional `Static` object of
// an artifact-analysis event. All of it was read from a file an attacker sent, and arrives
// as unchecked JSON. Every field is checked and capped here; anything of a wrong type or
// out of range is left out. The UI shows it as escaped text only, never as links.
import type { Artifact } from "@/lib/artifacts"
import type { GideonEvent } from "@/lib/types"

/**
 * The names gideon uses inside `Static`; the only place that knows them. They are looked
 * up without regard to case, since other event fields are written as "SHA256" or "MimeType".
 */
export const STATIC_FIELDS = {
  fileType: "fileType",
  mimeType: "mimeType",
  size: "size",
  sha256: "sha256",
  sha1: "sha1",
  md5: "md5",
  ssdeep: "ssdeep",
  entropy: "entropy",
  strings: "strings",
  stringsTotal: "stringsTotal",
  iocs: "iocs",
  riskScore: "riskScore",
  riskReasons: "riskReasons",
} as const
/** Likewise, inside its `iocs`. */
export const IOC_FIELDS = { urls: "urls", ips: "ips", domains: "domains", keywords: "keywords" } as const
export type IocGroup = keyof typeof IOC_FIELDS
export const IOC_GROUPS = Object.keys(IOC_FIELDS) as IocGroup[]

export const MAX_STRINGS = 500
export const MAX_STRING_CHARS = 200
/** Per group. */
export const MAX_IOCS = 100
const MAX_IOC_CHARS = 1000
const MAX_REASONS = 20
const MAX_TEXT_CHARS = 300

/** The start of a list, and how many entries the whole one has. */
export interface Capped {
  items: string[]
  total: number
}

export interface StaticAnalysis {
  /** Empty when missing, as all texts and hashes here. */
  fileType: string
  mimeType: string
  size: number | null
  sha256: string
  sha1: string
  md5: string
  ssdeep: string
  /** Bits per byte, 0 to 8. */
  entropy: number | null
  strings: Capped
  iocs: Record<IocGroup, Capped>
  /** 0 to 100. */
  riskScore: number | null
  riskReasons: Capped
}

type Obj = Record<string, unknown>
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)

function field(o: Obj, name: string): unknown {
  if (Object.hasOwn(o, name)) return o[name]
  const key = Object.keys(o).find((k) => k.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : o[key]
}

/** At most `max` characters, the last one an ellipsis when something was cut; never half a surrogate pair. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s
  const last = s.charCodeAt(max - 2)
  return `${s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 2 : max - 1)}…`
}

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

/** The static analysis an event carries, or null when there is none with anything to show. */
export function staticOf(e: Pick<GideonEvent, "Static">): StaticAnalysis | null {
  const o = e.Static
  if (!isObject(o)) return null
  const get = (k: keyof typeof STATIC_FIELDS) => field(o, STATIC_FIELDS[k])
  const iocs = get("iocs")
  const group = (k: IocGroup) => capped(isObject(iocs) ? field(iocs, IOC_FIELDS[k]) : undefined, MAX_IOCS, MAX_IOC_CHARS)
  const s: StaticAnalysis = {
    fileType: text(get("fileType")),
    mimeType: text(get("mimeType")),
    size: within(get("size"), 0, Number.MAX_SAFE_INTEGER),
    sha256: hex(get("sha256"), 64),
    sha1: hex(get("sha1"), 40),
    md5: hex(get("md5"), 32),
    ssdeep: fuzzyHash(get("ssdeep")),
    entropy: within(get("entropy"), 0, 8),
    strings: capped(get("strings"), MAX_STRINGS, MAX_STRING_CHARS, get("stringsTotal")),
    iocs: { urls: group("urls"), ips: group("ips"), domains: group("domains"), keywords: group("keywords") },
    riskScore: scoreOf(o),
    riskReasons: capped(get("riskReasons"), MAX_REASONS, MAX_TEXT_CHARS),
  }
  const any =
    s.fileType || s.mimeType || s.size !== null || s.sha256 || s.sha1 || s.md5 || s.ssdeep || s.entropy !== null || s.riskScore !== null ||
    [s.strings, s.riskReasons, ...Object.values(s.iocs)].some((l) => l.items.length)
  return any ? s : null
}

/** Only the risk score, for lists: the rest isn't read. */
export const staticScore = (e: Pick<GideonEvent, "Static">): number | null => (isObject(e.Static) ? scoreOf(e.Static) : null)

export type RiskLevel = "low" | "medium" | "high"
export const riskLevel = (score: number): RiskLevel => (score >= 75 ? "high" : score >= 25 ? "medium" : "low")

/** One description of the file: what the event says about it, completed by the static analysis. */
export function describeFile(a: Artifact | null, s: StaticAnalysis): Artifact {
  return {
    source: "", truncated: null, stored: null, other: [],
    ...a,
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
  return s ? [s.fileType, s.mimeType, s.sha256, s.sha1, s.md5, s.ssdeep, ...s.riskReasons.items, ...Object.values(s.iocs).flatMap((l) => l.items)] : []
}
