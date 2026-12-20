// Conversation turns in an interactive session, as the session replay shows them:
// each attacker input (a command) is one turn and each honeypot response (its output)
// is another, so one prompt and its reply make 2. An input with no reply counts 1.
import type { GideonEvent } from "@/lib/types"

/** Turns one event adds: 1 for a non-blank command, 1 for a non-blank response. */
export function eventTurns(e: Pick<GideonEvent, "Command" | "CommandOutput">): number {
  return (e.Command?.trim() ? 1 : 0) + (e.CommandOutput?.trim() ? 1 : 0)
}

/** Turns across the events of one session. */
export function countTurns(events: Pick<GideonEvent, "Command" | "CommandOutput">[]): number {
  let n = 0
  for (const e of events) n += eventTurns(e)
  return n
}
