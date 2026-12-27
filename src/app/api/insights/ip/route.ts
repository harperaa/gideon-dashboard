import { queryOf } from "@/lib/server/always-mask"
import { ipProfile } from "@/lib/server/insights"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { normalizeQuery } from "@/lib/search"

/**
 * Everything known about one source IP: timeline, services, credentials, commands,
 * sessions (only events matching `q`, if given).
 */
export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const ip = sp.get("ip")?.trim()
  if (!ip || ip.length > 64) return NextResponse.json({ error: "ip required" }, { status: 400 })
  try {
    return NextResponse.json(await ipProfile(ip, normalizeQuery(sp.get("q"))))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
