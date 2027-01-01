// Text without the characters that show as nothing, and where each part of it is in the
// original. For code that looks for a value in text from outside: the search is made in this
// text, and what is found is replaced in the original, with all that is in it.
//
// There are two forms of it, for two purposes. They are not interchangeable:
//
// - WIDE, to HIDE a value: `findForMasking`, `findAsciiForMasking` for addresses, and what they
//   are made of (`formsForMasking`, `hasForms`, `hasHidden`, `lettersOf`). For the masking, and for all else
//   that must not let a listed value out, such as what is sent to another service. Hiding too much is harmless, so it
//   reads a text in every way in which a person could: without all that Unicode calls
//   default-ignorable, control characters, U+FFFD and combining marks. What some programs show
//   as a blank is read both ways, as nothing and as a blank, and each of them by itself: one can
//   be nothing within a value while another one keeps the value apart from what is beside it.
//   Characters that look like one of ASCII, such as full-width digits, are read as that one too.
// - NARROW, to DELETE a record: `formForPurge`. For the purge and its command line tool, and
//   nothing else. A record that isn't listed must never be selected, so there is one form only,
//   the text as a person reads it: without what is certain to take up no width. All else stays
//   and counts as a character: blanks such as the Hangul fillers, control characters, accents,
//   whatever shows in some programs or fonts, such as the soft hyphen, and what only looks like
//   another character.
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
/** Every text with one of them, or with a look-alike, has one of these, and most texts have none, which this says sooner. Not Chinese characters and Korean syllables. */
const MAYBE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u00aa\u00ad-\u33ff\ua4f8-\uabff\ud7b0-\uffff]/
const HAS_SEQUENCE = new RegExp(SEQUENCE)
const SEQUENCES = new RegExp(SEQUENCE, "g")
const SEQUENCE_LAST = new RegExp(`${SEQUENCE}$`)
const LETTER_LAST = /[A-Za-z]/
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
  return formOf(text, out, (add) => {
    for (const m of text.matchAll(re)) add(m.index, m[0], by(m[0]))
  })
}
/** The form `out` of `text`. `each` gives every place where they differ, in order. */
function formOf(text: string, out: string, each: (add: (at: number, match: string, piece: string) => void) => void): PlainForm {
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
    each((at, match, piece) => {
      // One character for another moves nothing.
      if (piece === match || (piece.length === 1 && match.length === 1)) return
      add(at - done, done, false)
      add(piece.length, at, true)
      done = at + match.length
    })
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

/** Where the characters are that Unicode calls another form of one or more in ASCII: full-width, mathematical, raised, in a circle. */
const ALIKE_IN = [
  [0xaa, 0xba], [0x132, 0x133], [0x17f, 0x17f], [0x1c7, 0x1cc], [0x1f1, 0x1f3], [0x2b0, 0x2e3], [0x1d2c, 0x1dbf], [0x2024, 0x2024], [0x2070, 0x209c], [0x20a8, 0x20a8], [0x2100, 0x217f], [0x2460, 0x24ea], [0x2c7c, 0x2c7d],
  [0x3250, 0x33ff], [0xa7f0, 0xa7f9], [0xfb00, 0xfb06], [0xfe10, 0xfe6b], [0xff01, 0xff5e], [0x107a5, 0x107a5], [0x1ccd6, 0x1ccf9], [0x1d400, 0x1d7ff], [0x1f100, 0x1f16c], [0x1f190, 0x1f190], [0x1fbf0, 0x1fbf9],
]
/** Others that a person takes for one, or that a browser takes for the dot of a host name. */
const ALIKE: Record<string, string> = {
  ".": "\u00b7\u06d4\u2022\u2027\u2219\u22c5\u3002\u30fb\ua4f8\ufe12\uff61\uff65",
  ":": "\u02d0\u02f8\u0589\u05c3\u205a\u2236\ua4fd\ua789",
  "-": "\u02d7\u2010\u2011\u2012\u2013\u2014\u2015\u2043\u2212\ufe31\ufe32\ufe58",
}
/** In a row, from the first one on. */
const ALIKE_FROM: [number, string][] = [
  [0x24eb, "11 12 13 14 15 16 17 18 19 20 1 2 3 4 5 6 7 8 9 10 0"], [0x2776, "1 2 3 4 5 6 7 8 9 10 1 2 3 4 5 6 7 8 9 10 1 2 3 4 5 6 7 8 9 10"],
  ...[0x1f150, 0x1f170, 0x1f1e6].map((from): [number, string] => [from, "a b c d e f g h i j k l m n o p q r s t u v w x y z"]),
]
let alike: Map<number, string> | null = null
/** What each of them looks like. Made when the first text needs it. */
function alikes(): Map<number, string> {
  if (alike) return alike
  const as = new Map<number, string>()
  for (const [from, to] of ALIKE_IN) for (let n = from; n <= to; n++) {
    // In brackets is one way to draw it: (1).
    const plain = String.fromCodePoint(n).normalize("NFKC").replace(/^\((.+)\)$/, "$1")
    if (/^[!-~]+$/.test(plain)) as.set(n, plain)
  }
  for (const [plain, all] of Object.entries(ALIKE)) for (const c of all) as.set(c.codePointAt(0)!, plain)
  for (const [from, all] of ALIKE_FROM) for (const [i, plain] of all.split(" ").entries()) as.set(from + i, plain)
  return (alike = as)
}

/** That it is known what kinds of character this one is. */
const SEEN = 1
/** Can show as nothing, or only on the one before it. */
const HIDES = 2
/** Some programs show it as a blank. */
const BLANK = 4
/** An accent or the like: one of those that hide, but not by itself. */
const MARK = 8
/** Looks like one or more characters of ASCII. */
const LOOKS = 16
/** The same, with a letter or digit among them. */
const LETTER = 32
/** Looks like what is between the parts of an address or name. */
const POINT = 64
/** What no value goes on with: a blank, or a Chinese or Japanese character. */
const ENDS = 128
/** One of `HIDDEN`. */
const NOTHING = 256
/** The kinds of every character, once they are known. A scan for all of them at once is much faster than an expression for each. */
let table: Uint16Array | null = null
const IS_HIDDEN = new RegExp(`[${HIDDEN}]`, "u")
const IS_MARK = new RegExp(`[\\p{M}${JAMO}]`, "u")
const IS_END = /[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
function kindsOf(code: number): number {
  table ??= new Uint16Array(0x110000)
  if (table[code]) return table[code]
  const c = String.fromCodePoint(code)
  const looks = alikes().get(code)
  return (table[code] =
    SEEN | (IS_HIDDEN.test(c) ? NOTHING : 0) | (ANY.test(c) ? HIDES : 0) | (MAY_BE_BLANK.test(c) ? BLANK : 0) | (IS_MARK.test(c) ? MARK : 0) | (IS_END.test(c) ? ENDS : 0) |
    (looks === undefined ? 0 : LOOKS | (/[A-Za-z0-9]/.test(looks) ? LETTER : 0) | (/^[.:_-]$/.test(looks) ? POINT : 0)))
}
/**
 * Whether the look-alike of these kinds that ends before `next` is one that a value can have.
 * Without one of them, others such as a full-width comma say nothing. Nor does a dot or dash at
 * the end of a word, or with a Chinese one behind it: that is in every sentence.
 */
const isInValue = (text: string, kind: number, next: number) =>
  (kind & LETTER) !== 0 || ((kind & POINT) !== 0 && next < text.length && !(kindsOf(text.codePointAt(next)!) & ENDS))
/** The kinds of all characters of the text, LETTER also for a POINT that a value can have. None when only ENDS is among them. */
function kindsIn(text: string): number {
  let all = 0
  // Most texts are without all of them once the colours are left out.
  if (!MAYBE.test(text)) return all
  for (let i = 0; i < text.length; ) {
    // Most characters are these, and they are of no kind.
    const unit = text.charCodeAt(i)
    if (unit > 31 && unit < 127) {
      i++
      continue
    }
    const code = text.codePointAt(i)!
    const kind = kindsOf(code)
    i += code > 0xffff ? 2 : 1
    all |= kind
    if (kind & POINT && isInValue(text, kind, i)) all |= LETTER
  }
  return all
}
/** Whether the character with this code can show as nothing by itself. */
export const showsNothing = (code: number): boolean => (kindsOf(code) & NOTHING) !== 0
/** Whether the character with this code can be left out in a form of a text, or be another one there. */
export const mayDiffer = (code: number): boolean => (kindsOf(code) & (HIDES | LOOKS)) !== 0
const mayBeBlank = (text: string) => (kindsIn(text) & BLANK) !== 0

/** The text with what looks like characters of ASCII as those. */
function inAscii(text: string): PlainForm {
  const as = alikes()
  return edited(text, (add) => {
    for (let i = 0; i < text.length; i++) {
      const code = text.codePointAt(i)!
      if (kindsOf(code) & LOOKS) add(i, String.fromCodePoint(code), as.get(code)!)
      if (code > 0xffff) i++
    }
  })
}
/** The text without what shows as nothing. `blanks`: with a blank for each run of it that can show as one. */
function withoutHidden(text: string, blanks: boolean): PlainForm {
  return edited(text, (add) => {
    let from = -1
    let run = 0
    for (let i = 0; i < text.length; ) {
      const code = text.codePointAt(i)!
      const kind = kindsOf(code)
      if (kind & NOTHING) {
        if (from < 0) from = i
        run |= kind
      } else if (from >= 0) {
        add(from, text.slice(from, i), blanks && run & BLANK ? " " : "")
        from = -1
        run = 0
      }
      i += code > 0xffff ? 2 : 1
    }
    if (from >= 0) add(from, text.slice(from), blanks && run & BLANK ? " " : "")
  })
}
/** The form of the text with all that `each` gives replaced. */
function edited(text: string, each: Parameters<typeof formOf>[2]): PlainForm {
  let out = ""
  let done = 0
  each((at, match, piece) => {
    out += text.slice(done, at) + piece
    done = at + match.length
  })
  return formOf(text, out + text.slice(done), each)
}

/** What is known of a text: one text is searched for many values. Each only when it is asked for. */
interface Known {
  text: string
  kinds?: number
  sequence?: boolean
  glued?: boolean
  words?: PlainForm | null
  /** What both of the next two are made of. */
  readings?: PlainForm[]
  /** Those without marks on ASCII characters. */
  bare?: PlainForm[]
  ascii?: PlainForm[]
  all?: PlainForm[]
}
/** Of the last text, and of the one before it: what is encoded in a text is searched in between. */
let last: Known = { text: "" }
let before: Known = last
/** Short ones by themselves: a long text can have many of them encoded in it. */
const SHORT = 256
let short: Known = last
function knownOf(text: string): Known {
  if (text.length < SHORT) return short.text === text ? short : (short = { text })
  if (last.text === text) return last
  const known = before.text === text ? before : { text }
  before = last
  return (last = known)
}
/** The last text that has nothing of what this file is about. */
let clean = ""
function isClean(text: string): boolean {
  if (text === clean) return true
  if (MAYBE.test(text)) return false
  clean = text
  return true
}

const hasKind = (text: string, kind: number): boolean => !isClean(text) && ((knownOf(text).kinds ??= kindsIn(text)) & kind) !== 0
/** Whether the text can be read in more ways than one: with a character that `hasHidden` looks for, or one that looks like another. */
export const hasForms = (text: string): boolean => hasKind(text, HIDES | LETTER)
/** Whether the text has any character that can show as nothing, or only on the one before it. */
export const hasHidden = (text: string): boolean => hasKind(text, HIDES)
const hasSequences = (text: string) => (knownOf(text).sequence ??= HAS_SEQUENCE.test(text))

/** What no value goes on after, whatever it is: with one of these on either side, a value ends or starts there anyway. */
const APART = /^[\s"'`()<>?!,;|{}]?$/
const isApart = (c: string) => c === " " || APART.test(c)
const SEQUENCES_HERE = new RegExp(`(?:${SEQUENCE}|\\x1b)+`, "y")
/** Whether a value can be glued to what is beside it, once the text is without what doesn't show. Colours are mostly around whole words. */
function isGlued(text: string): boolean {
  return hasSequences(text) ? (knownOf(text).glued ??= findGlued(wordsOf(text)?.text ?? text)) : true
}
function findGlued(text: string): boolean {
  for (let at = text.indexOf("\x1b"); at >= 0; at = text.indexOf("\x1b", SEQUENCES_HERE.lastIndex)) {
    SEQUENCES_HERE.lastIndex = at
    SEQUENCES_HERE.test(text)
    if (!isApart(text.charAt(at - 1)) && !isApart(text.charAt(SEQUENCES_HERE.lastIndex))) return true
  }
  return (kindsIn(text.replace(SEQUENCES, "")) & HIDES) !== 0
}

const NONE: PlainForm[] = []
const distinct = (text: string, forms: PlainForm[]) => forms.filter((f, i) => f.text !== text && forms.findIndex((g) => g.text === f.text) === i)

const isBlank = (code: number) => code === 32 || code === 9
/** Base64 goes on over a line break, also when that is written as \n or the like, and with blanks or a ">" beside it. */
const BREAK_BEFORE = /(?:[\r\n>;]|\\[rn]|0[ad])$/i
const BREAK_BEHIND = /^[\r\n\\%&]/
const ESC = 27
/** A date and time by itself, in a colour. Nothing listed fits in it, and in the log of many programs every line starts with one. */
const TIME_HERE = new RegExp(`(?<=^|\\s)(?:${SEQUENCE}){1,4}\\d{4}-\\d\\d-\\d\\d(?:T\\d\\d:\\d\\d:\\d\\d(?:[.,]\\d{1,9})?(?:Z|[+-]\\d\\d:?\\d\\d)?)?(?:${SEQUENCE}){0,4}(?=\\s|$)`, "y")
/**
 * The words of the text that have a character of the kinds that this file is about, with one blank
 * behind each, or null when that is most of it. A value without a blank can only be in another form
 * in one of them, and in most texts with such characters they are few. Line breaks end no word.
 */
function wordsOf(text: string): PlainForm | null {
  const known = knownOf(text)
  return known.words === undefined ? (known.words = findWords(text)) : known.words
}
const CHINESE = /[\u3041-\u9fff]/
/** A Chinese or Japanese character that says nothing in ASCII: what is written in ASCII ends there. */
const isOther = (unit: number) => unit > 0x3040 && unit < 0xa000 && (kindsOf(unit) & (ENDS | HIDES | LOOKS)) === ENDS
/** The same for names or, without what stands before one, for addresses that are written in ASCII. A word ends at a Chinese character too. */
const asciiWordsOf = (text: string, what: "names" | "addresses") => (CHINESE.test(text) ? findWords(text, what) : wordsOf(text))
/** Whether a full-width colon or the like only stands before a word, as in every other line of a Chinese log. No address starts with one colon. */
const isBefore = (text: string, code: number, at: number, next: number) => at > 0 && alikes().get(code) === ":" && isOther(text.charCodeAt(at - 1)) && /[0-9A-Za-z]/.test(text.charAt(next))
function findWords(text: string, ascii?: "names" | "addresses"): PlainForm | null {
  const from: number[] = []
  const to: number[] = []
  let out = ""
  /** Whether the blanks from `a` to `b` keep two words apart. */
  const isGap = (a: number, b: number) => !BREAK_BEFORE.test(text.slice(Math.max(0, a - 2), a)) && !BREAK_BEHIND.test(text.slice(b, b + 1))
  let done = 0
  for (let hit = 0; hit < text.length; ) {
    const unit = text.charCodeAt(hit)
    if (unit > 31 && unit < 127) {
      hit++
      continue
    }
    const code = text.codePointAt(hit)!
    const kind = kindsOf(code)
    const next = hit + (code > 0xffff ? 2 : 1)
    if (!(kind & HIDES) && (!isInValue(text, kind, next) || (ascii === "addresses" && isBefore(text, code, hit, next)))) {
      hit = next
      continue
    }
    if (code === ESC) {
      TIME_HERE.lastIndex = hit
      if (TIME_HERE.test(text)) {
        hit = TIME_HERE.lastIndex
        continue
      }
    }
    let a = hit
    while (a > done) {
      const unit = text.charCodeAt(a - 1)
      if (ascii && isOther(unit)) break
      if (!isBlank(unit)) {
        a--
        continue
      }
      let b = a - 1
      while (b > done && isBlank(text.charCodeAt(b - 1))) b--
      if (isGap(b, a)) break
      a = b
    }
    let b = hit
    while (b < text.length) {
      const unit = text.charCodeAt(b)
      if (ascii && isOther(unit)) break
      if (!isBlank(unit)) {
        b++
        continue
      }
      let end = b + 1
      while (end < text.length && isBlank(text.charCodeAt(end))) end++
      if (isGap(b, end)) break
      b = end
    }
    hit = done = b + 1
    from.push(a)
    to.push(out.length)
    out += text.slice(a, b + 1)
    if (out.length > text.length * 0.75) return null
  }
  const start = (i: number) => {
    let low = 0
    let high = to.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (to[mid] <= i) low = mid
      else high = mid - 1
    }
    return from[low] + i - to[low]
  }
  return { text: out, start, end: (i) => (i ? start(i - 1) + 1 : from[0]) }
}

/** The text in every way in which it can be read. Beside a look-alike a value can end that goes on in ASCII, so what it is counts as well. */
function readingsOf(text: string, kinds: number): PlainForm[] {
  if (!(kinds & LETTER)) return shownOf(text, kinds)
  const folded = inAscii(text)
  return [...shownOf(text, kinds), ...shownOf(folded.text, kinds).map((f) => within(folded, f))]
}
/** The readings without marks on ASCII characters. `kinds`: of the characters of the text, which has marks or not. */
const withoutMarks = (readings: PlainForm[], kinds: number): PlainForm[] =>
  kinds & MARK ? readings.map((f) => within(f, replaced(f.text, ON_ASCII, nothing))) : readings
/** The forms for what is written in ASCII. */
function asciiForms(text: string): PlainForm[] {
  const known = knownOf(text)
  if (known.ascii) return known.ascii
  const words = asciiWordsOf(text, "addresses")
  // Those of the words are among them. With more kinds than there are, a form is there twice, and then left out.
  const kinds = (known.kinds ??= kindsIn(text))
  if (!words) return (known.ascii = distinct(text, (known.bare ??= withoutMarks((known.readings ??= readingsOf(text, kinds)), kinds))))
  return (known.ascii = distinct(words.text, withoutMarks(readingsOf(words.text, kinds), kinds)).map((f) => within(words, f)))
}

/** The text without what shows as nothing, in one to four ways. `kinds`: of its characters. */
function shownOf(text: string, kinds: number): PlainForm[] {
  if (!(kinds & HIDES)) return [{ text, ...SAME }]
  const withoutSequences = HAS_SEQUENCE.test(text) ? text.replace(SEQUENCES, "") : text
  // With nothing else in it, as most output of a terminal, there is one way to read it: a "[" stays before what is behind an ESC, so the text itself says the rest.
  const plain = () => (kinds & BLANK ? [withoutHidden(text, false), withoutHidden(text, true)] : [withoutHidden(text, false)])
  if (withoutSequences === text) return plain()
  const hasBlank = (part: string) => mayBeBlank(part.replace(SEQUENCES, ""))
  const left = kindsIn(withoutSequences)
  return [
    ...(left & HIDES ? plain() : []),
    replaced(text, HIDDEN_ON_TERMINAL, nothing) ?? { text, ...SAME },
    ...(left & BLANK ? [replaced(text, HIDDEN_ON_TERMINAL, (part) => (hasBlank(part) ? " " : "")) ?? { text, ...SAME }] : []),
  ]
}

/**
 * Every form in which the text can be read, for masking, or none when it has none of these characters:
 * - without all that can show as nothing, accents composed
 * - that without general marks which make no letter with what they are on, such as a stroke
 * - with the marks as they are, for a search that knows which of them a name has
 * - without all marks on ASCII characters, for addresses and names that are written with those
 * - the same four with a blank for what can show as one
 * - all of these as a terminal shows them, without the colours and the like
 * - and all again with what looks like characters of ASCII as those
 * Accents that are part of a word stay in the first two. A name to look for has to be in NFC.
 */
export function formsForMasking(text: string): readonly PlainForm[] {
  if (!hasForms(text)) return NONE
  const known = knownOf(text)
  const kinds = known.kinds!
  if (known.all) return known.all
  const readings = (known.readings ??= readingsOf(text, kinds))
  const bare = (known.bare ??= withoutMarks(readings, kinds))
  return (known.all = distinct(text, readings.flatMap((f, i) => {
    if (!(kinds & MARK)) return [f]
    const same = composed(f)
    return [same, within(same, replaced(same.text, GENERAL_MARKS, nothing)), f, bare[i]]
  })))
}

/**
 * The letters and digits of a text without anything that can be left out in one of its forms, in
 * lower case, and look-alikes as what they look like. A name is in a form only when what this makes of the name is in what it makes of
 * the text: a quick way to tell that it isn't. `accents`: also for names that are not in ASCII,
 * which takes longer. Both have to be made in the same way. `words`: only of the words that have
 * another form, for names without a blank in them. In the rest they are as they are.
 */
export function lettersOf(text: string, accents: boolean, words = false): string {
  const hasAlike = hasKind(text, LETTER)
  if (words) text = (accents ? wordsOf(text) : asciiWordsOf(text, "names"))?.text ?? text
  if (hasAlike) text = inAscii(text).text
  const letters = (s: string) => {
    const bare = s.toLowerCase().replace(LEFT_OUT, "")
    // Only now, when no letter has more marks than its own: to put a long run of them in order takes the square of its length.
    return accents ? bare.normalize("NFD").replace(LEFT_OUT, "") : bare
  }
  return HAS_SEQUENCE.test(text) ? `${letters(text)}\n${letters(text.replace(SEQUENCES, ""))}` : letters(text)
}

interface Span {
  from: number
  to: number
}
/**
 * Whether a value can start, or end, at a place in a form, though a letter is directly beside it:
 * a character was left out there that shows as nothing or as a blank. Which of them keeps two values
 * apart, and which is within one, can be another one for each value, so no single form says it.
 */
export type Edge = (at: number, side: "start" | "end") => boolean
/** What looks for values in a text: in order, and `edge` only when the text has such places. `form`: when it is a form of another text. */
export type Find<S extends Span = Span> = (text: string, edge?: Edge, form?: PlainForm) => S[]
/** `outer`: the same for `text` itself, when that is a form too. */
function edgesOf(text: string, form: PlainForm, outer?: Edge): Edge {
  return (at, side) => {
    // Not the start of what follows: other words can be between them.
    const to = form.end(at)
    const from = at > 0 ? form.start(at - 1) : 0
    const beside = text.slice(from, to)
    // In UTF-16 a NUL is behind every letter, and keeps none of them apart.
    const isWide = beside.length === 2 && beside[1] === "\0" && text[side === "start" ? to + 1 : to - 3] === "\0"
    if ((!isWide && (kindsIn(beside) & NOTHING) !== 0) || outer?.(to, side)) return true
    // Without its ESC the rest of a colour is there, and its letter keeps nothing apart.
    if (side === "start" && to > 1 && LETTER_LAST.test(text[to - 1]) && hasSequences(text) && SEQUENCE_LAST.test(text.slice(Math.max(0, to - MAX_SEQUENCE), to))) return true
    // The place can also be before what was left out here.
    const gap = at > 0 ? from + (text.codePointAt(from)! > 0xffff ? 2 : 1) : 0
    return gap < to && outer?.(gap, side) === true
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
export const findAsciiForMasking = <S extends Span>(text: string, find: Find<S>, edge?: Edge): S[] => findIn(text, hasForms(text) ? asciiForms(text) : NONE, find, edge)

function findIn<S extends Span>(text: string, forms: readonly PlainForm[], find: Find<S>, edge?: Edge): S[] {
  let out = find(text, edge)
  if (!hasForms(text)) return out
  const hasEdges = edge !== undefined || (hasKind(text, NOTHING) && isGlued(text))
  for (const form of forms) out = united(out, find(form.text, hasEdges ? edgesOf(text, form, edge) : undefined, form).map((s) => ({ ...s, from: form.start(s.from), to: form.end(s.to) })))
  // What is behind a value goes with it, or it would stand on the mask, or be read as a part of
  // it. But not what can be a blank: that keeps the mask and what follows apart.
  if (!out.length) return out
  const hasSequence = hasSequences(text)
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
