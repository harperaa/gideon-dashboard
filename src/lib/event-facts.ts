// What an event counts as in the KPIs. Shared by the stats (server) and the live
// counters (browser), so both count the same way.
import { artifactOf } from "@/lib/artifacts"
import { isWebRequest } from "@/lib/protocols"
import type { GideonEvent } from "@/lib/types"

export function isCredential(e: GideonEvent): boolean {
  if (artifactOf(e)) return false
  if (e.Password) return true
  if (!e.User || e.Command || isWebRequest(e)) return false
  // The start of a shell and every FTP event after USER repeat the user name; only the login attempt is a credential.
  return e.Status === "Stateless"
}
export const isCommand = (e: GideonEvent) => !!(e.Command && !isWebRequest(e))
/** An event of an interactive session, as the stats count sessions. */
export const isSessionActivity = (e: GideonEvent) => e.Status === "Start" || e.Status === "Interaction"
