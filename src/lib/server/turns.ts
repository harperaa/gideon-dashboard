import type { GideonEvent } from "@/lib/types"
import { eventBytes, eventTurns } from "@/lib/turns"
import { loadEvents } from "./events"
import { LOKI_URL, loki, reEscape, SEL, type Vector } from "./loki"

// Conversation turns and bytes per session (see lib/turns), for the replay badge and the
// Bytes column. Counted over the whole session, whatever the global search shows.

export type SessionStat = { turns: number; bytes: number }

export const isSessionEvent = (e: GideonEvent) => !!e.ID && (e.Status === "Start" || e.Status === "Interaction" || e.Status === "End")

/** Log-file source: one pass over the parsed events, kept for as long as they are cached. */
const fileIndex = new WeakMap<GideonEvent[], Map<string, SessionStat>>()

function indexOf(events: GideonEvent[]): Map<string, SessionStat> {
  let idx = fileIndex.get(events)
  if (!idx) {
    idx = new Map()
    for (const e of events) {
      if (!isSessionEvent(e)) continue
      let s = idx.get(e.ID)
      if (!s) idx.set(e.ID, (s = { turns: 0, bytes: 0 }))
      s.turns += eventTurns(e)
      s.bytes += eventBytes(e)
    }
    fileIndex.set(events, idx)
  }
  return idx
}

/** Loki source: per-session numbers, briefly cached (a live session can still grow). */
const TTL = 30_000
const MAX_CACHED = 5_000
const g = globalThis as unknown as { __sessionStatCache?: Map<string, SessionStat & { at: number }> }
const lokiCache = (g.__sessionStatCache ??= new Map())

async function lokiStats(ids: string[]): Promise<Map<string, SessionStat>> {
  const out = new Map<string, SessionStat>()
  if (!ids.length) return out
  const alt = ids.map((id) => reEscape(id.replace(/["\\`]/g, ""))).join("|")
  const base =
    `${SEL} |~ ${JSON.stringify(`"ID":"(?:${alt})"`)}` +
    ` | json sid="event.ID", c="event.Command", o="event.CommandOutput", b="event.Body", u="event.RequestURI", p="event.Protocol"`
  const q = (query: string) => loki<Vector>("/loki/api/v1/query", { query })
  // Turns: blank-but-not-empty values count here, unlike the file source; gideon doesn't log them.
  const count = (label: "c" | "o") => q(`sum by (sid) (count_over_time(${base} | ${label} != "" [30d]))`)
  // Bytes: the line rewritten to just the measured fields, then its size.
  const fields = `{{.c}}{{.b}}{{.o}}{{if eq .p "HTTP"}}{{.u}}{{end}}`
  const size = q(`sum by (sid) (bytes_over_time(${base} | line_format ${JSON.stringify(fields)} [30d]))`)
  const [inputs, replies, bytes] = await Promise.all([count("c"), count("o"), size])
  const at = (id: string) => {
    let s = out.get(id)
    if (!s) out.set(id, (s = { turns: 0, bytes: 0 }))
    return s
  }
  for (const v of [...inputs, ...replies]) if (v.metric.sid) at(v.metric.sid).turns += Number(v.value[1] ?? 0)
  for (const v of bytes) if (v.metric.sid) at(v.metric.sid).bytes += Number(v.value[1] ?? 0)
  return out
}

/** Turns and bytes for each given session ID; one round of queries at most. */
export async function sessionStats(rawIds: Iterable<string>): Promise<Map<string, SessionStat>> {
  const ids = [...new Set(rawIds)].filter(Boolean).slice(0, 200)
  const result = new Map<string, SessionStat>()
  if (!ids.length) return result
  if (!LOKI_URL) {
    const idx = indexOf((await loadEvents()).events)
    for (const id of ids) {
      const s = idx.get(id)
      if (s) result.set(id, s)
    }
    return result
  }
  const now = Date.now()
  const missing = ids.filter((id) => {
    const c = lokiCache.get(id)
    return !c || now - c.at > TTL
  })
  if (missing.length) {
    const fresh = await lokiStats(missing)
    for (const id of missing) {
      lokiCache.delete(id)
      lokiCache.set(id, { ...(fresh.get(id) ?? { turns: 0, bytes: 0 }), at: now })
    }
    while (lokiCache.size > MAX_CACHED) lokiCache.delete(lokiCache.keys().next().value!)
  }
  for (const id of ids) {
    const s = lokiCache.get(id)
    if (s) result.set(id, { turns: s.turns, bytes: s.bytes })
  }
  return result
}

/**
 * Bytes per event for sorting a whole list by the Bytes column: a session event's
 * session total, any other event's own. The log-file source reads its index; with Loki
 * the sessions are looked up 200 at a time (cached as above).
 */
export async function bytesResolver(events: readonly GideonEvent[]): Promise<(e: GideonEvent) => number | null> {
  let stats: { get(id: string): SessionStat | undefined }
  if (!LOKI_URL) stats = indexOf((await loadEvents()).events)
  else {
    const ids = [...new Set(events.filter(isSessionEvent).map((e) => e.ID))]
    const found = new Map<string, SessionStat>()
    for (let i = 0; i < ids.length; i += 200) for (const [id, s] of await sessionStats(ids.slice(i, i + 200))) found.set(id, s)
    stats = found
  }
  return (e) => (isSessionEvent(e) ? (stats.get(e.ID)?.bytes ?? null) : eventBytes(e))
}

/** Turns per session ID (sessions with none left out). */
export async function sessionTurns(ids: Iterable<string>): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (const [id, s] of await sessionStats(ids)) if (s.turns) out[id] = s.turns
  return out
}
