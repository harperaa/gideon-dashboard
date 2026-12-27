// Answers of /api/threads/*, and the query parameters they share with the Sessions page.
import { isTacticId, isTechniqueId, parseIds } from "@/lib/attack/ids"
import { linkForm } from "@/lib/mask-ref"
import { normalizeQuery } from "@/lib/search"
import { parseSort, type Sort, type SortType } from "@/lib/sort"
import type { GeoInfo, GideonEvent } from "@/lib/types"
import type { Automation } from "./automation"
import { DRIVER_IDS, type DriverId, type Level, type SessionDriver, type SessionSkill } from "./automation-report"
import type { Totals } from "./score"
import { ATTACK_STAGES, isStage, type Stage } from "./stages"

export interface ServiceRef {
  name: string
  /** Protocol kind, e.g. SSH-LLM. */
  kind: string
}

export interface AttackerRow extends Totals {
  ip: string
  geo: GeoInfo | null
  score: number
  /** The first few services by name; `services` has the count. */
  serviceList: ServiceRef[]
  /** Of the session with the highest driverRank. */
  driver: SessionDriver
  /** Of the session with the highest score. */
  sophistication: SessionSkill
  /** Technique IDs from the analyses of these sessions, in most sessions first (see MAX_ROW_TECHNIQUES). */
  techniques: string[]
  /** One of these sessions passed the reasoning gate strongly (see isStrong in lib/gate). */
  gate?: boolean
}

export interface SessionRow extends Totals {
  /** The logged session ID, or an inferred one (see isInferredId). */
  id: string
  ip: string
  /** Put together from separate requests by time, because the log has no session ID for them. */
  inferred: boolean
  service: ServiceRef
  user: string
  score: number
  driver: SessionDriver
  sophistication: SessionSkill
  techniques: string[]
  /** It passed the reasoning gate strongly. */
  gate?: boolean
}
/** What a badge needs to know about a session. */
export type Estimates = Pick<SessionRow, "driver" | "sophistication">

/** Technique IDs sent per row. */
export const MAX_ROW_TECHNIQUES = 50

export interface FacetItem {
  id: string
  /** From the bundled data; "" when the ID is not in it. */
  name: string
  /** The sessions choosing it would leave. */
  count: number
  /** For a technique: the revoked IDs the analyses gave for it. */
  revoked?: string[]
}

/** Answer of /api/threads/techniques: what the ATT&CK filter offers. */
export interface TechniqueFacets {
  source: "log" | "demo"
  /** Sessions the other filters select, and how many of them have an analysis. */
  sessions: number
  analysed: number
  /** In matrix order. */
  tactics: FacetItem[]
  /** Most sessions first. */
  techniques: FacetItem[]
}

/** Answer of /api/threads/drivers: the sessions choosing each driver would leave. */
export interface DriverCounts {
  source: "log" | "demo"
  counts: Record<DriverId, number>
}

/** A session that a language model may have driven (see lib/threads/automation). */
export interface AutomatedSession extends Pick<SessionRow, "id" | "ip" | "service" | "start" | "end" | "commands" | "inferred" | "driver" | "sophistication"> {
  automation: Automation & { confidence: Level }
}

/** Answer of /api/threads/automation. */
export interface AutomatedSessions {
  source: "log" | "demo"
  /** Sessions the filters select. */
  sessions: number
  /** How many of them are likely enough to list, also per confidence. */
  total: number
  levels: Record<Level, number>
  /** gideon itself names the driver of this many. */
  reported: number
  /** This many passed the reasoning gate strongly, listed here or not. */
  gate: number
  /** Highest confidence first, at most MAX_AUTOMATED. */
  items: AutomatedSession[]
}
export const MAX_AUTOMATED = 100

/** With Loki there is no thread index. */
export interface ThreadsOff {
  unavailable: "loki"
}
export const isOff = (v: object): v is ThreadsOff => "unavailable" in v

export interface ThreadPage<T> {
  source: "log" | "demo"
  /** Minutes without a request after which an inferred session ends. */
  gapMinutes: number
  total: number
  items: T[]
  nextCursor: string | null
}

/** Where a session showed a stage first, and how often. */
export interface Mark {
  stage: Stage
  /** Epoch ms. */
  at: number
  n: number
  /** The rule that recognised it (see RULES). */
  rule: string
}

/** One bar of a lane: a session, or several short ones too close together to draw apart. */
export interface LaneItem {
  /** Set for a single session. */
  id?: string
  sessions: number
  start: number
  end: number
  events: number
  mask: number
  /** Overlapping sessions of a lane are drawn below each other. */
  track: number
  /** For a single session. */
  marks?: Mark[]
}

export interface Lane {
  service: ServiceRef
  sessions: number
  tracks: number
  items: LaneItem[]
}

/** A login session and the shell session that followed it. Two sessions, never merged. */
export interface LoginLink {
  service: ServiceRef
  user: string
  /** `at`: when the login ended, epoch ms. */
  login: { id: string; at: number }
  /** `at`: when the shell started. */
  shell: { id: string; at: number; driver?: SessionDriver }
}

export interface Thread {
  source: "log" | "demo"
  gapMinutes: number
  ip: string
  geo: GeoInfo | null
  /** Null when nothing matches. */
  totals: Totals | null
  score: number
  serviceList: ServiceRef[]
  /** gideon's raw `Enrichment` of the IP; read it with enrichmentOf. */
  enrichment: unknown
  /** The part of the time axis the lanes show. */
  from: number
  to: number
  lanes: Lane[]
  /** Services beyond the ones in `lanes`. */
  moreLanes: number
  /** Logins and the shells they led to between `from` and `to`, newest first. */
  links: LoginLink[]
  /** Links beyond the ones in `links`. */
  moreLinks: number
  /** Events over the whole thread, for the overview strip. */
  histogram: { start: number; bucket: number; counts: number[] } | null
}

export interface Step {
  event: GideonEvent
  /** The session it belongs to; "" when that is no longer in the log. */
  session: string
  stages: Stage[]
  /** The rules that recognised them. */
  rules: string[]
}

/** A value this attacker shares with other source IPs. Never enough to call them the same. */
export interface SharedValue {
  kind: "userAgent" | "client" | "credential"
  value: string
  /** How many other IPs used it. */
  ips: number
  /** Some of them. */
  sample: string[]
}

// ---- Sorting ----

const COUNTS = {
  score: "number", driver: "number", confidence: "number", sophistication: "number", stage: "number", services: "number", events: "number", commands: "number", credentials: "number", uploads: "number",
  canaries: "number", baitReads: "number", duration: "number", first: "time", last: "time", ip: "ip",
} as const satisfies Record<string, SortType>
export const ATTACKER_SORT_TYPES = { ...COUNTS, sessions: "number" } as const satisfies Record<string, SortType>
export const SESSION_SORT_TYPES = { ...COUNTS, service: "text" } as const satisfies Record<string, SortType>
export type AttackerSortKey = keyof typeof ATTACKER_SORT_TYPES
export type SessionSortKey = keyof typeof SESSION_SORT_TYPES
export const THREAD_DEFAULT_SORT: Sort = { key: "score", dir: "desc" }

// ---- Query ----

export type ThreadView = "attackers" | "sessions"
export const THREAD_RANGES = ["1h", "24h", "7d", "30d", "all"] as const
export type ThreadRange = (typeof THREAD_RANGES)[number]

export interface ThreadFilter {
  range: ThreadRange
  /** Epoch ms: only sessions that overlap this. */
  from?: number
  to?: number
  ip?: string
  /** Protocol kind. */
  protocol?: string
  service?: string
  /** At least this far. */
  stage?: Stage
  upload: boolean
  canary: boolean
  /** Sessions with a strong pass of the reasoning gate. */
  gate?: boolean
  /** Sessions whose analysis names a technique of any of these tactics (IDs). */
  tactics?: string[]
  /** … and any of these techniques, or a sub-technique of one. */
  techniques?: string[]
  /** Sessions with any of these drivers. */
  drivers?: DriverId[]
  /** Sessions whose driver is named with at least this confidence, 1 to 100 percent. */
  confidence?: number
  q?: string
}

const clip = (v: string | null, max: number) => (v ? v.slice(0, max) : undefined)

/** In the order of DRIVER_IDS, so the same choice is always the same filter. */
function parseDrivers(v: string | null): DriverId[] | undefined {
  const chosen = new Set(v?.split(",", 20))
  const ids = DRIVER_IDS.filter((d) => chosen.has(d))
  return ids.length ? ids : undefined
}

export function parseThreadFilter(sp: URLSearchParams): ThreadFilter {
  const range = sp.get("range") as ThreadRange
  const time = (k: string) => {
    const n = Number(sp.get(k))
    return Number.isFinite(n) && n > 0 ? n : undefined
  }
  const stage = sp.get("stage")
  const confidence = Math.round(Number(sp.get("confidence")))
  const protocol = clip(sp.get("protocol"), 32)?.toUpperCase()
  return {
    range: THREAD_RANGES.includes(range) ? range : "7d",
    from: time("from"),
    to: time("to"),
    ip: clip(sp.get("ip")?.trim() ?? null, 128),
    protocol: protocol === "ALL" ? undefined : protocol,
    service: clip(sp.get("service"), 2000),
    stage: isStage(stage) && ATTACK_STAGES.includes(stage) ? stage : undefined,
    upload: sp.get("upload") === "1",
    canary: sp.get("canary") === "1",
    gate: sp.get("gate") === "1" || undefined,
    tactics: parseIds(sp.get("tactic"), isTacticId),
    techniques: parseIds(sp.get("technique"), isTechniqueId),
    drivers: parseDrivers(sp.get("driver")),
    confidence: confidence >= 1 && confidence <= 100 ? confidence : undefined,
    q: normalizeQuery(sp.get("q")) || undefined,
  }
}

/** The parameters parseThreadFilter reads `f` back from. */
export function threadParams(f: ThreadFilter): URLSearchParams {
  const sp = new URLSearchParams({ range: f.range })
  for (const k of ["from", "to", "ip", "protocol", "service", "stage", "confidence", "q"] as const) if (f[k]) sp.set(k, linkForm(String(f[k])))
  if (f.upload) sp.set("upload", "1")
  if (f.canary) sp.set("canary", "1")
  if (f.gate) sp.set("gate", "1")
  if (f.tactics?.length) sp.set("tactic", f.tactics.join(","))
  if (f.techniques?.length) sp.set("technique", f.techniques.join(","))
  if (f.drivers?.length) sp.set("driver", f.drivers.join(","))
  return sp
}

export const parseThreadView =(sp: URLSearchParams): ThreadView => (sp.get("view") === "sessions" ? "sessions" : "attackers")

export const parseThreadSort = (sp: URLSearchParams, view: ThreadView): Sort =>
  parseSort(view === "sessions" ? SESSION_SORT_TYPES : ATTACKER_SORT_TYPES, sp.get("sort"), sp.get("dir")) ?? THREAD_DEFAULT_SORT

/** A link to one attacker's thread, over all time (values are encoded, never interpreted; masks as in lib/mask-ref). */
export const threadHref = (ip: string) => `/sessions?${new URLSearchParams({ ip: linkForm(ip), range: "all" })}`
/** The attackers whose thread has this value, e.g. a file hash. */
export const threadSearchHref = (q: string) => `/sessions?${new URLSearchParams({ range: "all", q: linkForm(q) })}`

// ---- Session IDs ----

const MAX_SESSION_ID = 128
const SESSION_ID = /^[\w.:+/=-]+$/
/**
 * The event's SessionID, or "" when it has none that can be used. For HTTP and MCP the
 * client sends it, so anything long or odd is ignored rather than cut: two cut values
 * could become the same.
 */
export const sessionIdOf = ({ SessionID: v }: Pick<GideonEvent, "SessionID">): string =>
  typeof v === "string" && v.length <= MAX_SESSION_ID && SESSION_ID.test(v) ? v : ""

// ---- Inferred sessions ----

const INFERRED = "~"
/**
 * The ID of a session whose events have no common `ID` names one of them and the IP. It is
 * looked up as "the session with this event", so a link keeps working when the session
 * grows, and never holds a SessionID the client chose.
 */
export const inferredId = (e: Pick<GideonEvent, "ID" | "DateTime">, ip: string) => `${INFERRED}${e.ID || `@${e.DateTime}`}${INFERRED}${ip}`
export const isInferredId = (id: string) => id.startsWith(INFERRED)
export function parseInferredId(id: string): { event: string; ip: string } | null {
  const cut = id.lastIndexOf(INFERRED)
  return isInferredId(id) && cut > 1 ? { event: id.slice(1, cut), ip: id.slice(cut + 1) } : null
}
