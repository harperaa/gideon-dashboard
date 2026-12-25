// Attacker threads: every event of a source IP grouped into sessions, in time order across
// all services. Log-file source only.
//
// The index is kept from one events array to the next (see ./events): when the log grows,
// only the sessions with new or evicted events are touched. It holds references to the
// parsed events plus counters, never copies, and goes when the events go.
//
// Sessions:
//   SSH, TELNET, FTP, TCP   the logged ID, the same for a whole connection
//   HTTP, MCP, no ID        inferred: requests of one IP to one service, until none came for
//                           GAP_MS (every request has an ID of its own)
//
// Updates are synchronous, so concurrent requests can't run two of them: the first one
// after a change brings the index up to date and the others find it done.
import { ARTIFACT_ANALYSIS_MSG, DETONATION_ANALYSIS_MSG, ENRICHMENT_MSG, SESSION_ANALYSIS_MSG, analysisOf, enrichmentOf, isAnnotation } from "@/lib/analysis"
import { artifactOf, readArtifact } from "@/lib/artifacts"
import { baitTemplateOf } from "@/lib/bait/types"
import { canaryOf } from "@/lib/canary"
import { isCommand, isCredential } from "@/lib/event-facts"
import { kindOf } from "@/lib/protocols"
import { searchMatcher } from "@/lib/search"
import { sortRows, type Sort, type SortValue } from "@/lib/sort"
import { interest, type Totals } from "@/lib/threads/score"
import {
  ATTACKER_RULES, baseProtocol, classifyEvent, ENUM_PATHS, eventRules, isUpload, SCAN_WINDOW, SESSION_RULES, sessionStages, stageBit, stageRank, stagesIn, STAGES,
  SWEEP_PATHS, SWEEP_WINDOW, type Rule, type SessionFacts, type Stage,
} from "@/lib/threads/stages"
import {
  ATTACKER_SORT_TYPES, inferredId, parseInferredId, SESSION_SORT_TYPES, type AttackerRow, type LaneItem, type Mark, type ServiceRef, type SessionRow, type SharedValue,
  type Step, type Thread, type ThreadFilter, type ThreadPage,
} from "@/lib/threads/types"
import type { GideonEvent } from "@/lib/types"
import { derivedFromEvents, loadEvents } from "./events"
import { loadGeo } from "./geo"
import { searchGeoIps } from "./query"
import { RANGES } from "./stats"

const DEFAULT_GAP = 30
const rawGap = Number(process.env.DASHBOARD_SESSION_GAP_MINUTES)
/** Minutes without a request that end an inferred session: 1 minute to 1 day. */
export const GAP_MINUTES = Number.isFinite(rawGap) && rawGap >= 1 && rawGap <= 1440 ? rawGap : DEFAULT_GAP
const GAP_MS = GAP_MINUTES * 60_000

const REAL_IDS = new Set(["SSH", "TELNET", "FTP", "TCP"])
const inferred = (e: GideonEvent) => !e.ID || !REAL_IDS.has(baseProtocol(e))
const timeOf = (e: GideonEvent) => Date.parse(e.DateTime) || 0

// ---- Counting the events of a session ----

/** Different HTTP paths, only as many as the rules ask for. */
interface Paths {
  all: Set<string>
  /** Last time per path within SWEEP_WINDOW, oldest first. */
  recent: Map<string, number>
  burst: number
}
interface Tally {
  start: number
  end: number
  events: number
  inputs: number
  commands: number
  credentials: number
  uploads: number
  canaries: number
  baitReads: number
  /** Stages shown by single events. */
  eventMask: number
  paths: Paths | null
}
const newTally = (): Tally => ({ start: 0, end: 0, events: 0, inputs: 0, commands: 0, credentials: 0, uploads: 0, canaries: 0, baitReads: 0, eventMask: 0, paths: null })

function countPath(c: Tally, uri: string, at: number) {
  const p = (c.paths ??= { all: new Set(), recent: new Map(), burst: 0 })
  const query = uri.indexOf("?")
  const path = query < 0 ? uri : uri.slice(0, query)
  if (p.all.size < ENUM_PATHS) p.all.add(path)
  if (p.burst >= SWEEP_PATHS) return
  p.recent.delete(path)
  p.recent.set(path, at)
  for (const [k, seen] of p.recent) {
    if (at - seen <= SWEEP_WINDOW) break
    p.recent.delete(k)
  }
  p.burst = Math.max(p.burst, p.recent.size)
  if (p.burst >= SWEEP_PATHS) p.recent.clear()
}

/** Adds the next event of a session (oldest first). */
function count(c: Tally, e: GideonEvent, at: number, mask: number) {
  if (!c.start || at < c.start) c.start = at
  if (at > c.end) c.end = at
  c.eventMask |= mask
  if (isAnnotation(e)) {
    if (canaryOf(e)) c.canaries++
    return
  }
  c.events++
  if (isCommand(e)) c.commands++
  if (e.Command || artifactOf(e)) c.inputs++
  if (isCredential(e)) c.credentials++
  if (isUpload(e)) c.uploads++
  if (baitTemplateOf(e)) c.baitReads++
  if (e.RequestURI && baseProtocol(e) === "HTTP") countPath(c, e.RequestURI, at)
}

const factsOf = (c: Tally, protocol: string): SessionFacts => ({ protocol, events: c.events, inputs: c.inputs, paths: c.paths?.all.size ?? 0, burst: c.paths?.burst ?? 0 })

// ---- The index ----

interface Session extends Tally {
  attacker: Attacker
  /** The logged ID; "" when inferred. */
  id: string
  service: string
  protocol: string
  /** Oldest first: the client's events and the canary uses among them. */
  log: GideonEvent[]
  /** Analyses of the session or its requests. */
  verdicts: GideonEvent[] | null
  /** It, or a file captured in it, was analysed. */
  judged: boolean
  /** One of several services this IP connected to at once. */
  scanning: boolean
  mask: number
  /** Built when first shown. */
  marks: Mark[] | null
  dead: boolean
}
interface Attacker {
  ip: string
  sessions: Session[]
  /** Inferred sessions per service, in time order. */
  lanes: Map<string, Session[]>
  totals: Totals
}

export interface ThreadIndex {
  events: GideonEvent[]
  attackers: Map<string, Attacker>
  /** By logged ID; an ID that another IP also used is under `ip\0ID`. */
  byId: Map<string, Session>
  /** Where each session analysis went. */
  attached: Map<GideonEvent, Session[]>
  /** Analyses of captured files, by SHA256. */
  files: Map<string, GideonEvent[]>
  enrichment: Map<string, GideonEvent>
  /** Filtered and sorted lists, until the next change. */
  views: Map<string, { at: number; value: unknown }>
  rebuilds: number
  updates: number
}

const newIndex = (): ThreadIndex => ({
  events: [], attackers: new Map(), byId: new Map(), attached: new Map(), files: new Map(), enrichment: new Map(), views: new Map(), rebuilds: 0, updates: 0,
})

/** What changed between two snapshots, both newest first with unchanged events the same objects. */
export function diffEvents(prev: GideonEvent[], next: GideonEvent[]): { added: GideonEvent[]; removed: Set<GideonEvent> } {
  const added: GideonEvent[] = []
  const removed = new Set<GideonEvent>()
  let i = 0
  let j = 0
  while (i < next.length || j < prev.length) {
    if (next[i] === prev[j]) {
      i++
      j++
    } else if (j >= prev.length || (i < next.length && next[i].DateTime > prev[j].DateTime)) added.push(next[i++])
    else if (i >= next.length || next[i].DateTime < prev[j].DateTime) removed.add(prev[j++])
    else {
      // The same second: compare what is left of it on both sides.
      const at = next[i].DateTime
      const was = prev[j].DateTime
      const old = new Set<GideonEvent>()
      do old.add(prev[j++])
      while (j < prev.length && prev[j].DateTime === was)
      do if (!old.delete(next[i])) added.push(next[i])
      while (++i < next.length && next[i].DateTime === at)
      for (const e of old) removed.add(e)
    }
  }
  return { added, removed }
}

const laneKey = (e: GideonEvent) => `${baseProtocol(e)}\0${e.Description ?? ""}`

function findById(idx: ThreadIndex, ip: string, id: string): Session | undefined {
  const s = idx.byId.get(id)
  return s?.attacker.ip === ip ? s : idx.byId.get(`${ip}\0${id}`)
}

/** One update of the index: collects what it touches, then recounts only that. */
class Update {
  private sessions = new Set<Session>()
  private attackers = new Set<Attacker>()
  private verdicts: GideonEvent[] = []
  private requestIds = new Map<Attacker, Map<string, Session>>()
  /** Hashes whose analyses changed. */
  private files = new Set<string>()

  constructor(private idx: ThreadIndex) {}

  run(added: GideonEvent[], removed: Set<GideonEvent>) {
    if (removed.size) this.remove(removed)
    for (let i = added.length - 1; i >= 0; i--) this.add(added[i])
    for (const e of this.verdicts) this.attach(e)
    if (this.files.size) this.touchCaptures()
    for (const s of this.sessions) {
      if (s.dead) continue
      s.mask = s.eventMask | sessionStages(factsOf(s, s.protocol))
      s.judged = !!s.verdicts?.length || fileVerdicts(this.idx, s).length > 0
      s.marks = null
    }
    for (const a of this.attackers) this.finish(a)
  }

  private touchCaptures() {
    for (const a of this.idx.attackers.values()) for (const s of a.sessions) {
      if (!s.dead && s.uploads && s.log.some((e) => this.files.has(artifactOf(e)?.sha256 ?? ""))) this.touch(s)
    }
  }

  private add(e: GideonEvent) {
    if (isAnnotation(e) && !canaryOf(e)) {
      if (e.Msg === ENRICHMENT_MSG) {
        if (e.SourceIp && enrichmentOf(e)) this.idx.enrichment.set(e.SourceIp, e)
      } else if (!analysisOf(e)) return
      else if (e.Msg === SESSION_ANALYSIS_MSG) this.verdicts.push(e)
      else if (e.Msg === ARTIFACT_ANALYSIS_MSG || e.Msg === DETONATION_ANALYSIS_MSG) {
        const sha = readArtifact(e.Artifact)?.sha256
        if (sha) {
          this.idx.files.set(sha, [...(this.idx.files.get(sha) ?? []), e])
          this.files.add(sha)
        }
      }
      return
    }
    if (!e.SourceIp) return // e.g. an operator's upload
    let a = this.idx.attackers.get(e.SourceIp)
    if (!a) {
      a = { ip: e.SourceIp, sessions: [], lanes: new Map(), totals: sum([]) }
      this.idx.attackers.set(e.SourceIp, a)
    }
    if (inferred(e)) this.addToLane(a, laneKey(e), e)
    else this.insert(findById(this.idx, a.ip, e.ID) ?? this.open(a, e, e.ID), e)
  }

  private open(a: Attacker, e: GideonEvent, id: string): Session {
    const s: Session = {
      ...newTally(), attacker: a, id, service: e.Description ?? "", protocol: baseProtocol(e), log: [], verdicts: null, judged: false, scanning: false, mask: 0, marks: null, dead: false,
    }
    a.sessions.push(s)
    if (id) this.idx.byId.set(this.idx.byId.has(id) ? `${a.ip}\0${id}` : id, s)
    return s
  }

  private insert(s: Session, e: GideonEvent) {
    const at = timeOf(e)
    if (at >= s.end) {
      s.log.push(e)
      count(s, e, at, classifyEvent(e))
      this.touch(s)
    } else this.recount(s, insertByTime(s.log, e))
  }

  private touch(s: Session) {
    this.sessions.add(s)
    this.attackers.add(s.attacker)
  }

  private recount(s: Session, log: GideonEvent[]) {
    Object.assign(s, newTally())
    s.log = log
    s.service = log[0].Description ?? ""
    s.protocol = baseProtocol(log[0])
    for (const e of log) count(s, e, timeOf(e), classifyEvent(e))
    this.touch(s)
  }

  private addToLane(a: Attacker, key: string, e: GideonEvent) {
    let lane = a.lanes.get(key)
    if (!lane) a.lanes.set(key, (lane = []))
    const at = timeOf(e)
    const last = lane.at(-1)
    if (!last || at > last.end + GAP_MS) {
      const s = this.open(a, e, "")
      lane.push(s)
      this.insert(s, e)
    } else if (at >= last.start) this.insert(last, e)
    else {
      // Logged late: inside an older session, or somewhere it can join or split them.
      const hit = lane.find((s) => at >= s.start && at <= s.end)
      if (hit) this.insert(hit, e)
      else this.regroup(a, key, insertByTime(lane.flatMap((s) => s.log), e))
    }
  }

  /** Splits a lane into sessions again. */
  private regroup(a: Attacker, key: string, log: GideonEvent[]) {
    for (const s of a.lanes.get(key) ?? []) {
      if (s.verdicts) this.verdicts.push(...s.verdicts)
      this.kill(s)
    }
    a.lanes.delete(key)
    for (const e of log) this.addToLane(a, key, e)
  }

  private kill(s: Session) {
    s.dead = true
    s.log = [] // an analysis may still point at it
    this.attackers.add(s.attacker)
    for (const k of [s.id, `${s.attacker.ip}\0${s.id}`]) if (s.id && this.idx.byId.get(k) === s) this.idx.byId.delete(k)
  }

  private remove(removed: Set<GideonEvent>) {
    const { idx } = this
    const hit = new Set<Session>()
    for (const e of removed) {
      if (isAnnotation(e) && !canaryOf(e)) {
        if (idx.enrichment.get(e.SourceIp) === e) idx.enrichment.delete(e.SourceIp)
        for (const s of idx.attached.get(e) ?? []) {
          s.verdicts = s.verdicts?.filter((v) => v !== e) ?? null
          this.touch(s)
        }
        idx.attached.delete(e)
        const sha = readArtifact(e.Artifact)?.sha256
        const left = sha ? idx.files.get(sha)?.filter((v) => v !== e) : undefined
        if (sha && left) {
          if (left.length) idx.files.set(sha, left)
          else idx.files.delete(sha)
          this.files.add(sha)
        }
        continue
      }
      const a = idx.attackers.get(e.SourceIp)
      if (!a) continue
      const at = timeOf(e)
      const s = inferred(e) ? a.lanes.get(laneKey(e))?.find((x) => at >= x.start && at <= x.end) : findById(idx, a.ip, e.ID)
      if (s) hit.add(s)
    }
    const split = new Map<string, Attacker>()
    for (const s of hit) {
      const log = s.log.filter((e) => !removed.has(e))
      const key = s.id ? "" : laneKey(s.log[0])
      if (!log.length) {
        this.kill(s)
        if (!s.id) this.dropFromLane(s, key)
      } else {
        this.recount(s, log)
        if (!s.id && log.some((e, i) => i > 0 && timeOf(e) - timeOf(log[i - 1]) > GAP_MS)) split.set(key + `\0${s.attacker.ip}`, s.attacker)
      }
    }
    for (const [k, a] of split) {
      const key = k.slice(0, -a.ip.length - 1)
      this.regroup(a, key, (a.lanes.get(key) ?? []).flatMap((s) => s.log))
    }
  }

  private dropFromLane(s: Session, key: string) {
    const left = s.attacker.lanes.get(key)?.filter((x) => x !== s) ?? []
    if (left.length) s.attacker.lanes.set(key, left)
    else s.attacker.lanes.delete(key)
  }

  /** Joins an analysis to the sessions it is about, by the ID of the session or a request in it. */
  private attach(e: GideonEvent) {
    const a = this.idx.attackers.get(e.SourceIp)
    const to = new Set<Session>()
    for (const id of [e.ID, ...(analysisOf(e)?.relatedIds ?? [])]) {
      const s = id ? (findById(this.idx, e.SourceIp, id) ?? (a && this.requests(a).get(id)) ?? this.idx.byId.get(id)) : undefined
      if (s && !s.dead) to.add(s)
    }
    for (const s of to) {
      if (s.verdicts?.includes(e)) continue
      s.verdicts = [...(s.verdicts ?? []), e]
      this.touch(s)
    }
    if (to.size) this.idx.attached.set(e, [...to])
  }

  /** Inferred session per request ID; made once per update, and only for IPs with an analysis. */
  private requests(a: Attacker) {
    let ids = this.requestIds.get(a)
    if (!ids) {
      ids = new Map()
      for (const lane of a.lanes.values()) for (const s of lane) for (const e of s.log) if (e.ID) ids.set(e.ID, s)
      this.requestIds.set(a, ids)
    }
    return ids
  }

  private finish(a: Attacker) {
    a.sessions = a.sessions.filter((s) => !s.dead)
    if (!a.sessions.length) {
      this.idx.attackers.delete(a.ip)
      return
    }
    if (a.sessions.some((s, i) => i > 0 && s.start < a.sessions[i - 1].start)) a.sessions.sort((x, y) => x.start - y.start)
    markScans(a.sessions)
    a.totals = sum(a.sessions)
  }
}

function insertByTime(log: GideonEvent[], e: GideonEvent): GideonEvent[] {
  const at = timeOf(e)
  let i = log.length
  while (i > 0 && timeOf(log[i - 1]) > at) i--
  return [...log.slice(0, i), e, ...log.slice(i)]
}

const serviceKey = (s: Session) => `${s.protocol}\0${s.service}`

/** Marks the sessions that make up a scan across services; `sessions` in time order. */
function markScans(sessions: Session[]) {
  const inWindow = new Map<string, number>()
  const scanning = new Set<Session>()
  let from = 0
  let marked = 0
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i]
    inWindow.set(serviceKey(s), (inWindow.get(serviceKey(s)) ?? 0) + 1)
    while (s.start - sessions[from].start > SCAN_WINDOW) {
      const k = serviceKey(sessions[from++])
      const n = inWindow.get(k)! - 1
      if (n) inWindow.set(k, n)
      else inWindow.delete(k)
    }
    if (ATTACKER_RULES.some((r) => r.test({ services: inWindow.size }))) {
      for (marked = Math.max(marked, from); marked <= i; marked++) scanning.add(sessions[marked])
    }
  }
  for (const s of sessions) {
    if (s.scanning !== scanning.has(s)) s.marks = null
    s.scanning = scanning.has(s)
  }
}
const SCAN_MASK = ATTACKER_RULES.reduce((m, r) => m | stageBit(r.stage), 0)
const maskOf = (s: Session) => s.mask | (s.scanning ? SCAN_MASK : 0) | (s.judged ? stageBit("verdict") : 0)

/** Totals over sessions of one attacker. */
function sum(sessions: readonly Session[]): Totals {
  const t: Totals = { sessions: sessions.length, services: 0, events: 0, commands: 0, credentials: 0, uploads: 0, canaries: 0, baitReads: 0, start: 0, end: 0, mask: 0 }
  const services = new Set<string>()
  for (const s of sessions) {
    services.add(serviceKey(s))
    t.events += s.events
    t.commands += s.commands
    t.credentials += s.credentials
    t.uploads += s.uploads
    t.canaries += s.canaries
    t.baitReads += s.baitReads
    if (!t.start || s.start < t.start) t.start = s.start
    if (s.end > t.end) t.end = s.end
    t.mask |= maskOf(s)
  }
  t.services = services.size
  return t
}

const INDEX = "threads"

/** Brings the index up to date with `events`. */
function indexFor(events: GideonEvent[]): ThreadIndex {
  let idx = derivedFromEvents.get(INDEX) as ThreadIndex | undefined
  if (idx?.events === events) return idx
  let change = idx && diffEvents(idx.events, events)
  if (!idx || !change || change.removed.size * 2 > idx.events.length) {
    // The first time, or nearly everything is new.
    const { rebuilds, updates } = idx ?? { rebuilds: 0, updates: 0 }
    idx = { ...newIndex(), rebuilds: rebuilds + 1, updates }
    change = { added: events, removed: new Set() }
  } else idx.updates++
  derivedFromEvents.delete(INDEX) // an update that fails half way is not kept
  idx.views.clear()
  new Update(idx).run(change.added, change.removed)
  idx.events = events
  derivedFromEvents.set(INDEX, idx)
  return idx
}

export async function loadThreads(): Promise<{ idx: ThreadIndex; source: "log" | "demo" }> {
  const { events, source } = await loadEvents()
  return { idx: indexFor(events), source }
}

// ---- Views ----

/** Ranges are relative to now, so a list is also made again after a while. */
const VIEW_TTL = 15_000
const MAX_VIEWS = 6

function view<T>(idx: ThreadIndex, key: string, make: () => T): T {
  const now = Date.now()
  const hit = idx.views.get(key)
  if (hit && now - hit.at < VIEW_TTL) return hit.value as T
  const value = make()
  idx.views.delete(key)
  idx.views.set(key, { at: now, value })
  while (idx.views.size > MAX_VIEWS) idx.views.delete(idx.views.keys().next().value!)
  return value
}

const kindOfSession = (s: Session) => kindOf(s.log[0])
const serviceRef = (s: Session): ServiceRef => ({ name: s.service, kind: kindOfSession(s) })

type Match = { attacker: Attacker; sessions: Session[]; totals: Totals }

/** The sessions `f` selects, per attacker, and totals over just those. */
function select(idx: ThreadIndex, f: ThreadFilter, qIps: ReadonlySet<string> | null): Match[] {
  const now = Date.now()
  const since = Math.max(f.range === "all" ? 0 : now - RANGES[f.range].ms, f.from ?? 0)
  const until = f.to ?? Infinity
  const search = f.q ? searchMatcher(f.q, qIps) : null
  const checks: ((s: Session) => boolean)[] = []
  if (since > 0 || until < Infinity) checks.push((s) => s.end >= since && s.start < until)
  if (f.protocol) checks.push((s) => kindOfSession(s) === f.protocol)
  if (f.service) checks.push((s) => s.service === f.service)
  if (search) checks.push((s) => s.log.some(search) || !!s.verdicts?.some(search))
  const one = f.ip ? idx.attackers.get(f.ip) : undefined
  const out: Match[] = []
  for (const a of f.ip ? (one ? [one] : []) : idx.attackers.values()) {
    const sessions = checks.length ? a.sessions.filter((s) => checks.every((c) => c(s))) : a.sessions
    if (sessions.length) out.push({ attacker: a, sessions, totals: sessions === a.sessions ? a.totals : sum(sessions) })
  }
  return out
}

/** The filters on how far a row got. */
const reached = (f: ThreadFilter) => {
  const rank = f.stage ? STAGES.indexOf(f.stage) : 0
  return (mask: number) => stageRank(mask) >= rank && (!f.upload || !!(mask & stageBit("upload"))) && (!f.canary || !!(mask & stageBit("canary")))
}

const sessionTotals = (s: Session): Totals => ({
  sessions: 1, services: 1, events: s.events, commands: s.commands, credentials: s.credentials, uploads: s.uploads, canaries: s.canaries, baitReads: s.baitReads,
  start: s.start, end: s.end, mask: maskOf(s),
})

function sortValue(key: string, t: Totals, score: number, ip: string, service = ""): SortValue {
  switch (key) {
    case "score":
      return score
    case "stage":
      return stageRank(t.mask)
    case "duration":
      return t.end - t.start
    case "first":
      return t.start
    case "last":
      return t.end
    case "ip":
      return ip
    case "service":
      return service
    default:
      return t[key as "events"]
  }
}

function serviceList(sessions: readonly Session[], max: number): ServiceRef[] {
  const seen = new Map<string, ServiceRef>()
  for (const s of sessions) {
    if (!seen.has(serviceKey(s))) seen.set(serviceKey(s), serviceRef(s))
    if (seen.size >= max) break
  }
  return [...seen.values()]
}

type PageOptions = { sort: Sort; cursor?: string | null; limit: number }
function pageOf<T, R>(rows: T[], { cursor, limit }: Pick<PageOptions, "cursor" | "limit">, make: (row: T) => R) {
  const offset = Math.max(0, Math.floor(Number(cursor ?? 0)) || 0)
  return { total: rows.length, items: rows.slice(offset, offset + limit).map(make), nextCursor: offset + limit < rows.length ? String(offset + limit) : null }
}

export async function listAttackers(f: ThreadFilter, o: PageOptions): Promise<ThreadPage<AttackerRow>> {
  const [{ idx, source }, geo, qIps] = await Promise.all([loadThreads(), loadGeo(), searchGeoIps(f.q)])
  const rows = view(idx, `a\0${JSON.stringify([f, o.sort])}`, () => {
    const ok = reached(f)
    const all = select(idx, f, qIps).filter((m) => ok(m.totals.mask)).sort((a, b) => b.totals.end - a.totals.end)
    const { key, dir } = o.sort
    const value = ({ totals: t, attacker }: Match) => sortValue(key, t, key === "score" ? interest(t) : 0, attacker.ip)
    return sortRows(all, value, ATTACKER_SORT_TYPES[key as keyof typeof ATTACKER_SORT_TYPES], dir)
  })
  return {
    source, gapMinutes: GAP_MINUTES,
    ...pageOf(rows, o, ({ attacker: { ip }, sessions, totals }): AttackerRow => ({
      ...totals, ip, geo: geo?.get(ip) ?? null, score: interest(totals), serviceList: serviceList(sessions, 6),
    })),
  }
}

export async function listSessions(f: ThreadFilter, o: PageOptions): Promise<ThreadPage<SessionRow>> {
  const [{ idx, source }, qIps] = await Promise.all([loadThreads(), searchGeoIps(f.q)])
  const rows = view(idx, `s\0${JSON.stringify([f, o.sort])}`, () => {
    const ok = reached(f)
    const all = select(idx, f, qIps).flatMap((m) => m.sessions).filter((s) => ok(maskOf(s)))
    all.sort((a, b) => b.end - a.end)
    const { key, dir } = o.sort
    const value = (s: Session) => {
      const t = sessionTotals(s)
      return sortValue(key, t, key === "score" ? interest(t) : 0, s.attacker.ip, s.service)
    }
    return sortRows(all, value, SESSION_SORT_TYPES[key as keyof typeof SESSION_SORT_TYPES], dir)
  })
  return {
    source, gapMinutes: GAP_MINUTES,
    ...pageOf(rows, o, (s): SessionRow => {
      const t = sessionTotals(s)
      return { ...t, id: idOf(s), ip: s.attacker.ip, inferred: !s.id, service: serviceRef(s), user: s.log.find((e) => e.User)?.User ?? "", score: interest(t) }
    }),
  }
}

const idOf = (s: Session) => s.id || inferredId(s.log[0], s.attacker.ip)

function sessionById(idx: ThreadIndex, ip: string, id: string): Session | undefined {
  const ref = parseInferredId(id)
  if (!ref) return findById(idx, ip, id)
  const a = idx.attackers.get(ref.ip)
  return a?.sessions.find((s) => !s.id && s.log.some((e) => (e.ID ? e.ID === ref.event : `@${e.DateTime}` === ref.event)))
}

/** The events of an inferred session, oldest first, and its analyses; null when it is not in the log (any more). */
export async function inferredSession(id: string): Promise<{ events: readonly GideonEvent[]; analyses: readonly GideonEvent[] } | null> {
  const { idx } = await loadThreads()
  const s = sessionById(idx, "", id)
  return s ? { events: s.log, analyses: s.verdicts ?? [] } : null
}

// ---- One attacker ----

/** Analyses of files captured in a session. */
function fileVerdicts(idx: ThreadIndex, s: Session): GideonEvent[] {
  if (!s.uploads || !idx.files.size) return []
  const shas = new Set(s.log.flatMap((e) => artifactOf(e)?.sha256 ?? []))
  return [...shas].flatMap((sha) => idx.files.get(sha) ?? [])
}

/** First event and count per stage of a session, with the event of each for `onMark`. */
function replay(s: Session, onMark: (rule: Rule, e: GideonEvent) => void) {
  // Session rules are shown where they first held, if they still do at the end.
  const waiting = SESSION_RULES.filter((r) => r.test(factsOf(s, s.protocol)))
  const c = newTally()
  s.log.forEach((e, i) => {
    if (i === 0 && s.scanning) for (const r of ATTACKER_RULES) onMark(r, e)
    count(c, e, timeOf(e), 0)
    const facts = factsOf(c, s.protocol)
    for (let k = waiting.length - 1; k >= 0; k--) if (waiting[k].test(facts)) onMark(waiting.splice(k, 1)[0], e)
    for (const r of eventRules(e)) onMark(r, e)
  })
}

function marksOf(s: Session): Mark[] {
  if (s.marks) return s.marks
  const found = new Map<Stage, Mark>()
  const last: Partial<Record<Stage, GideonEvent>> = {}
  replay(s, (r, e) => {
    const m = found.get(r.stage)
    if (!m) found.set(r.stage, { stage: r.stage, at: timeOf(e), n: 1, rule: r.id })
    else if (last[r.stage] !== e) m.n++
    last[r.stage] = e
  })
  return (s.marks = STAGES.flatMap((k) => found.get(k) ?? []))
}

const MAX_LANES = 24
const MAX_TRACKS = 3
/** Bars closer than this part of the axis are merged (when short) or go on another track. */
const SLOTS = 40

/** At most MAX_TRACKS × SLOTS bars (and a few), however many sessions there are. */
function laneItems(idx: ThreadIndex, sessions: readonly Session[], span: number): { items: LaneItem[]; tracks: number } {
  const slot = span / SLOTS
  const tracks: { item: LaneItem; short: boolean; only: Session | null }[] = []
  const items: { item: LaneItem; only: Session | null }[] = []
  for (const s of sessions) {
    const short = s.end - s.start < slot
    const near = tracks.find((k) => short && k.short && s.start - k.item.end < slot)
    let track = tracks.findIndex((k) => s.start - k.item.end >= slot)
    if (track < 0 && tracks.length < MAX_TRACKS) track = tracks.length
    const into = near ?? (track < 0 ? tracks.reduce((a, b) => (b.item.end < a.item.end ? b : a)) : null)
    if (into) {
      const { item } = into
      item.sessions++
      item.end = Math.max(item.end, s.end)
      item.events += s.events
      item.mask |= maskOf(s)
      into.only = null
      into.short &&= short
      const at = items.find((x) => x.item === item)
      if (at) at.only = null
      continue
    }
    const item: LaneItem = { sessions: 1, start: s.start, end: s.end, events: s.events, mask: maskOf(s), track }
    tracks[track] = { item, short, only: s }
    items.push({ item, only: s })
  }
  for (const { item, only } of items) {
    if (!only) continue
    item.id = idOf(only)
    const verdicts = [...(only.verdicts ?? []), ...fileVerdicts(idx, only)]
    item.marks = marksOf(only)
    if (verdicts.length) item.marks = [...item.marks, { stage: "verdict", at: Math.min(...verdicts.map(timeOf)), n: verdicts.length, rule: "analysed" }]
  }
  return { items: items.map((x) => x.item), tracks: Math.max(1, tracks.length) }
}

const HISTOGRAM_BUCKETS = 120

function histogram(sessions: readonly Session[], start: number, end: number): Thread["histogram"] {
  const bucket = Math.max(1000, Math.ceil((end - start + 1) / HISTOGRAM_BUCKETS))
  const counts = new Array<number>(Math.floor((end - start) / bucket) + 1).fill(0)
  for (const s of sessions) for (const e of s.log) if (!isAnnotation(e)) counts[Math.floor((timeOf(e) - start) / bucket)]++
  return { start, bucket, counts }
}

/** One attacker's thread. `from` / `to` zoom the lanes in; the totals and histogram stay whole. */
export async function attackerThread(f: ThreadFilter & { ip: string }): Promise<Thread> {
  const [{ idx, source }, geo, qIps] = await Promise.all([loadThreads(), loadGeo(), searchGeoIps(f.q)])
  return view(idx, `t\0${JSON.stringify(f)}`, (): Thread => {
    const [m] = select(idx, { ...f, from: undefined, to: undefined }, qIps)
    const base = { source, gapMinutes: GAP_MINUTES, ip: f.ip, geo: geo?.get(f.ip) ?? null, enrichment: idx.enrichment.get(f.ip)?.Enrichment ?? null }
    if (!m) return { ...base, totals: null, score: 0, serviceList: [], from: 0, to: 0, lanes: [], moreLanes: 0, histogram: null }
    // A little room on both sides, and at least a minute.
    const pad = Math.max(30_000, (m.totals.end - m.totals.start) * 0.01)
    const from = Math.max(f.from ?? 0, m.totals.start - pad)
    const to = Math.max(from + 1000, Math.min(f.to ?? Infinity, m.totals.end + pad))
    const byService = new Map<string, Session[]>()
    for (const s of m.sessions) {
      const list = byService.get(serviceKey(s))
      if (list) list.push(s)
      else byService.set(serviceKey(s), [s])
    }
    // Lanes keep the order of first contact while zooming, so none of them move.
    const lanes = [...byService.values()].slice(0, MAX_LANES).map((all) => {
      const shown = all.filter((s) => s.end >= from && s.start <= to)
      return { service: serviceRef(all[0]), sessions: shown.length, ...laneItems(idx, shown, to - from) }
    })
    return {
      ...base, totals: m.totals, score: interest(m.totals), serviceList: serviceList(m.sessions, MAX_LANES), from, to, lanes,
      moreLanes: Math.max(0, byService.size - MAX_LANES), histogram: histogram(m.sessions, m.totals.start, m.totals.end),
    }
  })
}

/** The events of a thread in time order across services, each with the stages it shows. */
export async function threadSteps(
  f: ThreadFilter & { ip: string }, only: { session?: string; stage?: Stage }, o: Pick<PageOptions, "cursor" | "limit">,
): Promise<ThreadPage<Step>> {
  const [{ idx, source }, qIps] = await Promise.all([loadThreads(), searchGeoIps(f.q)])
  const steps = view(idx, `e\0${JSON.stringify([f, only])}`, () => {
    const from = f.from ?? 0
    const to = f.to ?? Infinity
    const wanted = only.session ? sessionById(idx, f.ip, only.session) : null
    const out: { e: GideonEvent; s: Session; rules: Rule[] }[] = []
    const [m] = select(idx, f, qIps)
    for (const s of m?.sessions ?? []) {
      if (only.session && s !== wanted) continue
      const rules = new Map<GideonEvent, Rule[]>()
      replay(s, (r, e) => {
        const list = rules.get(e)
        if (list) list.push(r)
        else rules.set(e, [r])
      })
      for (const e of s.log) out.push({ e, s, rules: rules.get(e) ?? [] })
      for (const e of new Set([...(s.verdicts ?? []), ...fileVerdicts(idx, s)])) out.push({ e, s, rules: eventRules(e) })
    }
    return out
      .filter(({ e, rules }) => {
        const at = timeOf(e)
        return at >= from && at < to && (!only.stage || rules.some((r) => r.stage === only.stage))
      })
      .sort((a, b) => timeOf(a.e) - timeOf(b.e))
  })
  return {
    source, gapMinutes: GAP_MINUTES,
    ...pageOf(steps, o, ({ e, s, rules }): Step => ({
      event: e, session: idOf(s), stages: stagesIn(rules.reduce((mask, r) => mask | stageBit(r.stage), 0)), rules: rules.map((r) => r.id),
    })),
  }
}

// ---- The same client on other IPs ----

const MAX_VALUES = 200
const MAX_SHARED = 20
const MAX_SAMPLE = 8

/**
 * Values this IP shares with others, rarest first: a hint that they may belong together,
 * never merged. Common ones (a stock client, root/root) are shared by many and come last.
 */
export async function sharedValues(ip: string): Promise<SharedValue[]> {
  const { idx } = await loadThreads()
  const a = idx.attackers.get(ip)
  if (!a) return []
  return view(idx, `r\0${ip}`, () => {
    const kinds = {
      userAgent: (e: GideonEvent) => e.UserAgent,
      client: (e: GideonEvent) => e.Client,
      credential: (e: GideonEvent) => (e.Password && isCredential(e) ? `${e.User}\0${e.Password}` : ""),
    }
    const mine = Object.entries(kinds).map(([kind, read]) => ({ kind: kind as SharedValue["kind"], read, ips: new Map<string, Set<string>>() }))
    for (const s of a.sessions) for (const e of s.log) for (const k of mine) {
      const v = k.read(e)
      if (v && k.ips.size < MAX_VALUES && !k.ips.has(v)) k.ips.set(v, new Set())
    }
    for (const e of idx.events) {
      if (!e.SourceIp || e.SourceIp === ip) continue
      for (const k of mine) {
        const v = k.read(e)
        if (v) k.ips.get(v)?.add(e.SourceIp)
      }
    }
    return mine
      .flatMap((k) => [...k.ips].filter(([, ips]) => ips.size).map(([v, ips]): SharedValue => ({ kind: k.kind, value: v.replace("\0", " / "), ips: ips.size, sample: [...ips].slice(0, MAX_SAMPLE) })))
      .sort((x, y) => x.ips - y.ips)
      .slice(0, MAX_SHARED)
  })
}
