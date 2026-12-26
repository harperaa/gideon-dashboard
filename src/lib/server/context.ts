// Joins gideon's analysis and enrichment events to the sessions, files and IPs they
// describe. The global search is never applied: it filters lists, not what is known
// about the item already open.
import { ANNOTATION_MSGS, ARTIFACT_ANALYSIS_MSG, DETONATION_ANALYSIS_MSG, ENRICHMENT_MSG, SESSION_ANALYSIS_MSG, analysisOf, enrichmentOf, type EventContext } from "@/lib/analysis"
import { readArtifact } from "@/lib/artifacts"
import { staticScore } from "@/lib/static-analysis"
import type { GideonEvent } from "@/lib/types"
import { loadEvents } from "./events"
import { LOKI_URL, loki, reEscape, SEL, type Streams } from "./loki"

interface Index {
  sessions: Map<string, GideonEvent>
  files: Map<string, GideonEvent>
  detonations: Map<string, GideonEvent>
  ips: Map<string, GideonEvent>
}
const emptyIndex = (): Index => ({ sessions: new Map(), files: new Map(), detonations: new Map(), ips: new Map() })

/** The newest event per key; `events` are newest first. */
function buildIndex(events: readonly GideonEvent[]): Index {
  const idx = emptyIndex()
  const add = (m: Map<string, GideonEvent>, k: string | undefined, e: GideonEvent) => {
    if (k && !m.has(k)) m.set(k, e)
  }
  for (const e of events) {
    if (e.Msg === ENRICHMENT_MSG) {
      if (enrichmentOf(e)) add(idx.ips, e.SourceIp, e)
      continue
    }
    const a = analysisOf(e)
    if (!a) continue
    if (e.Msg === ARTIFACT_ANALYSIS_MSG) add(idx.files, readArtifact(e.Artifact)?.sha256, e)
    else if (e.Msg === DETONATION_ANALYSIS_MSG) add(idx.detonations, readArtifact(e.Artifact)?.sha256, e)
    else if (e.Msg === SESSION_ANALYSIS_MSG) for (const id of [e.ID, ...a.relatedIds]) add(idx.sessions, id, e)
  }
  return idx
}

/** Log-file source: kept for as long as the parsed events are cached. */
const fileIndex = new WeakMap<GideonEvent[], Index>()
async function logIndex(): Promise<Index> {
  const { events } = await loadEvents()
  let idx = fileIndex.get(events)
  if (!idx) fileIndex.set(events, (idx = buildIndex(events)))
  return idx
}

/** Loki: the newest `msg` events holding one of `values` as a whole JSON string. */
async function lokiIndex(msg: (typeof ANNOTATION_MSGS)[number], values: string[], limit: number): Promise<Index> {
  if (!values.length) return buildIndex([])
  const alt = values.map((v) => reEscape(JSON.stringify(v).slice(1, -1))).join("|")
  const now = Date.now()
  const streams = await loki<Streams>("/loki/api/v1/query_range", {
    query: `${SEL} |= \`"Msg":"${msg}"\` |~ ${JSON.stringify(`"(?:${alt})"`)}`,
    start: String((now - 30 * 86400_000) * 1e6),
    end: String(now * 1e6),
    limit: String(limit),
    direction: "backward",
  })
  const rows = streams.flatMap((s) => s.values).sort(([a], [b]) => (a.length === b.length ? (a < b ? 1 : a > b ? -1 : 0) : b.length - a.length))
  const events: GideonEvent[] = []
  for (const [, line] of rows) {
    try {
      const e = JSON.parse(line).event
      if (e && typeof e === "object") events.push(e)
    } catch {
      // skip non-JSON lines
    }
  }
  return buildIndex(events)
}

export async function eventContext(want: { session?: string; sha256?: string; ip?: string }): Promise<EventContext> {
  const { session, sha256, ip } = want
  const none = emptyIndex()
  const [s, f, d, i] = LOKI_URL
    ? await Promise.all([
        session ? lokiIndex(SESSION_ANALYSIS_MSG, [session], 20) : none,
        sha256 ? lokiIndex(ARTIFACT_ANALYSIS_MSG, [sha256], 20) : none,
        sha256 ? lokiIndex(DETONATION_ANALYSIS_MSG, [sha256], 20) : none,
        ip ? lokiIndex(ENRICHMENT_MSG, [ip], 20) : none,
      ])
    : await logIndex().then((x) => [x, x, x, x])
  return {
    analysis: (sha256 && f.files.get(sha256)) || (session && s.sessions.get(session)) || null,
    detonationAnalysis: (sha256 && d.detonations.get(sha256)) || null,
    enrichment: (ip && i.ips.get(ip)) || null,
  }
}

/**
 * Static risk score per file hash, for a page of captured files. Log-file source only: it
 * has the analyses indexed already, while Loki would have to send each one whole.
 */
export async function scoreByFile(hashes: Iterable<string>): Promise<Record<string, number>> {
  if (LOKI_URL) return {}
  const { files } = await logIndex()
  const scores: Record<string, number> = {}
  for (const sha256 of hashes) {
    const e = files.get(sha256)
    const score = e ? staticScore(e) : null
    if (score !== null) scores[sha256] = score
  }
  return scores
}

/** Enrichment per source IP, for a page of events: the raw `Enrichment` field, checked where it is shown. */
export async function enrichmentByIp(rawIps: Iterable<string>): Promise<Record<string, unknown>> {
  const ips = [...new Set(rawIps)].filter(Boolean).slice(0, 200)
  // An IP is looked up about once a day, so a few lines per IP cover it.
  const idx = LOKI_URL ? await lokiIndex(ENRICHMENT_MSG, ips, 1000) : await logIndex()
  return Object.fromEntries(ips.flatMap((ip) => (idx.ips.has(ip) ? [[ip, idx.ips.get(ip)!.Enrichment]] : [])))
}
