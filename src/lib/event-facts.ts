// What an event counts as in the KPIs. Shared by the stats (server) and the live
// counters (browser), so both count the same way.
import type { GideonEvent } from "@/lib/types"

export const isCredential = (e: GideonEvent) => !!(e.Password || (e.User && e.Protocol !== "HTTP" && !e.Command))
export const isCommand = (e: GideonEvent) => !!(e.Command && e.Protocol !== "HTTP")
/** An event of an interactive session, as the stats count sessions. */
export const isSessionActivity = (e: GideonEvent) => e.Status === "Start" || e.Status === "Interaction"
