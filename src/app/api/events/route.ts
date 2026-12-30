import { parseEventSort } from "@/lib/event-sort"
import { parseFilter } from "@/lib/filters"
import { queryOf } from "@/lib/server/always-mask"
import { enrichmentByIp } from "@/lib/server/context"
import { knownOf } from "@/lib/server/opencti/known"
import { pulsesOf } from "@/lib/server/otx/counts"
import { findEvents } from "@/lib/server/query"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { withServiceName } from "@/lib/server/service-param"
import { RANGES, type RangeKey } from "@/lib/server/stats"
import { isSessionEvent, sessionStats, type SessionStat } from "@/lib/server/turns"
import { eventBytes } from "@/lib/turns"

/**
 * Cursor-paginated events, newest first. `total` is only computed for the first
 * page (cursor absent) and is -1 afterwards. Filters: see parseFilter.
 * `sort=<column>&dir=asc|desc` orders the whole filtered set before paginating; the
 * column must be in EVENT_SORT_TYPES, anything else is the default order. With Loki
 * only the newest LOKI_SORT_WINDOW matches are sorted (`sortWindow` says so).
 * `withStats=1` adds per-session turns, per-row bytes, per-IP enrichment and what OTX and OpenCTI know; they cost
 * extra lookups (four queries with Loki), so pollers such as the live feed leave it off.
 */
export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const r = sp.get("range") ?? "7d"
  const range = (Object.hasOwn(RANGES, r) ? r : "all") as RangeKey | "all"
  const cursor = sp.get("cursor") || undefined
  const limit = Math.min(200, Math.max(10, Number(sp.get("pageSize") ?? 50) || 50))
  try {
    const named = await withServiceName(sp)
    const found = await findEvents(parseFilter(named), range, { limit, cursor, sort: parseEventSort(sp) })
    // What the service is called in events, when the filter names its file.
    const page = named === sp ? found : { ...found, serviceName: named.get("service") }
    if (sp.get("withStats") !== "1") return NextResponse.json(page)
    // Per-session turns (replay badge) and bytes (Bytes column) for this page, in one lookup;
    // the page still loads without them.
    const ips = page.items.map((e) => e.SourceIp)
    const [stats, enrichment, otx, opencti] = await Promise.all([
      sessionStats(page.items.filter(isSessionEvent).map((e) => e.ID)).catch(() => new Map<string, SessionStat>()),
      enrichmentByIp(ips).catch(() => ({})),
      pulsesOf(ips),
      knownOf({ ips }),
    ])
    const turns: Record<string, number> = {}
    for (const [id, s] of stats) if (s.turns) turns[id] = s.turns
    // Bytes per row, in item order: the row's whole session, or the event alone outside one.
    const bytes = page.items.map((e) => (isSessionEvent(e) ? (stats.get(e.ID)?.bytes ?? null) : eventBytes(e)))
    return NextResponse.json({ ...page, turns, bytes, enrichment, otx, opencti })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
