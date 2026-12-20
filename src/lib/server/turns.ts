import type { GideonEvent } from "@/lib/types"
import { eventTurns } from "@/lib/turns"
import { loadEvents } from "./events"
import { LOKI_URL, loki, reEscape, SEL, type Vector } from "./loki"

// Conversation turns per session (see lib/turns), for the badge on the session-replay
// icon. Counted over the whole session, whatever the global search shows.

export const isSessionEvent = (e: GideonEvent) => !!e.ID && (e.Status === "Start" || e.Status === "Interaction" || e.Status === "End")

/** Log-file source: one pass over the parsed events, kept for as long as they are cached. */
const fileIndex = new WeakMap<GideonEvent[], Map<string, number>>()

function indexOf(events: GideonEvent[]): Map<string, number> {
  let idx = fileIndex.get(events)
  if (!idx) {
    idx = new Map()
    for (const e of events) if (isSessionEvent(e)) idx.set(e.ID, (idx.get(e.ID) ?? 0) + eventTurns(e))
    fileIndex.set(events, idx)
  }
  return idx
}

/** Loki source: per-session counts, briefly cached (a live session can still grow). */
const TTL = 30_000
const MAX_CACHED = 5_000
const g = globalThis as unknown as { __turnsCache?: Map<string, { n: number; at: number }> }
const lokiCache = (g.__turnsCache ??= new Map())

async function lokiTurns(ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const alt = ids.map((id) => reEscape(id.replace(/["\\`]/g, ""))).join("|")
  const base = `${SEL} |~ ${JSON.stringify(`"ID":"(?:${alt})"`)} | json sid="event.ID", c="event.Command", o="event.CommandOutput"`
  // Blank-but-not-empty values count here, unlike the file source; gideon doesn't log them.
  const count = (label: "c" | "o") => loki<Vector>("/loki/api/v1/query", { query: `sum by (sid) (count_over_time(${base} | ${label} != "" [30d]))` })
  const [inputs, replies] = await Promise.all([count("c"), count("o")])
  for (const v of [...inputs, ...replies]) {
    const id = v.metric.sid
    if (id) out.set(id, (out.get(id) ?? 0) + Number(v.value[1] ?? 0))
  }
  return out
}

/** Turns for each given session ID; sessions with none are left out. One query at most. */
export async function sessionTurns(rawIds: Iterable<string>): Promise<Record<string, number>> {
  const ids = [...new Set(rawIds)].filter(Boolean).slice(0, 200)
  const result: Record<string, number> = {}
  if (!ids.length) return result
  if (!LOKI_URL) {
    const idx = indexOf((await loadEvents()).events)
    for (const id of ids) {
      const n = idx.get(id)
      if (n) result[id] = n
    }
    return result
  }
  const now = Date.now()
  const missing = ids.filter((id) => {
    const c = lokiCache.get(id)
    return !c || now - c.at > TTL
  })
  if (missing.length) {
    const fresh = await lokiTurns(missing)
    for (const id of missing) {
      lokiCache.delete(id)
      lokiCache.set(id, { n: fresh.get(id) ?? 0, at: now })
    }
    while (lokiCache.size > MAX_CACHED) lokiCache.delete(lokiCache.keys().next().value!)
  }
  for (const id of ids) {
    const n = lokiCache.get(id)?.n
    if (n) result[id] = n
  }
  return result
}
