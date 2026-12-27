// Sortable columns of the events table, shared by the page (headers, URL) and the events
// API (which sorts the whole filtered set before paginating).
import type { GideonEvent } from "@/lib/types"
import { analysisOf, analysisSummary, enrichmentOf, enrichmentSummary, isAnnotation } from "@/lib/analysis"
import { artifactOf, artifactSummary } from "@/lib/artifacts"
import { canaryOf, canarySummary } from "@/lib/canary"
import { gateOf, gateSummary, isStrong, type Translate } from "@/lib/gate"
import { mcpOf, mcpSummary } from "@/lib/mcp"
import { isWebRequest, kindOf } from "@/lib/protocols"
import { parseSort, type Sort, type SortType, type SortValue } from "@/lib/sort"
import { trailOf, trailSummary } from "@/lib/trail"

/** The single most informative field of an event (the table's details column, the feeds). With `t`, codes in the UI's words. */
export function eventSummary(e: GideonEvent, t?: Translate) {
  const gate = gateOf(e)
  if (gate) return (t ? t(isStrong(gate) ? "通过推理关卡（强）" : "推理关卡") + ": " : "") + gateSummary(gate, t)
  const trail = trailOf(e)
  if (trail) return (t ? t("凭据踪迹") + ": " : "") + trailSummary(trail, t)
  const artifact = artifactOf(e)
  if (artifact) return artifactSummary(artifact)
  if (isAnnotation(e)) {
    const canary = canaryOf(e)
    if (canary) return canarySummary(canary) || e.Msg
    const analysis = analysisOf(e)
    const enrichment = enrichmentOf(e)
    return (analysis && analysisSummary(analysis)) || (enrichment && enrichmentSummary(enrichment)) || e.Msg
  }
  const mcp = mcpOf(e)
  if (mcp) return mcpSummary(mcp, t)
  if (isWebRequest(e)) return `${e.HTTPMethod} ${e.RequestURI}`
  if (e.Command) return `$ ${e.Command}`
  if ((e.User || e.Password) && e.Status !== "End") return `${e.User} / ${e.Password}`
  return e.Msg
}

/** The allowlist: `sort=<one of these>`; anything else is the default order. */
export const EVENT_SORT_TYPES = {
  time: "time",
  protocol: "text",
  source: "ip",
  status: "text",
  bytes: "number",
  details: "text",
  service: "text",
} as const satisfies Record<string, SortType>
export type EventSortKey = keyof typeof EVENT_SORT_TYPES

/** Newest first, the order events come in without a sort. */
export const EVENT_DEFAULT_SORT: Sort = { key: "time", dir: "desc" }

/** The `sort` / `dir` URL parameters; null for the default order. */
export const parseEventSort = (sp: URLSearchParams): Sort | null => parseSort(EVENT_SORT_TYPES, sp.get("sort"), sp.get("dir"), EVENT_DEFAULT_SORT)

export const sortParams = (sort: Sort | null): Record<string, string> => (sort ? { sort: sort.key, dir: sort.dir } : {})

/**
 * The value an event sorts by in `key`. Bytes come from `bytesOf` (a session's total, see
 * lib/server/turns); 0 bytes shows as "–" in the table, so it sorts as empty too.
 */
export function eventSortValue(key: EventSortKey, e: GideonEvent, bytesOf?: (e: GideonEvent) => number | null): SortValue {
  switch (key) {
    case "time":
      return e.DateTime
    case "protocol":
      return kindOf(e)
    case "source":
      return e.SourceIp
    case "status":
      return e.Status
    case "bytes": {
      const b = bytesOf?.(e)
      return b && b > 0 ? b : null
    }
    case "details":
      return eventSummary(e)
    case "service":
      return e.Description
  }
}

/**
 * The events page's URL from its own parameters, keeping the `q` currently in the URL:
 * the search belongs to the global search box, so it is never written from memory.
 */
export function eventsPageSearch(own: Record<string, string>, currentSearch: string): string {
  const current = new URLSearchParams(currentSearch)
  const next = new URLSearchParams(own)
  const q = current.get("q")
  if (q !== null) next.set("q", q)
  return next.toString()
}
