import { NextRequest } from "next/server"
import { driverCounts } from "@/lib/server/threads"
import { threadAnswer } from "@/lib/server/threads-api"
import { parseThreadFilter, parseThreadView } from "@/lib/threads/types"

/**
 * How many of the sessions a filter selects had each driver, whichever drivers it names.
 * Takes the filters and `view` of /api/threads.
 */
export function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  return threadAnswer(() => driverCounts(parseThreadFilter(sp), parseThreadView(sp)))
}
