// Attacker threads: every event of a source IP grouped into sessions, in time order across
// all services. Log-file source only.
//
// The index is kept from one events array to the next (see ./events): when the log grows,
// only the sessions with new or evicted events are touched. It holds references to the
// parsed events plus counters, never copies, and goes when the events go.
//
// Sessions, always of one IP and one service:
//   any, with a SessionID   the events that share it (newer logs; see sessionIdOf)
//   SSH, TELNET, FTP, TCP   the logged ID, the same for a whole connection. Their SessionID
//                           equals it, so old and new events of a connection stay together
//   HTTP, MCP, no ID        inferred by time: until no request came for GAP_MS (every
//                           request has an ID of its own)
//
// A login and the shell session after it can be two sessions; loginLinks finds such pairs.
//
// Updates are synchronous, so concurrent requests can't run two of them: the first one
// after a change brings the index up to date and the others find it done.
import { ARTIFACT_ANALYSIS_MSG, DETONATION_ANALYSIS_MSG, ENRICHMENT_MSG, SESSION_ANALYSIS_MSG, analysisOf, enrichmentOf, isAnnotation, isStep, techniquesOf } from "@/lib/analysis"
import { artifactOf, readArtifact } from "@/lib/artifacts"
import { findTactic, findTechnique, tacticOrder } from "@/lib/attack/catalogue"
import { withParent } from "@/lib/attack/ids"
import { baitTemplateOf } from "@/lib/bait/types"
import { canaryOf } from "@/lib/canary"
import { isCommand, isCredential } from "@/lib/event-facts"
import { isStrongEvent, withGates } from "@/lib/gate"
import { clipText } from "@/lib/mask-ref"
import { serviceKindOf } from "@/lib/protocols"
import { searchMatcher } from "@/lib/search"
import { sortRows, type Sort, type SortValue } from "@/lib/sort"
import { automationOf, driverOf, LEVELS, MAX_EXAMPLE, newestOf, spaced, tookPromptBait, type Automation, type Piece, type Signal } from "@/lib/threads/automation"
import { DRIVER_IDS, driverRank, driverWeight, readSophistication, type DriverId, type Level, type SessionDriver, type SessionSkill } from "@/lib/threads/automation-report"
import { interest, type Totals } from "@/lib/threads/score"
import { commandFacts, skillFacts, sophistication } from "@/lib/threads/sophistication"
import {
  ATTACKER_RULES, baseProtocol, classifyEvent, ENUM_PATHS, eventRules, isUpload, SCAN_WINDOW, SESSION_RULES, sessionStages, stageBit, stageRank, stagesIn, STAGES,
  SWEEP_PATHS, SWEEP_WINDOW, type Rule, type SessionFacts, type Stage,
} from "@/lib/threads/stages"
import {
  ATTACKER_SORT_TYPES, inferredId, MAX_AUTOMATED, MAX_ROW_TECHNIQUES, parseInferredId, SESSION_SORT_TYPES, sessionIdOf, type AttackerRow, type AutomatedSessions, type DriverCounts, type Estimates, type LaneItem, type LoginLink, type Mark,
  type ServiceRef, type SessionRow, type SharedValue, type Step, type TechniqueFacets, type Thread, type ThreadFilter, type ThreadPage, type ThreadView,
} from "@/lib/threads/types"
import { isShownStep } from "@/lib/trail"
import type { GideonEvent } from "@/lib/types"
import { maskedPart } from "./always-mask"
import { newReserve, type Reserve } from "./mask-encoded"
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
/** What the events of a session have in common, within one IP and service; "" when only time tells. */
const groupId = (e: GideonEvent): string => sessionIdOf(e) || (REAL_IDS.has(baseProtocol(e)) && e.ID) || ""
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
  /** It has a login attempt; it was opened or got a command. For loginLinks. */
  login: boolean
  opened: boolean
}
const newTally = (): Tally => ({
  start: 0, end: 0, events: 0, inputs: 0, commands: 0, credentials: 0, uploads: 0, canaries: 0, baitReads: 0, eventMask: 0, paths: null, login: false, opened: false,
})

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
  if (e.Status === "Start" || e.Command) c.opened = true
  else if (e.Status !== "End" && isCredential(e)) c.login = true
  if (isUpload(e)) c.uploads++
  if (baitTemplateOf(e)) c.baitReads++
  if (e.RequestURI && baseProtocol(e) === "HTTP") countPath(c, e.RequestURI, at)
}

const factsOf = (c: Tally, protocol: string): SessionFacts => ({ protocol, events: c.events, inputs: c.inputs, paths: c.paths?.all.size ?? 0, burst: c.paths?.burst ?? 0 })

// ---- The index ----

interface Session extends Tally {
  attacker: Attacker
  /** See groupId; "" when inferred by time. */
  id: string
  service: string
  protocol: string
  /** Oldest first: the client's events and the canary uses among them. */
  log: GideonEvent[]
  /** Analyses of the session or its requests. */
  verdicts: GideonEvent[] | null
  /** Steps of the reasoning gate, the tool chain and the credential trail, oldest first. Never in `log`: they are only shown, not counted. */
  gates: GideonEvent[] | null
  /** One of them is a strong pass. */
  strong: boolean
  /** It, or a file captured in it, was analysed. */
  judged: boolean
  /** Valid technique IDs those analyses name. */
  techniques: string[] | null
  /** Which of ATTACKER_RULES it is part of, a bit each. */
  scans: number
  mask: number
  /** Built when first shown. */
  marks: Mark[] | null
  /** Set when first asked for; null: no signs. */
  automation?: Automation<Piece> | null
  /** Set when first asked for: one IP can have tens of thousands of sessions, and a list row reads them all. */
  driver?: SessionDriver
  skill?: SessionSkill
  dead: boolean
}
interface Attacker {
  ip: string
  sessions: Session[]
  /** Sessions with an ID, per service (laneKey), so that no ID can join two services. */
  groups: Map<string, Map<string, Session>>
  /** Sessions inferred by time per service, in time order. */
  lanes: Map<string, Session[]>
  totals: Totals
  /** Such steps whose session is not in the log. */
  strays: GideonEvent[]
}

export interface ThreadIndex {
  events: GideonEvent[]
  attackers: Map<string, Attacker>
  /** By logged ID, only for the protocols in REAL_IDS: gideon makes those, not the client. */
  byId: Map<string, Session[]>
  /** Where each session analysis went. */
  attached: Map<GideonEvent, Session[]>
  /** Analyses of captured files, by SHA256. */
  files: Map<string, GideonEvent[]>
  enrichment: Map<string, GideonEvent>
  /** Such steps by IP, oldest first. */
  gates: Map<string, GideonEvent[]>
  /** Filtered and sorted lists, until the next change. */
  views: Map<string, { at: number; value: unknown }>
  rebuilds: number
  updates: number
}

const newIndex = (): ThreadIndex => ({
  events: [], attackers: new Map(), byId: new Map(), attached: new Map(), files: new Map(), enrichment: new Map(), gates: new Map(), views: new Map(), rebuilds: 0, updates: 0,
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

const keyFor = (protocol: string, service: string) => `${protocol}\0${service}`
const laneKey = (e: GideonEvent) => keyFor(baseProtocol(e), e.Description ?? "")

/**
 * The session with the event's SessionID. A canary used in an MCP message has protocol MCP and
 * nothing else of its request, so it goes to the web session with that ID, if there is one.
 */
function grouped(a: Attacker, e: GideonEvent, id: string): Session | undefined {
  const web = e.Protocol === "MCP" && isAnnotation(e) && a.groups.get(keyFor("HTTP", e.Description ?? ""))?.get(id)
  return web || a.groups.get(laneKey(e))?.get(id)
}

const findById = (idx: ThreadIndex, ip: string, id: string): Session[] => idx.byId.get(id)?.filter((s) => s.attacker.ip === ip) ?? []

/** One update of the index: collects what it touches, then recounts only that. */
class Update {
  private sessions = new Set<Session>()
  private attackers = new Set<Attacker>()
  private verdicts: GideonEvent[] = []
  private requestIds = new Map<Attacker, Map<string, Session>>()
  /** Hashes whose analyses changed. */
  private files = new Set<string>()
  /** IPs whose gate steps changed. */
  private gateIps = new Set<string>()

  constructor(private idx: ThreadIndex) {}

  run(added: GideonEvent[], removed: Set<GideonEvent>) {
    if (removed.size) this.remove(removed)
    for (let i = added.length - 1; i >= 0; i--) this.add(added[i])
    for (const e of this.verdicts) this.attach(e)
    if (this.files.size) this.touchCaptures()
    for (const s of this.sessions) {
      if (s.dead) continue
      s.mask = s.eventMask | sessionStages(factsOf(s, s.protocol))
      const verdicts = [...(s.verdicts ?? []), ...fileVerdicts(this.idx, s)]
      s.judged = verdicts.length > 0
      s.techniques = techniquesOf(verdicts)
      s.marks = null
      s.automation = undefined
      s.driver = undefined
      s.skill = undefined
    }
    for (const ip of this.gateIps) {
      const a = this.idx.attackers.get(ip)
      if (a) this.attackers.add(a)
    }
    for (const a of this.attackers) this.finish(a)
  }

  private touchCaptures() {
    for (const a of this.idx.attackers.values()) for (const s of a.sessions) {
      if (!s.dead && s.uploads && s.log.some((e) => this.files.has(artifactOf(e)?.sha256 ?? ""))) this.touch(s)
    }
  }

  private add(e: GideonEvent) {
    if (isStep(e)) {
      if (!e.SourceIp || !isShownStep(e)) return
      this.idx.gates.set(e.SourceIp, insertByTime(this.idx.gates.get(e.SourceIp) ?? [], e))
      this.gateIps.add(e.SourceIp)
      return
    }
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
      a = { ip: e.SourceIp, sessions: [], groups: new Map(), lanes: new Map(), totals: sum([]), strays: [] }
      this.idx.attackers.set(e.SourceIp, a)
    }
    const id = groupId(e)
    if (!id) this.addToLane(a, laneKey(e), e)
    else {
      let s = grouped(a, e, id)
      if (!s) {
        s = this.open(a, e, id)
        if (s.protocol === "HTTP") this.fetchCanaries(s)
      }
      this.insert(s, e)
    }
  }

  /** Moves what `grouped` would now put into a new web session: a canary can be logged before the message it was in. */
  private fetchCanaries(s: Session) {
    const early = s.attacker.groups.get(keyFor("MCP", s.service))?.get(s.id)
    if (!early?.log.every(isAnnotation)) return
    const { log, verdicts } = early
    this.kill(early)
    if (verdicts) this.verdicts.push(...verdicts)
    for (const e of log) this.insert(s, e)
  }

  private open(a: Attacker, e: GideonEvent, id: string): Session {
    const s: Session = {
      ...newTally(), attacker: a, id, service: e.Description ?? "", protocol: baseProtocol(e), log: [], verdicts: null, gates: null, strong: false, judged: false, techniques: null, scans: 0, mask: 0, marks: null, dead: false,
    }
    a.sessions.push(s)
    if (id) {
      const key = serviceKey(s)
      const group = a.groups.get(key)
      if (group) group.set(id, s)
      else a.groups.set(key, new Map([[id, s]]))
      if (REAL_IDS.has(s.protocol)) {
        const same = this.idx.byId.get(id)
        if (same) same.push(s)
        else this.idx.byId.set(id, [s])
      }
    }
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
    if (!s.id) return
    const { groups } = s.attacker
    const group = groups.get(serviceKey(s))
    group?.delete(s.id)
    if (!group?.size) groups.delete(serviceKey(s))
    const same = this.idx.byId.get(s.id)?.filter((x) => x !== s)
    if (same?.length) this.idx.byId.set(s.id, same)
    else this.idx.byId.delete(s.id)
  }

  private remove(removed: Set<GideonEvent>) {
    const { idx } = this
    const hit = new Set<Session>()
    for (const e of removed) {
      if (isStep(e)) {
        const left = idx.gates.get(e.SourceIp)?.filter((g) => g !== e)
        if (!left) continue
        if (left.length) idx.gates.set(e.SourceIp, left)
        else idx.gates.delete(e.SourceIp)
        this.gateIps.add(e.SourceIp)
        continue
      }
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
      const id = groupId(e)
      const s = id ? grouped(a, e, id) : a.lanes.get(laneKey(e))?.find((x) => at >= x.start && at <= x.end)
      if (s) hit.add(s)
    }
    const split = new Map<string, Attacker>()
    for (const s of hit) {
      const log = s.log.filter((e) => !removed.has(e))
      const key = serviceKey(s)
      if (!log.length) {
        this.kill(s)
        if (!s.id) this.dropFromLane(s, key)
      } else if (s.protocol === "HTTP" && log.every((e) => laneKey(e) !== key)) {
        // Only canaries that had followed a web request here (see grouped).
        if (s.verdicts) this.verdicts.push(...s.verdicts)
        this.kill(s)
        for (const e of log) this.add(e)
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
    const ids = [e.ID, ...(analysisOf(e)?.relatedIds ?? [])]
    for (const id of new Set([...ids, sessionIdOf(e)])) {
      if (!id) continue
      const logged = findById(this.idx, e.SourceIp, id)
      const own = a && !logged.length ? (this.requests(a).get(id) ?? a.groups.get(laneKey(e))?.get(id)) : undefined
      // Only an ID gideon made can point at the session of another IP.
      const other = ids.includes(id) ? (this.idx.byId.get(id) ?? []) : []
      for (const s of logged.length ? logged : own ? [own] : other) if (!s.dead) to.add(s)
    }
    for (const s of to) {
      if (s.verdicts?.includes(e)) continue
      s.verdicts = [...(s.verdicts ?? []), e]
      this.touch(s)
    }
    if (to.size) this.idx.attached.set(e, [...to])
  }

  /** Session per HTTP or MCP request ID; made once per update, and only for IPs with an analysis. */
  private requests(a: Attacker) {
    let ids = this.requestIds.get(a)
    if (!ids) {
      ids = new Map()
      for (const s of a.sessions) if (!s.dead && !(s.id && REAL_IDS.has(s.protocol))) for (const e of s.log) if (e.ID) ids.set(e.ID, s)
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
    this.joinGates(a)
  }

  /** Joins the steps of the reasoning gate to the sessions they belong to; again as a whole, so the order of the log doesn't matter. */
  private joinGates(a: Attacker) {
    for (const s of a.sessions) {
      s.gates = null
      s.strong = false
    }
    a.strays = []
    for (const e of this.idx.gates.get(a.ip) ?? []) {
      const s = this.sessionOfGate(a, e)
      if (!s) {
        a.strays.push(e)
        continue
      }
      ;(s.gates ??= []).push(e)
      s.strong ||= isStrongEvent(e)
    }
  }

  /** By the ID of its request; when that is not in the log, as a request of its own would be. */
  private sessionOfGate(a: Attacker, e: GideonEvent): Session | undefined {
    const byRequest = e.ID ? (this.requests(a).get(e.ID) ?? findById(this.idx, a.ip, e.ID)[0]) : undefined
    if (byRequest) return byRequest
    const id = groupId(e)
    if (id) return a.groups.get(laneKey(e))?.get(id)
    const at = timeOf(e)
    return a.lanes.get(laneKey(e))?.findLast((s) => at >= s.start && at <= s.end + GAP_MS)
  }
}

function insertByTime(log: GideonEvent[], e: GideonEvent): GideonEvent[] {
  const at = timeOf(e)
  let i = log.length
  while (i > 0 && timeOf(log[i - 1]) > at) i--
  return [...log.slice(0, i), e, ...log.slice(i)]
}

/** The laneKey of all events of a session. */
const serviceKey = (s: Session) => keyFor(s.protocol, s.service)

/** The sessions that start within `window` of each other and have enough different keys between them; `sessions` in time order. */
function together(sessions: readonly Session[], window: number, keysOf: (s: Session) => Iterable<string>, enough: (keys: number) => boolean): Set<Session> {
  const inWindow = new Map<string, number>()
  const found = new Set<Session>()
  let from = 0
  let marked = 0
  for (let i = 0; i < sessions.length; i++) {
    for (const k of keysOf(sessions[i])) inWindow.set(k, (inWindow.get(k) ?? 0) + 1)
    while (sessions[i].start - sessions[from].start > window) {
      for (const k of keysOf(sessions[from++])) {
        const n = inWindow.get(k)! - 1
        if (n) inWindow.set(k, n)
        else inWindow.delete(k)
      }
    }
    if (enough(inWindow.size)) for (marked = Math.max(marked, from); marked <= i; marked++) found.add(sessions[marked])
  }
  return found
}

/** Marks the sessions that make up a scan between them; `sessions` in time order. */
function markScans(sessions: Session[]) {
  const short = sessions.filter((s) => s.paths && s.end - s.start <= SWEEP_WINDOW)
  const services = new Set(sessions.map(serviceKey)).size
  const found: [Set<Session>, number][] = []
  ATTACKER_RULES.forEach((r, i) => {
    // Only what could be enough at all is looked at in detail.
    if (r.test({ services, paths: 0 })) found.push([together(sessions, SCAN_WINDOW, (s) => [serviceKey(s)], (n) => r.test({ services: n, paths: 0 })), 1 << i])
    if (r.test({ services: 0, paths: short.length * ENUM_PATHS })) found.push([together(short, SWEEP_WINDOW, (s) => s.paths!.all, (n) => r.test({ services: 0, paths: n })), 1 << i])
  })
  for (const s of sessions) {
    let scans = 0
    for (const [set, bit] of found) if (set.has(s)) scans |= bit
    if (s.scans !== scans) {
      s.marks = null
      s.skill = undefined // it counts stages
    }
    s.scans = scans
  }
}
const scanRules = (s: Session) => (s.scans ? ATTACKER_RULES.filter((_, i) => s.scans & (1 << i)) : [])
const maskOf = (s: Session) => scanRules(s).reduce((m, r) => m | stageBit(r.stage), s.mask) | (s.judged ? stageBit("verdict") : 0)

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

/** Of a web session, from an event that says so: a canary used in an MCP message has the protocol of the message. */
const kindOfSession = (s: Session) => serviceKindOf(s.log.find((e) => baseProtocol(e) === s.protocol) ?? s.log[0])
const serviceRef = (s: Session): ServiceRef => ({ name: s.service, kind: kindOfSession(s) })

/** `top`: set when first asked for, and kept as long as the list this is in. */
type Match = { attacker: Attacker; sessions: Session[]; totals: Totals; top?: Estimates }

/** The tactics of a session's techniques. Each technique counts for all of its tactics: an analysis doesn't say which was meant. */
const tacticsIn = (s: Session) => new Set((s.techniques ?? []).flatMap((id) => findTechnique(id)?.tactics.map((t) => t.id) ?? []))
/** The current ID of a technique MITRE revoked; any other as it is. */
const currentId = (id: string) => findTechnique(id)?.id ?? id
/** Its techniques and their parents, by the IDs in the analyses and by the current ones. */
const techniquesIn = (s: Session) => new Set((s.techniques ?? []).flatMap((id) => [...withParent(id), ...withParent(currentId(id))]))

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
  if (f.gate) checks.push((s) => s.strong)
  const { tactics, techniques } = f
  if (tactics?.length) checks.push((s) => !!s.techniques && !tacticsIn(s).isDisjointFrom(new Set(tactics)))
  if (techniques?.length) checks.push((s) => !!s.techniques && !techniquesIn(s).isDisjointFrom(new Set(techniques)))
  // These read every command the first time, so they come after the cheap ones.
  const { drivers, confidence } = f
  if (drivers?.length) checks.push((s) => drivers.includes(driverIn(s).id))
  if (confidence) checks.push((s) => Math.round(driverWeight(driverIn(s)) * 100) >= confidence)
  if (search) checks.push((s) => s.log.some(search) || !!s.verdicts?.some(search) || !!s.gates?.some(search))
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
  // A logged stage can call an event with a file something else, so what was counted is asked too.
  return (mask: number, t: Pick<Totals, "uploads" | "canaries">) =>
    stageRank(mask) >= rank && (!f.upload || t.uploads > 0 || !!(mask & stageBit("upload"))) && (!f.canary || t.canaries > 0 || !!(mask & stageBit("canary")))
}

const sessionTotals = (s: Session): Totals => ({
  sessions: 1, services: 1, events: s.events, commands: s.commands, credentials: s.credentials, uploads: s.uploads, canaries: s.canaries, baitReads: s.baitReads,
  start: s.start, end: s.end, mask: maskOf(s),
})

function sortValue(key: string, t: Totals, extra: SortValue, ip: string, service = ""): SortValue {
  switch (key) {
    case "score":
    case "driver":
    case "confidence":
    case "sophistication":
      return extra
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

/** The value of a column that needs more than totals; null for the others. */
function sortExtra(key: string, t: Totals, top: () => Estimates): SortValue {
  switch (key) {
    case "score":
      return interest(t)
    case "driver":
      return driverRank(top().driver)
    case "confidence": {
      // Nobody named a driver: last in both directions.
      const { driver } = top()
      return driver.percent === null && driver.confidence === null ? null : driverWeight(driver)
    }
    case "sophistication":
      return top().sophistication.score
    default:
      return null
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
    const all = select(idx, f, qIps).filter((m) => ok(m.totals.mask, m.totals)).sort((a, b) => b.totals.end - a.totals.end)
    const { key, dir } = o.sort
    const value = (m: Match) => sortValue(key, m.totals, sortExtra(key, m.totals, () => topOf(m)), m.attacker.ip)
    return sortRows(all, value, ATTACKER_SORT_TYPES[key as keyof typeof ATTACKER_SORT_TYPES], dir)
  })
  return {
    source, gapMinutes: GAP_MINUTES,
    ...pageOf(rows, o, (m): AttackerRow => {
      const { attacker: { ip }, sessions, totals } = m
      return {
        ...totals, ip, geo: geo?.get(ip) ?? null, score: interest(totals), serviceList: serviceList(sessions, 6), ...topOf(m),
        techniques: ranked(tally(sessions, (s) => s.techniques ?? [])).slice(0, MAX_ROW_TECHNIQUES), ...(sessions.some((s) => s.strong) && { gate: true }),
      }
    }),
  }
}

/** In how many of the sessions each key occurs. */
function tally(sessions: readonly Session[], keysOf: (s: Session) => Iterable<string>): Map<string, number> {
  const n = new Map<string, number>()
  for (const s of sessions) for (const k of keysOf(s)) n.set(k, (n.get(k) ?? 0) + 1)
  return n
}
/** Its keys, the most frequent first. */
const ranked = (n: Map<string, number>) => [...n.keys()].sort((a, b) => n.get(b)! - n.get(a)! || (a < b ? -1 : 1))

/** Finds the sessions in a list for `f` with some of its filters changed. */
function picker(idx: ThreadIndex, f: ThreadFilter, of: ThreadView, qIps: ReadonlySet<string> | null) {
  const ok = reached(f)
  return (patch: Partial<ThreadFilter>): Session[] => {
    const found = select(idx, { ...f, ...patch }, qIps)
    return of === "sessions" ? found.flatMap((m) => m.sessions).filter((s) => ok(maskOf(s), s)) : found.filter((m) => ok(m.totals.mask, m.totals)).flatMap((m) => m.sessions)
  }
}

/** Per driver, the sessions `f` selects when only that driver is chosen. */
export async function driverCounts(f: ThreadFilter, of: ThreadView): Promise<DriverCounts> {
  const [{ idx, source }, qIps] = await Promise.all([loadThreads(), searchGeoIps(f.q)])
  return view(idx, `d\0${of}${JSON.stringify({ ...f, drivers: undefined })}`, () => {
    const n = tally(picker(idx, f, of, qIps)({ drivers: undefined }), (s) => [driverIn(s).id])
    return { source, counts: Object.fromEntries(DRIVER_IDS.map((d) => [d, n.get(d) ?? 0])) as Record<DriverId, number> }
  })
}

/**
 * The tactics and techniques in the analyses of the sessions `f` selects, for the filter bar.
 * Each count is what choosing that item would leave, so the choice among the tactics doesn't
 * narrow the tactics, only the techniques, and the other way round. Chosen ones are always
 * there, also with no sessions.
 */
export async function techniqueFacets(f: ThreadFilter, of: ThreadView): Promise<TechniqueFacets> {
  const [{ idx, source }, qIps] = await Promise.all([loadThreads(), searchGeoIps(f.q)])
  return view(idx, `f\0${of}${JSON.stringify(f)}`, () => {
    const pick = picker(idx, f, of, qIps)
    const every = pick({ tactics: undefined, techniques: undefined })
    const forTactics = f.techniques?.length ? pick({ tactics: undefined }) : every
    const forTechniques = f.tactics?.length ? pick({ techniques: undefined }) : every
    const tactics = tally(forTactics, tacticsIn)
    for (const id of f.tactics ?? []) if (!tactics.has(id)) tactics.set(id, 0)
    // Parents count too, but only those an analysis named (or someone chose) are offered.
    const techniques = tally(forTechniques, techniquesIn)
    // A revoked ID is offered as the technique that replaced it.
    const sent = new Set(forTechniques.flatMap((s) => s.techniques ?? []))
    const revoked = Map.groupBy([...sent].filter((id) => currentId(id) !== id).sort(), currentId)
    const named = new Set([...(f.techniques ?? []), ...[...sent].map(currentId)])
    for (const id of named) if (!techniques.has(id)) techniques.set(id, 0)
    for (const id of techniques.keys()) if (!named.has(id)) techniques.delete(id)
    return {
      source, sessions: every.length, analysed: every.filter((s) => s.judged).length,
      tactics: [...tactics].map(([id, count]) => ({ id, name: findTactic(id)?.name ?? "", count })).sort((a, b) => tacticOrder(a.id) - tacticOrder(b.id)),
      techniques: ranked(techniques).map((id) => ({ id, name: findTechnique(id)?.fullName ?? "", count: techniques.get(id)!, revoked: revoked.get(id) })),
    }
  })
}

function automationIn(s: Session): Automation<Piece> | null {
  if (s.automation === undefined) s.automation = automationOf({ log: s.log, analyses: s.verdicts ?? [], techniques: s.techniques ?? [], llmDecoy: kindOfSession(s).endsWith("-LLM") })
  return s.automation
}

const driverIn = (s: Session): SessionDriver => (s.driver ??= driverOf(automationIn(s)))
/** gideon's view, or else the dashboard's own. */
const skillOf = (s: Session): SessionSkill =>
  (s.skill ??=
    newestOf(s.verdicts ?? [], readSophistication) ??
    sophistication(skillFacts(commandFacts(s.log), { techniques: s.techniques ?? [], mask: maskOf(s), driver: driverIn(s), canaries: s.canaries })))
const estimatesIn = (s: Session): Estimates => ({ driver: driverIn(s), sophistication: skillOf(s) })
/** The most notable driver and the highest sophistication of a row's sessions. */
const topOf = (m: Match): Estimates =>
  (m.top ??= m.sessions.map(estimatesIn).reduce((a, b) => ({
    driver: driverRank(b.driver) > driverRank(a.driver) ? b.driver : a.driver,
    sophistication: b.sophistication.score > a.sophistication.score ? b.sophistication : a.sophistication,
  })))

/** The estimates for sessions of one IP, by the IDs the log or a link gives them; those not in the log are left out. */
export async function sessionEstimates(ip: string, ids: readonly string[]): Promise<Map<string, Estimates>> {
  const { idx } = await loadThreads()
  return new Map(ids.flatMap((id) => {
    const s = sessionById(idx, ip, id)
    return s ? [[id, estimatesIn(s)] as const] : []
  }))
}

/** Within a level: gideon's percentage, or the dashboard's points. */
const strength = (a: Automation<unknown>) => (a.report?.llm ? a.report.percent : null) ?? a.score

/** Masked, then shortened: a value that is cut first is no longer found. */
const short = (text: string, reserve: Reserve) => clipText(maskedPart(text, reserve), MAX_EXAMPLE)
const exampleOf = ({ text, from, to, encoded }: Piece, reserve: Reserve) => {
  const part = maskedPart(text, reserve, from, to)
  return clipText(encoded ? spaced(part) : part, MAX_EXAMPLE)
}
/** A sign with its texts as they are shown. */
const shownSignal = ({ example, hits, ...s }: Signal<Piece>, reserve: Reserve): Signal => ({
  ...s,
  ...(example && { example: exampleOf(example, reserve) }),
  ...(hits && { hits: hits.map((h) => ({ ...h, where: short(h.where, reserve), label: short(h.label, reserve) })) }),
})

/** The sessions `f` selects that a language model may have driven: those that echoed prompt bait, then the most likely. */
export async function automatedSessions(f: ThreadFilter): Promise<AutomatedSessions> {
  const [{ idx, source }, qIps] = await Promise.all([loadThreads(), searchGeoIps(f.q)])
  const list = view(idx, `l\0${JSON.stringify(f)}`, () => {
    const ok = reached(f)
    const all = select(idx, f, qIps).flatMap((m) => m.sessions).filter((s) => ok(maskOf(s), s))
    const levels = { low: 0, medium: 0, high: 0 }
    let reported = 0
    const found: { s: Session; automation: Automation<Piece> & { confidence: Level } }[] = []
    for (const s of all) {
      const a = automationIn(s)
      if (a?.report) reported++
      if (!a?.confidence) continue
      levels[a.confidence]++
      found.push({ s, automation: { ...a, confidence: a.confidence } })
    }
    found.sort((a, b) => Number(tookPromptBait(b.automation)) - Number(tookPromptBait(a.automation)) || LEVELS[b.automation.confidence] - LEVELS[a.automation.confidence] || strength(b.automation) - strength(a.automation) || b.s.end - a.s.end)
    return {
      source, sessions: all.length, total: found.length, levels, reported, gate: all.filter((s) => s.strong).length,
      items: found.slice(0, MAX_AUTOMATED).map(({ s, automation }) => ({
        id: idOf(s), ip: s.attacker.ip, inferred: !s.id, service: serviceRef(s), start: s.start, end: s.end, commands: s.commands, automation, ...estimatesIn(s),
      })),
    }
  })
  // Not kept: a change of the masking list counts for the next answer.
  const { all } = newReserve()
  return { ...list, items: list.items.map((i) => {
    const reserve = newReserve(all)
    return { ...i, automation: { ...i.automation, signals: i.automation.signals.map((s) => shownSignal(s, reserve)) } }
  }) }
}

export async function listSessions(f: ThreadFilter, o: PageOptions): Promise<ThreadPage<SessionRow>> {
  const [{ idx, source }, qIps] = await Promise.all([loadThreads(), searchGeoIps(f.q)])
  const rows = view(idx, `s\0${JSON.stringify([f, o.sort])}`, () => {
    const ok = reached(f)
    const all = select(idx, f, qIps).flatMap((m) => m.sessions).filter((s) => ok(maskOf(s), s))
    all.sort((a, b) => b.end - a.end)
    const { key, dir } = o.sort
    const value = (s: Session) => {
      const t = sessionTotals(s)
      return sortValue(key, t, sortExtra(key, t, () => estimatesIn(s)), s.attacker.ip, s.service)
    }
    return sortRows(all, value, SESSION_SORT_TYPES[key as keyof typeof SESSION_SORT_TYPES], dir)
  })
  return {
    source, gapMinutes: GAP_MINUTES,
    ...pageOf(rows, o, (s): SessionRow => {
      const t = sessionTotals(s)
      return { ...t, id: idOf(s), ip: s.attacker.ip, inferred: !s.id, service: serviceRef(s), user: s.log.find((e) => e.User)?.User ?? "", score: interest(t), ...estimatesIn(s), techniques: (s.techniques ?? []).slice(0, MAX_ROW_TECHNIQUES), ...(s.strong && { gate: true }) }
    }),
  }
}

/** The logged ID when it finds all events of the session, else one that names an event (see inferredId). */
const idOf = (s: Session) => (s.id && s.id === s.log[0].ID && REAL_IDS.has(s.protocol) ? s.id : inferredId(s.log[0], s.attacker.ip))

function sessionById(idx: ThreadIndex, ip: string, id: string): Session | undefined {
  const ref = parseInferredId(id)
  if (!ref) return findById(idx, ip, id)[0]
  const a = idx.attackers.get(ref.ip)
  return a?.sessions.find((s) => s.log.some((e) => (e.ID ? e.ID === ref.event : `@${e.DateTime}` === ref.event)))
}

/**
 * The events of a session with an inferred ID, oldest first, its analyses, the steps of the
 * reasoning gate and its SessionID ("" when put together by time); null when it is not in the
 * log (any more).
 */
export async function inferredSession(id: string): Promise<{ events: readonly GideonEvent[]; analyses: readonly GideonEvent[]; gates: readonly GideonEvent[]; sessionId: string } | null> {
  const { idx } = await loadThreads()
  const s = sessionById(idx, "", id)
  return s ? { events: s.log, analyses: s.verdicts ?? [], gates: s.gates ?? [], sessionId: s.id } : null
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
    if (i === 0) for (const r of scanRules(s)) onMark(r, e)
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

// ---- Login → shell ----

const SHELLS = new Set(["SSH", "TELNET"])
/** A shell belongs to a login that ended at most this long before it started. */
export const LOGIN_WINDOW = 60_000
/** Logins tried per shell, newest first: someone can make thousands within the window. */
const MAX_TRIED = 200
const MAX_LINKS = 50

type Pair = { login: Session; shell: Session; user: string }

/**
 * SSH and Telnet sessions that were only a login, each with the shell session on the same
 * service that followed it within LOGIN_WINDOW, for the sessions of one IP. Of several
 * logins the last one counts, unless it was for another user; each is used once. A shell
 * session with a login of its own needs none.
 */
function loginLinks(sessions: readonly Session[]): Pair[] {
  const services = new Map<string, { logins: Session[]; shells: Session[] }>()
  for (const s of sessions) {
    if (!SHELLS.has(s.protocol) || s.login === s.opened) continue
    const key = serviceKey(s)
    let of = services.get(key)
    if (!of) services.set(key, (of = { logins: [], shells: [] }))
    ;(s.login ? of.logins : of.shells).push(s)
  }
  const byId = (a: Session, b: Session) => (a.id < b.id ? -1 : 1) // the same order however the index was updated
  const pairs: Pair[] = []
  for (const { logins, shells } of services.values()) {
    if (!logins.length || !shells.length) continue
    logins.sort((a, b) => a.end - b.end || byId(a, b))
    shells.sort((a, b) => a.start - b.start || byId(a, b))
    const used = new Set<Session>()
    let after = 0 // the first login that ended after this shell started
    for (const shell of shells) {
      while (after < logins.length && logins[after].end <= shell.start) after++
      const user = shell.log.find((e) => e.User)?.User ?? ""
      for (let i = after - 1; i >= Math.max(0, after - MAX_TRIED) && shell.start - logins[i].end <= LOGIN_WINDOW; i--) {
        const login = logins[i]
        if (used.has(login)) continue
        const tried = login.log.findLast((e) => e.User)?.User ?? ""
        if (user && tried && user !== tried) continue
        used.add(login)
        pairs.push({ login, shell, user: user || tried })
        break
      }
    }
  }
  return pairs.sort((a, b) => b.shell.start - a.shell.start || byId(a.shell, b.shell))
}

/** One attacker's thread. `from` / `to` zoom the lanes in; the totals and histogram stay whole. */
export async function attackerThread(f: ThreadFilter & { ip: string }): Promise<Thread> {
  const [{ idx, source }, geo, qIps] = await Promise.all([loadThreads(), loadGeo(), searchGeoIps(f.q)])
  return view(idx, `t\0${JSON.stringify(f)}`, (): Thread => {
    const [m] = select(idx, { ...f, from: undefined, to: undefined }, qIps)
    const base = { source, gapMinutes: GAP_MINUTES, ip: f.ip, geo: geo?.get(f.ip) ?? null, enrichment: idx.enrichment.get(f.ip)?.Enrichment ?? null }
    if (!m) return { ...base, totals: null, score: 0, serviceList: [], from: 0, to: 0, lanes: [], moreLanes: 0, links: [], moreLinks: 0, histogram: null }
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
    // Found among all sessions, so a filter can't pair a shell with another login.
    const selected = new Set(m.sessions)
    const links = loginLinks(m.attacker.sessions).filter(({ login, shell }) => (selected.has(login) || selected.has(shell)) && shell.start >= from && login.end <= to)
    return {
      ...base, totals: m.totals, score: interest(m.totals), serviceList: serviceList(m.sessions, MAX_LANES), from, to, lanes,
      links: links.slice(0, MAX_LINKS).map(({ login, shell, user }): LoginLink => ({
        service: serviceRef(shell), user, login: { id: idOf(login), at: login.end }, shell: { id: idOf(shell), at: shell.start, driver: driverIn(shell) },
      })),
      moreLinks: Math.max(0, links.length - MAX_LINKS),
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
    const out: { e: GideonEvent; s: Session | null; rules: Rule[] }[] = []
    const [m] = select(idx, f, qIps)
    for (const s of m?.sessions ?? []) {
      if (only.session && s !== wanted) continue
      const rules = new Map<GideonEvent, Rule[]>()
      replay(s, (r, e) => {
        const list = rules.get(e)
        if (list) list.push(r)
        else rules.set(e, [r])
      })
      for (const e of withGates(s.log, s.gates ?? [])) out.push({ e, s, rules: rules.get(e) ?? [] })
      for (const e of new Set([...(s.verdicts ?? []), ...fileVerdicts(idx, s)])) out.push({ e, s, rules: eventRules(e) })
    }
    // What no session has is shown unless a filter left some of them out.
    if (m && !only.session && m.sessions.length === m.attacker.sessions.length) for (const e of m.attacker.strays) out.push({ e, s: null, rules: [] })
    return out
      .filter(({ e, rules }) => {
        const at = timeOf(e)
        // An event with a file is always among the uploads, whatever stage the log names.
        return at >= from && at < to && (!only.stage || rules.some((r) => r.stage === only.stage) || (only.stage === "upload" && !isAnnotation(e) && isUpload(e)))
      })
      .sort((a, b) => timeOf(a.e) - timeOf(b.e))
  })
  return {
    source, gapMinutes: GAP_MINUTES,
    ...pageOf(steps, o, ({ e, s, rules }): Step => ({
      event: e, session: s ? idOf(s) : "", stages: stagesIn(rules.reduce((mask, r) => mask | stageBit(r.stage), 0)), rules: rules.map((r) => r.id),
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
