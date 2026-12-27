import { queryOf } from "@/lib/server/always-mask"
import { NextRequest } from "@/lib/server/response"
import { driverCounts } from "@/lib/server/threads"
import { threadAnswer, threadFilter } from "@/lib/server/threads-api"
import { parseThreadView } from "@/lib/threads/types"

/**
 * How many of the sessions a filter selects had each driver, whichever drivers it names.
 * Takes the filters and `view` of /api/threads.
 */
export function GET(req: NextRequest) {
  const sp = queryOf(req)
  return threadAnswer(async () => driverCounts(await threadFilter(sp), parseThreadView(sp)))
}
