import { NextRequest } from "next/server"
import { listAttackers, listSessions } from "@/lib/server/threads"
import { pageParams, threadAnswer } from "@/lib/server/threads-api"
import { parseThreadFilter, parseThreadSort, parseThreadView } from "@/lib/threads/types"

/**
 * Attackers (source IPs) or, with `view=sessions`, their sessions, ranked.
 * Filters: range, from / to (ms), ip, protocol, service, stage (at least), upload=1,
 * canary=1, tactic / technique (ATT&CK and ATLAS IDs, comma-separated: any of them),
 * driver (human, script, llm_agent, unknown, comma-separated: any of them), confidence (of
 * the driver, at least this many percent), q.
 * `sort=<column>&dir=asc|desc`: ATTACKER_SORT_TYPES / SESSION_SORT_TYPES.
 */
export function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const view = parseThreadView(sp)
  const options = { ...pageParams(sp), sort: parseThreadSort(sp, view) }
  return threadAnswer(() => (view === "sessions" ? listSessions : listAttackers)(parseThreadFilter(sp), options))
}
