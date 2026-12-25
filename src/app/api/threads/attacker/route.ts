import { NextRequest } from "next/server"
import { attackerThread } from "@/lib/server/threads"
import { attackerAnswer } from "@/lib/server/threads-api"

/** The thread of one attacker (`ip`) as lanes per service. `from` / `to` (ms) zoom in. */
export function GET(req: NextRequest) {
  return attackerAnswer(req.nextUrl.searchParams, attackerThread)
}
