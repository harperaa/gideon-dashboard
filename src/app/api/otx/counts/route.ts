import { resolveText } from "@/lib/server/always-mask"
import { knownPulses } from "@/lib/server/otx/counts"
import { connection, NextResponse, type NextRequest } from "@/lib/server/response"

const MAX_IPS = 200

/**
 * What is known by now of `ips` (separated by commas), for a page that is waiting for counts;
 * `detail=1` as in /api/insights/ip. This only reads: nothing that a request names is ever
 * looked up. Only addresses that the server found in the log are, by the routes that show them.
 * Masks are left out, for a masked address has no count, and are never resolved: with more
 * characters after one, that would give another address, which is on no list. An address that
 * nothing is known of isn't in the answer, so that it doesn't tell which ones are listed.
 */
export async function GET(req: NextRequest) {
  await connection()
  const sp = new URL(req.url).searchParams
  const ips = (sp.get("ips") ?? "").split(",").filter((ip) => ip && ip.length <= 64 && resolveText(ip) === ip).slice(0, MAX_IPS)
  const known = await knownPulses(ips, { detail: sp.get("detail") === "1" })
  const otx = known && Object.fromEntries(Object.entries(known).filter(([, p]) => p.at !== undefined))
  return NextResponse.json({ otx }, { headers: { "Cache-Control": "no-store" } })
}
