import { queryOf } from "@/lib/server/always-mask"
import { knownNow, knownOf } from "@/lib/server/opencti/known"
import { knownPulses, pulsesOf } from "@/lib/server/otx/counts"
import type { NextRequest } from "@/lib/server/response"
import { attackerThread } from "@/lib/server/threads"
import { attackerAnswer } from "@/lib/server/threads-api"

/** The thread of one attacker (`ip`) as lanes per service. `from` / `to` (ms) zoom in. */
export function GET(req: NextRequest) {
  return attackerAnswer(queryOf(req), async (f) => {
    const thread = await attackerThread(f)
    // Only an address that is in the log is looked up.
    const [otx, opencti] = await Promise.all([(thread.totals ? pulsesOf : knownPulses)([thread.ip]), thread.totals ? knownOf({ ips: [thread.ip] }) : knownNow([thread.ip])])
    return { ...thread, otx, opencti }
  })
}
