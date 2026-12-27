import type { GideonEvent } from "@/lib/types"

/** Fields that the overview reads as text. gideon always writes them so, but nothing else checks a line of the log. */
const TEXT = [
  "DateTime", "SourceIp", "ID", "Protocol", "Status", "Msg", "Description", "User", "Password", "Command", "HTTPMethod", "RequestURI", "UserAgent",
] as const satisfies readonly (keyof GideonEvent)[]

/** The event with "" for each of these that is missing or isn't text; the same object when all are. */
export function withText(e: GideonEvent): GideonEvent {
  if (TEXT.every((k) => typeof e[k] === "string")) return e
  const out = { ...e }
  for (const k of TEXT) if (typeof out[k] !== "string") out[k] = ""
  return out
}
