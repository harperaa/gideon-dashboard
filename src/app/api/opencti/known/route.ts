import { resolveText } from "@/lib/server/always-mask"
import { knownNow } from "@/lib/server/opencti/known"
import { connection, NextResponse, type NextRequest } from "@/lib/server/response"

const MAX_VALUES = 200

/**
 * What is known by now of `values` (addresses and hashes, separated by commas), for a page that
 * is waiting for it. As in /api/otx/counts, nothing that a request names is ever looked up, and
 * masks are left out without being resolved.
 */
export async function GET(req: NextRequest) {
  await connection()
  const given = new URL(req.url).searchParams.get("values") ?? ""
  const values = given.split(",").filter((v) => v && v.length <= 64 && resolveText(v) === v).slice(0, MAX_VALUES)
  return NextResponse.json({ opencti: await knownNow(values) }, { headers: { "Cache-Control": "no-store" } })
}
