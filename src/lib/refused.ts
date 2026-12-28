// A call to the model API of the AI gateway decoy. gideon refuses it and on purpose keeps nothing
// that was sent: no body, header, query or key. Only the path, the method, the addresses and
// the length the client declared are in the event.
import { clipText } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"

const HANDLER = "ai-gateway-refused"
const MAX_TEXT = 100

/** Why it was refused. Anything else is shown as it is. */
export const REFUSED_REASONS: Record<string, string> = { authentication: "没有有效的密钥" }

export interface RefusedCall {
  reason: string
  /** In bytes; null when the client declared none. Text that is no number is shown as it is. */
  length: number | string | null
}

/** Null for every other event. */
export function refusedOf(e: Pick<GideonEvent, "Handler" | "Metadata">): RefusedCall | null {
  if (e.Handler !== HANDLER) return null
  const metadata: Record<string, unknown> = typeof e.Metadata === "object" && e.Metadata !== null ? e.Metadata : {}
  const length = clipText(metadata.declared_length, MAX_TEXT)
  return { reason: clipText(metadata.refused, MAX_TEXT), length: /^\d{1,15}$/.test(length) ? Number(length) : length === "unknown" ? null : length || null }
}
