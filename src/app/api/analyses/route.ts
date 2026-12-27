import { analysisMsgs, parseAnalysisSort } from "@/lib/analysis-list"
import { parseFilter } from "@/lib/filters"
import { queryOf } from "@/lib/server/always-mask"
import { findEvents } from "@/lib/server/query"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { RANGES, type RangeKey } from "@/lib/server/stats"

/**
 * Analyst output about sessions, captured files and sandbox runs, newest first, paginated
 * like /api/events and with the same filters. `kind=session|artifact|detonation` picks one
 * kind; `sort=<column>&dir=asc|desc`: the columns in ANALYSIS_SORT_TYPES.
 */
export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const r = sp.get("range") ?? "7d"
  const range = (Object.hasOwn(RANGES, r) ? r : "all") as RangeKey | "all"
  const cursor = sp.get("cursor") || undefined
  const limit = Math.min(200, Math.max(10, Number(sp.get("pageSize") ?? 50) || 50))
  try {
    const filter = { ...parseFilter(sp), analyses: analysisMsgs(sp.get("kind")) }
    return NextResponse.json(await findEvents(filter, range, { limit, cursor, sort: parseAnalysisSort(sp) }))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
