// Text without the characters that show as nothing, and where each part of it is in the
// original. For code that looks for a value in text from outside: the search is made in this
// text, and what is found is replaced in the original, with all that is in it.
//
// There are two forms of it, for two purposes. They are not interchangeable:
//
// - WIDE, to HIDE a value: `findForMasking`, `findAsciiForMasking` for addresses, and what they
//   are made of (`formsForMasking`, `hasHidden`, `lettersOf`). For the masking, and for all else
//   that must not let a listed value out, such as what is sent to another service. Hiding too much is harmless, so it
//   reads a text in every way in which a person could: without all that Unicode calls
//   default-ignorable, control characters, U+FFFD and combining marks. What some programs show
//   as a blank is read both ways, as nothing and as a blank, and each of them by itself: one can
//   be nothing within a value while another one keeps the value apart from what is beside it.
// - NARROW, to DELETE a record: `formForPurge`. For the purge and its command line tool, and
//   nothing else. A record that isn't listed must never be selected, so there is one form only,
//   the text as a person reads it: without what is certain to take up no width. All else stays
//   and counts as a character: blanks such as the Hangul fillers, control characters, accents,
//   and whatever shows in some programs or fonts, such as the soft hyphen.
//
// The command line tool runs this file as it is (see ./core): it imports nothing and has only
// erasable TypeScript.

/**
 * Takes up no width and changes nothing of what is around it: zero-width spaces and joiners, the
 * BOM, marks, embeddings and isolates of the writing direction, invisible operators, variation
 * selectors, tags and the grapheme joiner. Not U+202E, for what is behind it reads backwards.
 */
const ZERO_WIDTH =
  "\\u034f\\u061c\\u180b-\\u180d\\u180f\\u200b-\\u200f\\u202a-\\u202d\\u2060-\\u2064\\u2066-\\u206f\\ufe00-\\ufe0f\\ufeff\\u{e0001}\\u{e0020}-\\u{e007f}\\u{e0100}-\\u{e01ef}"
/** Control characters but for the tab and line breaks, line separators, U+FFFD, and the controls of hieroglyphs. */
const CONTROLS = "\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f-\\x9f\\u2028\\u2029\\ufffd\\u{13430}-\\u{1343f}"
/** What a terminal carries out and doesn't show, such as a colour, or the start of it where the text ends. Elsewhere only its ESC is not seen. */
const SEQUENCE = "\\x1b(?:\\[[0-?]{0,40}[ -/]{0,2}(?:[@-~]|$)|[()](?:[0-9A-Za-z]|$)|$)"
const MAX_SEQUENCE = 44
/** All that can show as nothing. The characters of a mask's reference (lib/mask-ref) are among them. */
const HIDDEN = `\\p{Default_Ignorable_Code_Point}\\ufff9-\\ufffb${CONTROLS}`
/** Vowels and final consonants of Korean that is written letter by letter: like an accent, they go with what is before them. */
const JAMO = "\\u1161-\\u1175\\u11a8-\\u11c2"
const ANY = new RegExp(`[${HIDDEN}\\p{M}${JAMO}]`, "u")
/** Every text with one of them has one of these, and most texts have none, which this says sooner. */
const MAYBE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u00ad-\uffff]/
const HIDDEN_RUN = new RegExp(`[${HIDDEN}]+`, "gu")
const HAS_SEQUENCE = new RegExp(SEQUENCE)
const SEQUENCES = new RegExp(SEQUENCE, "g")
const SEQUENCE_LAST = new RegExp(`${SEQUENCE}$`)
const HIDDEN_ON_TERMINAL = new RegExp(`(?:${SEQUENCE}|[${HIDDEN}])+`, "gu")
/** Some programs show it as a blank. */
const MAY_BE_BLANK = new RegExp(`(?![${ZERO_WIDTH}])[${HIDDEN}]`, "u")
/** What would stand on a mask in front of it, or be read as a part of it. */
const HIDDEN_HERE = new RegExp(`(?:(?!${MAY_BE_BLANK.source})[${HIDDEN}\\p{M}])+`, "uy")
const LEFT_OUT = new RegExp(`[${HIDDEN}\\p{M}\\s]+`, "gu")
const HIDDEN_LAST =new RegExp(`[${HIDDEN}]$`, "u")
const FOR_PURGE =new RegExp(`[${ZERO_WIDTH}\\p{M}${JAMO}]`, "u")
const ZERO_WIDTH_RUN = new RegExp(`[${ZERO_WIDTH}]+`, "gu")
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

const nothing = () => ""

/** `text` with each match of `re` replaced. What is in place of a match is taken as a whole. */
function replaced(text: string, re: RegExp, by: (match: string) => string): PlainForm | null {
  const out = by === nothing ? text.replace(re, "") : text.replace(re, by)
  if (out === text) return null
  // Of each piece: where it starts in the new text and in the original. Only when something is
  // found: an attacker chooses the texts, and in nearly all of them nothing is.
  const to: number[] = []
  const from: number[] = []
  const whole: boolean[] = []
  const locate = () => {
    let length = 0
    let done = 0
    const add = (size: number, at: number, isWhole: boolean) => {
      if (!size) return
      to.push(length)
      from.push(at)
      whole.push(isWhole)
      length += size
    }
    for (const m of text.matchAll(re)) {
      const piece = by(m[0])
      if (piece === m[0]) continue
      add(m.index - done, done, false)
      add(piece.length, m.index, true)
      done = m.index + m[0].length
    }
    add(text.length - done, done, false)
  }
  const pieceOf = (i: number) => {
    if (!to.length) locate()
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

/** With each accent and its letter as one character (NFC). */
const composed = (form: PlainForm) => within(form, replaced(form.text, CLUSTER, (c) => c.normalize("NFC")))

// ---- Narrow: to delete a record ----

/**
 * The text as a person reads it, for the purge: without what is certain to take up no width,
 * accents composed. Null when it has none of either. A search in it stands for one in the text:
 * what is found in the text only, such as a name with a joiner and more letters behind it, is
 * something else to its reader.
 */
export function formForPurge(text: string): PlainForm | null {
  if (!MAYBE.test(text) || !FOR_PURGE.test(text)) return null
  return composed(replaced(text, ZERO_WIDTH_RUN, nothing) ?? { text, ...SAME })
}

// ---- Wide: to hide a value ----

/** The last text that has none: one text is searched for many values. */
let clean = ""
/** Whether the text has any character that can show as nothing, or only on the one before it. */
export function hasHidden(text: string): boolean {
  if (text === clean) return false
  if (MAYBE.test(text) && ANY.test(text)) return true
  clean = text
  return false
}

/** The last text and its forms: one text is searched for many values. `all` only when a name asks for them. */
let last: { text: string; shown: PlainForm[]; ascii: PlainForm[]; all?: PlainForm[] } | null = null
const NONE: PlainForm[] = []
const distinct = (text: string, forms: PlainForm[]) => forms.filter((f, i) => f.text !== text && forms.findIndex((g) => g.text === f.text) === i)

function formsOf(text: string): NonNullable<typeof last> {
  if (last?.text === text) return last
  const withoutSequences = HAS_SEQUENCE.test(text) ? text.replace(SEQUENCES, "") : text
  // With nothing else in it, as most output of a terminal, there is one way to read it: a "[" stays before what is behind an ESC, so the text itself says the rest.
  const runs = withoutSequences === text ? [HIDDEN_RUN] : ANY.test(withoutSequences) ? [HIDDEN_RUN, HIDDEN_ON_TERMINAL] : [HIDDEN_ON_TERMINAL]
  const shown = runs.flatMap((run) => {
    const mayBeBlank = (part: string) => MAY_BE_BLANK.test(run === HIDDEN_ON_TERMINAL ? part.replace(SEQUENCES, "") : part)
    return [
      replaced(text, run, nothing) ?? { text, ...SAME },
      ...(mayBeBlank(text) ? [replaced(text, run, (part) => (mayBeBlank(part) ? " " : "")) ?? { text, ...SAME }] : []),
    ]
  })
  return (last = { text, shown, ascii: distinct(text, shown.map((f) => within(f, replaced(f.text, ON_ASCII, nothing)))) })
}

/**
 * Every form in which the text can be read, for masking, or none when it has none of these characters:
 * - without all that can show as nothing, accents composed
 * - that without general marks which make no letter with what they are on, such as a stroke
 * - with the marks as they are, for a search that knows which of them a name has
 * - without all marks on ASCII characters, for addresses and names that are written with those
 * - the same four with a blank for what can show as one
 * - all of these as a terminal shows them, without the colours and the like
 * Accents that are part of a word stay in the first two. A name to look for has to be in NFC.
 */
export function formsForMasking(text: string): readonly PlainForm[] {
  if (!hasHidden(text)) return NONE
  const known = formsOf(text)
  return (known.all ??= distinct(text, [
    ...known.shown.flatMap((f) => {
      const same = composed(f)
      return [same, within(same, replaced(same.text, GENERAL_MARKS, nothing)), f]
    }),
    ...known.ascii,
  ]))
}

/**
 * The letters and digits of a text without anything that can be left out in one of its forms, in
 * lower case. A name is in a form only when what this makes of the name is in what it makes of
 * the text: a quick way to tell that it isn't. `accents`: also for names that are not in ASCII,
 * which takes longer. Both have to be made in the same way.
 */
export function lettersOf(text: string, accents: boolean): string {
  const letters = (s: string) => (accents ? s.toLowerCase().normalize("NFD") : s.toLowerCase()).replace(LEFT_OUT, "")
  return HAS_SEQUENCE.test(text) ? `${letters(text)}\n${letters(text.replace(SEQUENCES, ""))}` : letters(text)
}

interface Span {
  from: number
  to: number
}
/**
 * Whether a value can start, or end, at a place in a form, though a letter is directly beside it:
 * a character was left out there that can be a blank. Which of them is one, and which is nothing,
 * can be another one for each value, so no single form says it.
 */
export type Edge = (at: number, side: "start" | "end") => boolean
/** What looks for values in a text: in order, and `edge` only when the text has such places. */
export type Find<S extends Span = Span> = (text: string, edge?: Edge) => S[]
/** `outer`: the same for `text` itself, when that is a form too. */
function edgesOf(text: string, form: PlainForm, outer?: Edge): Edge {
  return (at, side) => {
    const to = at < form.text.length ? form.start(at) : text.length
    const beside = text.slice(at > 0 ? form.start(at - 1) : 0, to)
    // In UTF-16 a NUL is behind every letter, and keeps none of them apart.
    const isWide = beside.length === 2 && beside[1] === "\0" && text[side === "start" ? to + 1 : to - 3] === "\0"
    return (!isWide && MAY_BE_BLANK.test(beside)) || outer?.(to, side) === true
  }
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

/** What `find` finds in the text and in all its forms for masking, as places in the text. `find` gives them in order. */
export const findForMasking = <S extends Span>(text: string, find: Find<S>, edge?: Edge): S[] => findIn(text, formsForMasking(text), find, edge)
/** The same for what is written in ASCII only: addresses, escapes and base64. It has fewer forms. */
export const findAsciiForMasking = <S extends Span>(text: string, find: Find<S>, edge?: Edge): S[] => findIn(text, hasHidden(text) ? formsOf(text).ascii : NONE, find, edge)

function findIn<S extends Span>(text: string, forms: readonly PlainForm[], find: Find<S>, edge?: Edge): S[] {
  let out = find(text, edge)
  if (!hasHidden(text)) return out
  const hasEdges = edge !== undefined || MAY_BE_BLANK.test(text)
  const hasSequence = HAS_SEQUENCE.test(text)
  for (const form of forms) out = united(out, find(form.text, hasEdges ? edgesOf(text, form, edge) : undefined).map((s) => ({ ...s, from: form.start(s.from), to: form.end(s.to) })))
  // What is behind a value goes with it, or it would stand on the mask, or be read as a part of
  // it. But not what can be a blank: that keeps the mask and what follows apart.
  return out.map((s) => {
    let to = s.to
    while (to > s.from + 1) {
      if (HIDDEN_LAST.test(text.slice(to - 2, to))) to -= text.charCodeAt(to - 1) >> 10 === 0x37 ? 2 : 1
      else {
        const sequence = hasSequence ? SEQUENCE_LAST.exec(text.slice(Math.max(s.from + 1, to - MAX_SEQUENCE), to)) : null
        if (!sequence) break
        to -= sequence[0].length
      }
    }
    HIDDEN_HERE.lastIndex = to
    to += HIDDEN_HERE.exec(text)?.[0].length ?? 0
    return to === s.to ? s : { ...s, to }
  })
}
