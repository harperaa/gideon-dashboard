import type { GideonEvent, IpProfile, IpSession, SessionDetail } from "@/lib/types"
import { isAnnotation } from "@/lib/analysis"
import { artifactOf } from "@/lib/artifacts"
import { isWebRequest, kindOf, serviceKindOf } from "@/lib/protocols"
import { searchMatcher } from "@/lib/search"
import { isInferredId } from "@/lib/threads/types"
import { isShownStep } from "@/lib/trail"
import { loadGeo } from "./geo"
import { topCounts, topCredentials } from "./insights-core"
import { LOKI_URL } from "./loki"
import { collectEvents, searchGeoIps } from "./query"
import { inferredSession, sessionEstimates } from "./threads"
import { sessionTurns } from "./turns"

const DAY = 86400_000
/** Drill-downs summarise at most this many events (newest first). */
const MAX_EVENTS = 20_000

const isSession = (e: GideonEvent) => e.Status === "Start" || e.Status === "Interaction" || e.Status === "End"

/** Who drove these sessions and how skilled they were. With Loki there is no thread index, so nothing. */
const estimatesFor = (ip: string, ids: string[]) => (LOKI_URL || !ids.length ? new Map<string, never>() : sessionEstimates(ip, ids))

/** `q`: the global search query; when set, only matching events are summarised. */
export async function ipProfile(ip: string, q?: string): Promise<IpProfile> {
  const [found, geo] = await Promise.all([collectEvents({ fields: { ip }, q: q || undefined }, "all", MAX_EVENTS), loadGeo()])
  // What the IP did, newest first; what gideon added about it is looked up separately (./context).
  const events = found.events.filter((e) => !isAnnotation(e))
  const { truncated } = found
  const total = found.total - (found.events.length - events.length)
  const sessions = new Map<string, IpSession>()
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (!isSession(e) || !e.ID) continue
    let s = sessions.get(e.ID)
    if (!s) {
      s = { id: e.ID, protocol: kindOf(e), service: e.Description, user: e.User, start: e.DateTime, end: e.DateTime, events: 0, commands: 0 }
      sessions.set(e.ID, s)
    }
    s.events++
    if (e.Command) s.commands++
    if (e.DateTime > s.end) s.end = e.DateTime
    if (!s.user && e.User) s.user = e.User
  }

  const shown = [...sessions.values()].sort((a, b) => (a.start < b.start ? 1 : -1)).slice(0, 50)
  const turns = await sessionTurns(shown.map((s) => s.id)).catch(() => ({}) as Record<string, number>)
  const estimates = await estimatesFor(ip, shown.map((s) => s.id))
  for (const s of shown) {
    if (turns[s.id]) s.turns = turns[s.id]
    Object.assign(s, estimates.get(s.id))
  }

  const daily: IpProfile["daily"] = []
  if (events.length) {
    const first = Math.floor(Date.parse(events[events.length - 1].DateTime) / DAY) * DAY
    const last = Math.floor(Date.parse(events[0].DateTime) / DAY) * DAY
    const idx = new Map<number, { t: number; count: number }>()
    for (let t = first; t <= last; t += DAY) {
      const row = { t, count: 0 }
      daily.push(row)
      idx.set(t, row)
    }
    for (const e of events) {
      const row = idx.get(Math.floor(Date.parse(e.DateTime) / DAY) * DAY)
      if (row) row.count++
    }
  }

  return {
    ip,
    geo: geo?.get(ip) ?? null,
    total,
    firstSeen: events.at(-1)?.DateTime ?? null,
    lastSeen: events[0]?.DateTime ?? null,
    truncated,
    protocols: topCounts(events.map(kindOf)),
    services: topCounts(events.map((e) => e.Description)),
    serviceKinds: Object.fromEntries(events.filter((e) => e.Description).map((e) => [e.Description, serviceKindOf(e)])),
    credentials: topCredentials(events, 25),
    commands: topCounts(
      events.filter((e) => !isWebRequest(e)).map((e) => e.Command.trim()),
      25,
    ),
    uris: topCounts(
      events.filter(isWebRequest).map((e) => e.RequestURI),
      25,
    ),
    userAgents: topCounts(events.map((e) => e.UserAgent), 8),
    clients: topCounts(events.map((e) => e.Client), 8),
    sessions: shown,
    daily,
    recent: events.slice(0, 40),
    artifacts: events.filter((e) => artifactOf(e)).slice(0, 50),
  }
}

/** `q`: the global search query; when set, only matching events of the session are returned. */
export async function sessionDetail(id: string, q?: string): Promise<SessionDetail | null> {
  const [found, geo] = await Promise.all([isInferredId(id) ? inferredEvents(id, q) : loggedEvents(id, q), loadGeo()])
  // An analysis follows the session under the same ID; it isn't a step of it.
  const ordered = found.events.filter((e) => !isAnnotation(e))
  if (!ordered.length) return null
  // An artifact event may be logged before the session event it belongs to.
  const first = ordered.find((e) => !artifactOf(e)) ?? ordered[0]
  const pick = (k: "User" | "Password" | "Client") => ordered.find((e) => e[k])?.[k] ?? ""
  return {
    id,
    ip: first.SourceIp,
    geo: geo?.get(first.SourceIp) ?? null,
    protocol: serviceKindOf(first),
    service: first.Description,
    user: pick("User"),
    password: pick("Password"),
    client: pick("Client"),
    start: ordered[0].DateTime,
    end: ordered[ordered.length - 1].DateTime,
    events: ordered,
    ...(found.gates.length > 0 && { gates: found.gates }),
    ...(await estimatesFor(first.SourceIp, [id])).get(id),
    ...(found.analyses && { inferred: true, sessionId: found.sessionId || undefined, analyses: found.analyses }),
  }
}

/** Events shown of one session (its newest). */
const MAX_SESSION_EVENTS = 2000
/** `gates`: steps of the reasoning gate, the tool chain and the credential trail, oldest first; they are no events of the session. */
type Found = { events: GideonEvent[]; gates: GideonEvent[]; analyses?: GideonEvent[]; sessionId?: string }

async function loggedEvents(id: string, q?: string): Promise<Found> {
  const { events } = await collectEvents({ fields: { session: id }, q: q || undefined }, "all", MAX_SESSION_EVENTS)
  events.reverse()
  return { events, gates: events.filter(isShownStep) }
}

/** HTTP and MCP requests put together by SessionID or time (see ./threads). With Loki there are none. */
async function inferredEvents(id: string, q?: string): Promise<Found> {
  const [s, ips] = await Promise.all([LOKI_URL ? null : inferredSession(id), searchGeoIps(q)])
  if (!s) return { events: [], gates: [] }
  let { events, gates } = s
  if (q) {
    const match = searchMatcher(q, ips)
    gates = gates.filter(match)
    // With a step comes its request, or else all of them: a step alone is no session.
    const asked = new Set(gates.map((e) => e.ID).filter(Boolean))
    const found = events.filter((e) => match(e) || asked.has(e.ID))
    if (found.length || !gates.length) events = found
  }
  return { events: events.slice(-MAX_SESSION_EVENTS), gates: gates.slice(-MAX_SESSION_EVENTS), analyses: [...s.analyses], sessionId: s.sessionId }
}
