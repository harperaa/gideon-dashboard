import { queryOf } from "@/lib/server/always-mask"
import type { NextRequest } from "@/lib/server/response"
import { sharedValues } from "@/lib/server/threads"
import { attackerAnswer } from "@/lib/server/threads-api"

/** User agents, clients and credentials that one attacker (`ip`) shares with other IPs. */
export function GET(req: NextRequest) {
  return attackerAnswer(queryOf(req), async (f) => ({ items: await sharedValues(f.ip) }))
}
