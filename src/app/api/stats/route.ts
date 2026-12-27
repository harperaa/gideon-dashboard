import { queryOf } from "@/lib/server/always-mask"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { getStats } from "@/lib/server/stats-cache"
import { RANGES, type RangeKey } from "@/lib/server/stats"

export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const r = sp.get("range") ?? "24h"
  const range: RangeKey = Object.hasOwn(RANGES, r) ? (r as RangeKey) : "24h"
  try {
    // q: the global search; only events matching it are counted.
    return NextResponse.json(await getStats(range, sp.get("q") ?? ""))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
