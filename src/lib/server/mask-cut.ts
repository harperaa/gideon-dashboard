// Where a text that was cut somewhere can end instead, so that no address, name or other word
// is left in part: before its last word. In base64 the same goes for the text that is encoded.
// It knows no list, so it holds for values that are listed later too.

/** What an address or a name is written with, escaped too: %2E, \x2e, [.] and &#46;. */
const WORD = /[\p{L}\p{M}\p{N}._:%\\[\]&#;-]+$/u
/** Of decoded bytes: UTF-8, and UTF-16 with a NUL between the letters. */
const BYTES = /[\w.:%\\[\]&#;\0\x80-\xff-]+$/
/** Base64 at the end, in lines as programs break them, with "+" and "/" escaped or not. */
const RUN = /(?:[\w+/-]|%(?:25){0,3}2[bf]|(?<=[\w+/-]{60})\r?\n)+$/i
const RUN_PART = /%(?:25){0,3}2([bf])|\r?\n|[^]/gi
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
    if (m[0].includes("\n")) continue
    chars += m[1] ? (m[1].toLowerCase() === "b" ? "+" : "/") : m[0]
    from.push(run.index + m.index)
  }
  // It is not known where the first group starts, so each reading has to end well, also after
  // another one took something away.
  let left = chars.length
  for (let before = -1; before !== left; ) {
    before = left
    for (let phase = 0; phase < 4 && phase < left; phase++) {
      const bytes = Buffer.from(chars.slice(phase, left), "base64").toString("latin1")
      const kept = wordEnd(bytes, level + 1)
      if (kept < bytes.length) left = phase + Math.floor((kept * 4) / 3)
    }
  }
  return left < chars.length ? from[left] : end
}
