import { queryOf } from "@/lib/server/always-mask"
import { eventContext } from "@/lib/server/context"
import { NextRequest, NextResponse } from "@/lib/server/response"

/**
 * What gideon added about a session or HTTP request (`session`), a captured file
 * (`sha256`) and a source IP (`ip`): the newest analysis and enrichment events.
 */
export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const param = (k: string) => sp.get(k)?.trim() || undefined
  const want = { session: param("session"), sha256: param("sha256"), ip: param("ip") }
  const given = Object.values(want).filter((v) => v !== undefined)
  if (!given.length || given.some((v) => v.length > 128)) return NextResponse.json({ error: "session, sha256 or ip required" }, { status: 400 })
  try {
    return NextResponse.json(await eventContext(want))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
