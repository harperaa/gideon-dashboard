import { NextRequest } from "next/server"
import { automatedSessions } from "@/lib/server/threads"
import { threadAnswer } from "@/lib/server/threads-api"
import { parseThreadFilter } from "@/lib/threads/types"

/**
 * Sessions that a language model may have driven, with the confidence and the reasons: a
 * heuristic, see lib/threads/automation. Takes the filters of /api/threads.
 */
export function GET(req: NextRequest) {
  return threadAnswer(() => automatedSessions(parseThreadFilter(req.nextUrl.searchParams)))
}
