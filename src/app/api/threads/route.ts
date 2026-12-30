import { queryOf } from "@/lib/server/always-mask"
import { knownOf } from "@/lib/server/opencti/known"
import { pulsesOf } from "@/lib/server/otx/counts"
import type { NextRequest } from "@/lib/server/response"
import { listAttackers, listSessions } from "@/lib/server/threads"
import { pageParams, threadAnswer, threadFilter } from "@/lib/server/threads-api"
import { parseThreadSort, parseThreadView } from "@/lib/threads/types"

/**
 * Attackers (source IPs) or, with `view=sessions`, their sessions, ranked.
 * Filters: range, from / to (ms), ip, protocol, service (description or file name), stage (at least), upload=1,
 * canary=1, gate=1 (strong pass of the reasoning gate), tactic / technique (ATT&CK and ATLAS IDs, comma-separated: any of them),
 * driver (human, script, llm_agent, unknown, comma-separated: any of them), confidence (of
 * the driver, at least this many percent), q.
 * `sort=<column>&dir=asc|desc`: ATTACKER_SORT_TYPES / SESSION_SORT_TYPES.
 * The answer also has what OTX and OpenCTI know about the addresses on the page.
 */
export function GET(req: NextRequest) {
  const sp = queryOf(req)
  const view = parseThreadView(sp)
  const options = { ...pageParams(sp), sort: parseThreadSort(sp, view) }
  return threadAnswer(async () => {
    const page = await (view === "sessions" ? listSessions : listAttackers)(await threadFilter(sp), options)
    const ips = page.items.map((r) => r.ip)
    const [otx, opencti] = await Promise.all([pulsesOf(ips), knownOf({ ips })])
    return { ...page, otx, opencti }
  })
}
