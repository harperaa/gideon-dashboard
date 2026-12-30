// Where a text that was cut somewhere can end instead, so that no address, name or other word
// is left in part: before its last word. In base64 the same goes for the text that is encoded.
// It knows no list, so it holds for values that are listed later too.
import { endsReadable, LINE_BREAK } from "./mask-encoded"

/** What an address or a name is written with, escaped too: %2E, \x2e, [.] and &#46;. */
const WORD = /[\p{L}\p{M}\p{N}._:%\\[\]&#;-]+$/u
/** Of decoded bytes: UTF-8, and UTF-16 with a NUL between the letters. */
const BYTES = /[\w.:%\\[\]&#;\0\x80-\xff-]+$/
/** What stands between lines of base64: breaks, and blanks or ">" beside them. */
const GAP = `[ \\t]*(?:${LINE_BREAK})(?:${LINE_BREAK}|[ \\t>])*`
/** Base64 at the end, in lines of any length, with "+" and "/" escaped or not. */
const RUN = new RegExp(`(?:${GAP}|[\\w+/-]|%(?:25){0,3}2[bBfF])+$`)
const RUN_PART = new RegExp(`(${GAP})|%(?:25){0,3}2([bBfF])|[^]`, "g")
/** Base64 within base64. */
const LEVELS = 2

const cutWord = (text: string, word: RegExp) => text.length - (word.exec(text)?.[0].length ?? 0)

/** How much of `text` is left without the word that it ends in. */
export function wordEnd(text: string, level = 0): number {
  const end = cutWord(text, level ? BYTES : WORD)
  if (level >= LEVELS) return end
  // A word can end at a "/" or "+" of base64, and the word that is encoded in it before or after that.
  const run = RUN.exec(text.slice(0, end))
  if (!run) return end
  let chars = ""
  const from: number[] = []
  for (const m of run[0].matchAll(RUN_PART)) {
    if (m[1]) continue
    chars += m[2] ? (m[2].toLowerCase() === "b" ? "+" : "/") : m[0]
    from.push(run.index + m.index)
  }
  // It is not known where the first group starts, so each reading has to end well, also after
  // another one took something away.
  let left = chars.length
  for (let before = -1; before !== left; ) {
    before = left
    for (let phase = 0; phase < 4 && phase < left; phase++) {
      const bytes = Buffer.from(chars.slice(phase, left), "base64")
      // Most words are no base64. One that is whole, with a line break or slash after it, stays so.
      if (!endsReadable(bytes)) continue
      const kept = wordEnd(bytes.toString("latin1"), level + 1)
      if (kept < bytes.length) left = phase + Math.floor((kept * 4) / 3)
    }
  }
  if (left >= chars.length) return end
  // The end of an address or a name with dots can look like base64 too. Of that no part may be left.
  const cut = from[left]
  return !level && /^[^\s/+]*$/.test(text.slice(run.index, cut)) && WORD.test(text.slice(0, run.index)) ? wordEnd(text.slice(0, run.index)) : cut
}
