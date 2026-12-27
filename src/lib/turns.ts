// Per-session numbers shown in the events table and the IP drawer.
//
// Turns, as the session replay shows them: each attacker input (a command) is one turn and
// each honeypot response (its output) is another, so one prompt and its reply make 2.
// An input with no reply counts 1.
//
// Bytes: UTF-8 size of what was said, the attacker's input (command, request body, and for
// HTTP the request path) plus the honeypot's response (command output). This is measured
// on the logged text, so a byte that wasn't valid UTF-8 (logged as U+FFFD) counts 3.
import { isMcpOnWeb } from "@/lib/protocols"
import type { GideonEvent } from "@/lib/types"

type TurnFields = Pick<GideonEvent, "Command" | "CommandOutput">
type ByteFields = Pick<GideonEvent, "Command" | "CommandOutput"> & Partial<Pick<GideonEvent, "Body" | "HTTPMethod" | "RequestURI" | "Protocol">>

/** Turns one event adds: 1 for a non-blank command, 1 for a non-blank response. */
export function eventTurns(e: TurnFields): number {
  const said = (v: unknown) => (typeof v === "string" && v.trim() ? 1 : 0)
  return said(e.Command) + said(e.CommandOutput)
}

/** Turns across the events of one session. */
export function countTurns(events: TurnFields[]): number {
  let n = 0
  for (const e of events) n += eventTurns(e)
  return n
}

/** UTF-8 length of a string without encoding it (a lone surrogate counts as U+FFFD, 3 bytes). */
export function utf8Length(s: string | null | undefined): number {
  if (typeof s !== "string") return 0
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

/** Input plus response bytes of one event. The `Command` of an MCP message to a web decoy is a name for what its body says. */
export function eventBytes(e: ByteFields): number {
  const { Protocol = "", HTTPMethod = "", RequestURI = "" } = e
  const onWeb = isMcpOnWeb({ Protocol, HTTPMethod, RequestURI })
  return (
    (onWeb ? 0 : utf8Length(e.Command)) +
    utf8Length(e.Body) +
    (onWeb || Protocol === "HTTP" ? utf8Length(RequestURI) : 0) +
    utf8Length(e.CommandOutput)
  )
}

/** Bytes across the events of one session. */
export function sumBytes(events: ByteFields[]): number {
  let n = 0
  for (const e of events) n += eventBytes(e)
  return n
}

/** "842 B", "12.4 KB", "3.1 MB" (binary multiples); "" for 0 or unknown. */
export function formatBytes(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return ""
  if (n < 1024) return `${Math.round(n)} B`
  const units = ["KB", "MB", "GB", "TB"]
  let v = n / 1024
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`
}
