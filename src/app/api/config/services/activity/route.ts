import { queryOf } from "@/lib/server/always-mask"
import { listServices } from "@/lib/server/config"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { getStats } from "@/lib/server/stats-cache"
import { unknownPoints } from "@/lib/loaded"
import type { ServiceFileActivity } from "@/lib/types"

/**
 * Traffic of the last 24 h per service file. Events name their service by its description,
 * which the page only has masked, so they are matched here. `q`: the global search.
 */
export async function GET(req: NextRequest) {
  try {
    const [stats, services] = await Promise.all([getStats("24h", queryOf(req).get("q") ?? ""), listServices()])
    const byName = new Map((stats.extra?.serviceActivity ?? []).map((a) => [a.key, a]))
    const unknown = unknownPoints(stats.timeline, stats.extra?.dataFrom)
    const out: Record<string, ServiceFileActivity> = {}
    for (const { file, config } of services) {
      const a = config?.description && byName.get(config.description)
      if (a) out[file] = { count: a.count, ips: a.ips, lastSeen: a.lastSeen, spark: a.spark, unknown }
    }
    return NextResponse.json(out)
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
