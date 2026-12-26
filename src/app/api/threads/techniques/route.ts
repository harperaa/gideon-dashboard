import { NextRequest } from "next/server"
import { techniqueFacets } from "@/lib/server/threads"
import { threadAnswer } from "@/lib/server/threads-api"
import { parseThreadFilter, parseThreadView } from "@/lib/threads/types"

/**
 * The ATT&CK and ATLAS tactics and techniques in the analyses of the sessions a filter
 * selects, with a count each. Takes the filters and `view` of /api/threads.
 */
export function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  return threadAnswer(() => techniqueFacets(parseThreadFilter(sp), parseThreadView(sp)))
}
