import { NextRequest, NextResponse } from "@/lib/server/response"
import type { AlertRule } from "@/lib/alerts/types"
import { evaluateRule, sampleEvents } from "@/lib/server/alerts/evaluate"
import { hideUsed } from "@/lib/server/alerts/view"
import { guardOrigin } from "@/lib/server/guard"
import { errorText, StaleMask, unmaskTree } from "@/lib/server/mask"

/** Dry run: evaluates the (unsaved) rule now without notifying anyone. */
export async function POST(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const used = new Map<string, string>()
  let rule: AlertRule
  try {
    rule = unmaskTree(await req.json(), used)
  } catch (e) {
    if (!(e instanceof StaleMask)) throw e
    return NextResponse.json({ groups: [], firing: [], samples: [], error: e.message })
  }
  const { query, error, ...ev } = await evaluateRule(rule, true)
  const samples = error ? [] : await sampleEvents(rule, ev.firing.length ? ev.firing : ev.groups, 5)
  return NextResponse.json({
    ...hideUsed({ ...ev, samples }, used),
    ...(query !== undefined && { query: errorText(query, used) }),
    ...(error !== undefined && { error: errorText(error, used) }),
  })
}
