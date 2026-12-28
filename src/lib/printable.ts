// Attacker input often holds raw protocol bytes (TLS hellos, binary handshakes). Decoded
// as text they are control characters or U+FFFD, which render as nothing or as garbage
// glyphs. These helpers split a string into plain text and visible escapes for display;
// the event drawer keeps showing the original.

/**
 * Characters shown as escapes:
 * - C0/C1 controls and DEL;
 * - U+FFFD, a byte that wasn't valid UTF-8;
 * - invisible or text-disguising characters: soft hyphen (U+00AD), Arabic letter mark
 *   (U+061C), zero-width and bidi marks (U+200B–200F), line/paragraph separators
 *   (U+2028–2029), bidi embeddings/overrides (U+202A–202E), word joiner and invisible
 *   operators (U+2060–2064), bidi isolates (U+2066–2069) and the BOM (U+FEFF);
 * - lone surrogates.
 * Tab and newline are kept in multi-line views.
 */
const HIDDEN =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufffd]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

/** Whether a character (one code point) is shown as an escape. */
export const isHidden = (c: string): boolean => HIDDEN.test(c)

const hex = (n: number, w: number) => n.toString(16).padStart(w, "0")

/** The visible form of one hidden character: \n \r \t \0 as usual, \xHH or \u{…}; U+FFFD as "·". */
export function escapeChar(c: string): string {
  if (c === "\ufffd") return "·"
  if (c === "\n") return "\\n"
  if (c === "\r") return "\\r"
  if (c === "\t") return "\\t"
  if (c === "\0") return "\\0"
  const n = c.charCodeAt(0)
  return n < 0x100 ? `\\x${hex(n, 2)}` : `\\u{${hex(n, 4)}}`
}

export type Part = { text: string; escaped: boolean }

/**
 * Splits `s` into runs of plain text and runs of escaped characters (already in their
 * visible form). With `multiline`, newlines and tabs stay as they are and CRLF is a newline.
 */
export function printableParts(s: string, multiline = false): Part[] {
  const parts: Part[] = []
  const push = (text: string, escaped: boolean) => {
    const last = parts.at(-1)
    if (last && last.escaped === escaped) last.text += text
    else parts.push({ text, escaped })
  }
  const str = multiline ? s.replace(/\r\n/g, "\n") : s
  let plain = ""
  for (const c of str) {
    const keep = multiline && (c === "\n" || c === "\t")
    if (!keep && HIDDEN.test(c)) {
      if (plain) push(plain, false)
      plain = ""
      push(escapeChar(c), true)
    } else {
      plain += c
    }
  }
  if (plain) push(plain, false)
  return parts
}

/** One-line plain-text form (for tooltips and titles). */
export function printable(s: string): string {
  return printableParts(s).map((p) => p.text).join("")
}

/** True when the string has anything printableParts would escape. */
export function hasHidden(s: string): boolean {
  for (const c of s) if (HIDDEN.test(c)) return true
  return false
}
