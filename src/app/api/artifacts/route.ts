import { artifactOf, parseArtifactSort } from "@/lib/artifacts"
import { parseFilter } from "@/lib/filters"
import { queryOf } from "@/lib/server/always-mask"
import { scoreByFile } from "@/lib/server/context"
import { findEvents } from "@/lib/server/query"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { RANGES, type RangeKey } from "@/lib/server/stats"

/**
 * Events with a captured file, newest first, paginated like /api/events and with the same
 * filters (`session=<ID>` gives the files of one session or HTTP request).
 * `sort=<column>&dir=asc|desc`: the columns in ARTIFACT_SORT_TYPES.
 * `scores` has the static risk score per file hash, where one is known.
 */
export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const r = sp.get("range") ?? "7d"
  const range = (Object.hasOwn(RANGES, r) ? r : "all") as RangeKey | "all"
  const cursor = sp.get("cursor") || undefined
  const limit = Math.min(200, Math.max(10, Number(sp.get("pageSize") ?? 50) || 50))
  try {
    const page = await findEvents({ ...parseFilter(sp), artifacts: true }, range, { limit, cursor, sort: parseArtifactSort(sp) })
    const scores = await scoreByFile(page.items.flatMap((e) => artifactOf(e)?.sha256 ?? [])).catch(() => ({}))
    return NextResponse.json({ ...page, scores })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
