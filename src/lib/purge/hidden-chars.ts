// Text without the characters that show as nothing, or only on the character before them, and
// where each part of it is in the original. For code that looks for a value in text from
// outside: the search is made in this text, and what is found is replaced in the original,
// with all that is in it. Used by the masking, the purge and its command line tool, which runs
// this file as it is (see ./core): it imports nothing and has only erasable TypeScript.
//
// Left out are
// - all that Unicode calls default-ignorable: zero-width spaces and joiners, the BOM, the soft
//   hyphen, marks, embeddings, overrides and isolates of the writing direction, invisible
//   operators, variation selectors, tags, Hangul fillers and the grapheme joiner. The characters
//   of a mask's reference (lib/mask-ref) are among them. Also the marks of annotations.
// - combining marks where they can't belong to a word: see `plainForms`.
//
// The text has to be looked at only when it has one of these, which is one quick search.

const HIDDEN = "\\p{Default_Ignorable_Code_Point}\\ufff9-\\ufffb"
/** Vowels and final consonants of Korean that is written letter by letter: like an accent, they go with what is before them. */
const JAMO = "\\u1161-\\u1175\\u11a8-\\u11c2"
const ANY = new RegExp(`[${HIDDEN}\\p{M}${JAMO}]`, "u")
/** None of them is before the soft hyphen. Most texts have nothing from there on, and this says so sooner. */
const MAYBE = /[\u00ad-\uffff]/
const HIDDEN_RUN = new RegExp(`[${HIDDEN}]+`, "gu")
const HIDDEN_HERE = new RegExp(`[${HIDDEN}\\p{M}]+`, "uy")
/** A letter with its marks. Of more than these nobody makes a letter, and to put them in order would take too long. */
const CLUSTER = new RegExp(`[^\\p{M}${JAMO}][\\p{M}${JAMO}]{1,30}(?![\\p{M}${JAMO}])`, "gu")
const ON_ASCII = /(?<=[\x20-\x7e])\p{M}+/gu
/** Accents, strokes and the like, which are of no one script. The vowel signs of a script are letters of its words. */
const GENERAL_MARKS = /(?:(?=\p{M})\p{Script=Inherited})+/gu

export interface PlainForm {
  text: string
  /** Where the character at `i` is in the original. */
  start: (i: number) => number
  /** Where a part that ends before `i` ends there, with the left out characters behind it. */
  end: (i: number) => number
}

/** `text` with each match of `re` replaced. What is in place of a match is taken as a whole. */
function replaced(text: string, re: RegExp, by: (match: string) => string): PlainForm | null {
  // Of each piece: where it starts in the new text and in the original.
  const to: number[] = []
  const from: number[] = []
  const whole: boolean[] = []
  let out = ""
  let done = 0
  const add = (piece: string, at: number, isWhole: boolean) => {
    if (!piece) return
    to.push(out.length)
    from.push(at)
    whole.push(isWhole)
    out += piece
  }
  for (const m of text.matchAll(re)) {
    const piece = by(m[0])
    if (piece === m[0]) continue
    add(text.slice(done, m.index), done, false)
    add(piece, m.index, true)
    done = m.index + m[0].length
  }
  if (!done) return null
  add(text.slice(done), done, false)
  const pieceOf = (i: number) => {
    let low = 0
    let high = to.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (to[mid] <= i) low = mid
      else high = mid - 1
    }
    return low
  }
  return {
    text: out,
    start: (i) => {
      const n = pieceOf(i)
      return whole[n] ? from[n] : from[n] + i - to[n]
    },
    end: (i) => {
      if (i >= out.length) return text.length
      const n = pieceOf(i)
      return !whole[n] ? from[n] + i - to[n] : i === to[n] ? from[n] : (from[n + 1] ?? text.length)
    },
  }
}

const SAME: Omit<PlainForm, "text"> = { start: (i) => i, end: (i) => i }
const within = (outer: PlainForm, inner: PlainForm | null): PlainForm =>
  inner ? { text: inner.text, start: (i) => outer.start(inner.start(i)), end: (i) => outer.end(inner.end(i)) } : outer

/** The last text that has none: one text is searched for many values. */
let clean = ""
/** Whether the text has any of these characters. */
export function hasHidden(text: string): boolean {
  if (text === clean) return false
  if (MAYBE.test(text) && ANY.test(text)) return true
  clean = text
  return false
}

/**
 * The same text without the characters that show as nothing, accents composed (NFC): for a
 * search that must not find another word. Null when it has none of them.
 */
export function sameText(text: string): PlainForm | null {
  if (!hasHidden(text)) return null
  const shown = replaced(text, HIDDEN_RUN, () => "") ?? { text, ...SAME }
  return within(shown, replaced(shown.text, CLUSTER, (c) => c.normalize("NFC")))
}

/** The last text and its forms: one text is searched for many values. */
let last: { text: string; forms: PlainForm[] } | null = null
const NONE: PlainForm[] = []

/**
 * Every form in which the text can be read, or none when it has none of these characters:
 * - as `sameText`
 * - that without general marks which make no letter with what they are on, such as a stroke
 * - without all marks on ASCII characters, for addresses and names that are written with those
 * Accents that are part of a word stay in the first two. A name to look for has to be in NFC.
 */
export function plainForms(text: string): readonly PlainForm[] {
  if (!hasHidden(text)) return NONE
  if (last?.text === text) return last.forms
  const same = sameText(text)!
  const shown = replaced(text, HIDDEN_RUN, () => "") ?? { text, ...SAME }
  const all = [same, within(same, replaced(same.text, GENERAL_MARKS, () => "")), within(shown, replaced(shown.text, ON_ASCII, () => ""))]
  const forms = all.filter((f, i) => f.text !== text && all.findIndex((g) => g.text === f.text) === i)
  last = { text, forms }
  return forms
}

interface Span {
  from: number
  to: number
}
const lengthOf = (s: Span) => s.to - s.from

/** Both lists in order. Of spans that overlap, one with all of them is left, with what the longest says. */
function united<S extends Span>(a: S[], b: S[]): S[] {
  if (!a.length || !b.length) return a.length ? a : b
  const out: S[] = []
  for (let i = 0, k = 0; i < a.length || k < b.length; ) {
    const s = k >= b.length || (i < a.length && a[i].from <= b[k].from) ? a[i++] : b[k++]
    const before = out.at(-1)
    if (before && s.from < before.to) out[out.length - 1] = { ...(lengthOf(s) > lengthOf(before) ? s : before), from: before.from, to: Math.max(before.to, s.to) }
    else out.push(s)
  }
  return out
}

/** What `find` finds in the text and in all its plain forms, as places in the text. `find` gives them in order. */
export function findPlain<S extends Span>(text: string, find: (text: string) => S[]): S[] {
  let out = find(text)
  const forms = plainForms(text)
  if (!forms.length) return out
  for (const form of forms) out = united(out, find(form.text).map((s) => ({ ...s, from: form.start(s.from), to: form.end(s.to) })))
  // What is behind a value goes with it, or it would stand on the mask, or be read as a part of it.
  return out.map((s) => {
    HIDDEN_HERE.lastIndex = s.to
    const more = HIDDEN_HERE.exec(text)
    return more ? { ...s, to: s.to + more[0].length } : s
  })
}
