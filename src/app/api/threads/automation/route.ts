import { queryOf } from "@/lib/server/always-mask"
import type { NextRequest } from "@/lib/server/response"
import { automatedSessions } from "@/lib/server/threads"
import { threadAnswer, threadFilter } from "@/lib/server/threads-api"

/**
 * Sessions that a language model may have driven, with the confidence and the reasons: a
 * heuristic, see lib/threads/automation. Takes the filters of /api/threads.
 */
export function GET(req: NextRequest) {
  return threadAnswer(async () => automatedSessions(await threadFilter(queryOf(req))))
}
