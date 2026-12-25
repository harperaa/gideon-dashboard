import { NextRequest } from "next/server"
import { sharedValues } from "@/lib/server/threads"
import { attackerAnswer } from "@/lib/server/threads-api"

/** User agents, clients and credentials that one attacker (`ip`) shares with other IPs. */
export function GET(req: NextRequest) {
  return attackerAnswer(req.nextUrl.searchParams, async (f) => ({ items: await sharedValues(f.ip) }))
}
