import { queryOf } from "@/lib/server/always-mask"
import { sessionDetail } from "@/lib/server/insights"
import { knownOf } from "@/lib/server/opencti/known"
import { pulsesOf } from "@/lib/server/otx/counts"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { normalizeQuery } from "@/lib/search"
import { isInferredId } from "@/lib/threads/types"

/**
 * All events of one session, oldest first (only those matching `q`, if given). `id` is the
 * logged one (SSH, TELNET, TCP, FTP) or that of an inferred session (HTTP, MCP).
 */
export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const id = sp.get("id")?.trim()
  if (!id || id.length > (isInferredId(id) ? 256 : 128)) return NextResponse.json({ error: "id required" }, { status: 400 })
  try {
    const detail = await sessionDetail(id, normalizeQuery(sp.get("q")))
    if (!detail) return NextResponse.json({ error: "not found" }, { status: 404 })
    const [otx, opencti] = await Promise.all([pulsesOf([detail.ip]), knownOf({ ips: [detail.ip] })])
    return NextResponse.json({ ...detail, otx, opencti })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
