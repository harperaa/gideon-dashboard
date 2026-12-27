import { queryOf } from "@/lib/server/always-mask"
import type { NextRequest } from "@/lib/server/response"
import { threadSteps } from "@/lib/server/threads"
import { attackerAnswer, pageParams } from "@/lib/server/threads-api"
import { isStage } from "@/lib/threads/stages"

/**
 * The events of one attacker (`ip`) in time order across services, with the stages each
 * one shows. `session` keeps one session, `only` the events of one stage.
 */
export function GET(req: NextRequest) {
  const sp = queryOf(req)
  const only = sp.get("only")
  return attackerAnswer(sp, (f) => threadSteps(f, { session: sp.get("session")?.slice(0, 256) || undefined, stage: isStage(only) ? only : undefined }, pageParams(sp)))
}
