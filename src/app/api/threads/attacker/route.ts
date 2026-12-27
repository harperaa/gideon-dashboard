import { queryOf } from "@/lib/server/always-mask"
import type { NextRequest } from "@/lib/server/response"
import { attackerThread } from "@/lib/server/threads"
import { attackerAnswer } from "@/lib/server/threads-api"

/** The thread of one attacker (`ip`) as lanes per service. `from` / `to` (ms) zoom in. */
export function GET(req: NextRequest) {
  return attackerAnswer(queryOf(req), attackerThread)
}
