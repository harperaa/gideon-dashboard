import { queryOf } from "@/lib/server/always-mask"
import { eventContext } from "@/lib/server/context"
import { knownOf } from "@/lib/server/opencti/known"
import { NextRequest, NextResponse } from "@/lib/server/response"

/**
 * What gideon added about a session or HTTP request (`session`), a captured file
 * (`sha256`) and a source IP (`ip`): the newest analysis and enrichment events. For a file
 * that is in the log, also what OpenCTI knows about it.
 */
export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const param = (k: string) => sp.get(k)?.trim() || undefined
  const want = { session: param("session"), sha256: param("sha256"), ip: param("ip") }
  const given = Object.values(want).filter((v) => v !== undefined)
  if (!given.length || given.some((v) => v.length > 128)) return NextResponse.json({ error: "session, sha256 or ip required" }, { status: 400 })
  try {
    const [context, opencti] = await Promise.all([eventContext(want), want.sha256 ? knownOf({ hashes: [want.sha256] }) : undefined])
    return NextResponse.json({ ...context, opencti })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
