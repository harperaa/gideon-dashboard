import { NextRequest, NextResponse } from "next/server"
import { parseFilter } from "@/lib/filters"
import { findEvents } from "@/lib/server/query"
import { RANGES, type RangeKey } from "@/lib/server/stats"

/**
 * Cursor-paginated events, newest first. `total` is only computed for the first
 * page (cursor absent) and is -1 afterwards. Filters: see parseFilter.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const r = sp.get("range") ?? "7d"
  const range = (Object.hasOwn(RANGES, r) ? r : "all") as RangeKey | "all"
  const cursor = sp.get("cursor") || undefined
  const limit = Math.min(200, Math.max(10, Number(sp.get("pageSize") ?? 50) || 50))
  try {
    return NextResponse.json(await findEvents(parseFilter(sp), range, { limit, cursor }))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
