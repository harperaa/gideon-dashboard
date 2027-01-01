// Finds listed values for ./always-mask whose own letters and digits are encoded: as %31, \x31,
// \u0031 or &#49;, or in base64, or that have a character in them which shows as nothing and is
// encoded, in these and a few more ways. This is for masking only: a purge selects nothing by it.
//
// The text is decoded, and searched with the finders for plain text. An attacker chooses the
// text, so all of this takes time in proportion to its length: each part is decoded a fixed
// number of times. Nearly every text has none of it, which is settled first.
import type { AddressSpan } from "@/lib/purge/core"
import { findAsciiForMasking, hasForms, hasHidden, mayDiffer, showsNothing, type Edge, type Find, type findForMasking, type PlainForm } from "@/lib/purge/hidden-chars"

/** Finds listed values in a text, in order. `ip` of a span is its mask. */
export type Finder = Find<AddressSpan>

const NONE: AddressSpan[] = []

// ---- Letters and digits one by one ----

const PERCENT = "%(?:25){0,3}"
const BACKSLASH = `(?:\\\\|${PERCENT}5c)`
/** The characters without a width that have names in HTML, by those in lower case. */
const NAMED: Record<string, string> = {
  shy: "\u00ad", zwj: "\u200d", zwnj: "\u200c", lrm: "\u200e", rlm: "\u200f", zerowidthspace: "\u200b", nobreak: "\u2060",
  negativeverythinspace: "\u200b", negativethinspace: "\u200b", negativemediumspace: "\u200b", negativethickspace: "\u200b",
  applyfunction: "\u2061", af: "\u2061", invisibletimes: "\u2062", it: "\u2062", invisiblecomma: "\u2063", ic: "\u2063",
}
const NAMES = Object.keys(NAMED).join("|")
const AND = `(?:&(?:amp;)?|${PERCENT}26)`
const SEMICOLON = `(?:;|${PERCENT}3b)`
/** An encoded letter, digit, "-", "_" or control character. What is encoded otherwise, such as %2F, the finders for plain text know. */
const CODED = new RegExp(`${PERCENT}(?:3\\d|[46][1-9a-f]|[57][0-9a]|2d|5f|[c-f][0-9a-f]|23|0[0-8bcef]|1[0-9a-f]|7f|u[0-9a-f]{4})|(?:\\\\|5c)(?:[xu][0-9a-f]{2}|[xu]\\{)|&(?:amp;)?#|${AND}(?:${NAMES})${SEMICOLON}`, "i")
/** In this order: UTF-8 bytes above 7F, \x31 or \u0031, \u{31} or \U00000031, &#49; or &#x31;, %31, %u0031, and &shy;. */
const TOKENS = [
  `((?:${PERCENT}[89a-f][0-9a-f])+|(?:${BACKSLASH}{1,4}x[89a-f][0-9a-f]){2,})`,
  `${BACKSLASH}{1,4}(?:x([0-9a-f]{2})|u([0-9a-f]{8}|[0-9a-f]{4})|[xu]\\{0{0,5}([0-9a-f]{1,6})\\})`,
  `${AND}(?:#|${PERCENT}23)(?:0{0,5}(\\d{1,7})|x0{0,4}([0-9a-f]{1,6}))${SEMICOLON}`,
  `${PERCENT}(?:([0-7][0-9a-f])|u([0-9a-f]{4}))`,
  `${AND}(${NAMES})${SEMICOLON}`,
]
const TOKEN_HERE = new RegExp(TOKENS.join("|"), "iy")
const PERCENT_SIGN = 37
const BACKSLASH_SIGN = 92
const ASCII = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code))
/** The value of a hex digit, or 99. */
const hexDigit = (code: number) => (code >= 48 && code < 58 ? code - 48 : (code | 32) >= 97 && (code | 32) < 103 ? (code | 32) - 87 : 99)

// Some ways to write a character can as well be something else: \100.64.0.1 is an address behind
// a backslash, or an "@" and the rest of it, and "=" is mostly just that. So these are read in
// addition to the others and never instead of them.

/** Octal bytes above 177, quoted-printable ones above 7F, \101, \0 or \e, a control character in quoted-printable or a line break that isn't one, &#8203 and &shy without the end. */
const LOOSE_TOKENS = [
  `(?<octal>(?:${BACKSLASH}{1,4}[23][0-7]{2})+|(?:${BACKSLASH}{1,4}0[23][0-7]{2}){2,})`,
  "(?<quoted>(?:=[c-f][0-9a-f](?:=[89ab][0-9a-f]){1,3})+)",
  `${BACKSLASH}{1,4}(?:(?<low>[01][0-7]{2})|(?<nul>0)(?![0-7]{2})|(?<esc>e)(?=\\[))`,
  `=(?:(?<control>ad|0[0-8bcef]|1[a-f]|7f)|(?<soft>\\r?\\n|\\\\{1,4}(?:r\\\\{1,4})?n))`,
  `${AND}(?:(?:#|${PERCENT}23)(?:0{0,5}(?<dec>\\d{1,7})|x0{0,4}(?<hex>[0-9a-f]{1,6}))|(?<shy>shy))`,
]
const LOOSE_TOKEN = new RegExp([...TOKENS, ...LOOSE_TOKENS].join("|"), "gi")
const LOOSE_TOKEN_HERE = new RegExp(LOOSE_TOKEN.source, "iy")
const LOOSE = new RegExp(`(?:\\\\|5[cC])(?:[0-3][0-7]{2}|0|e\\[)|(?:&(?:amp;)?|26)(?:(?:#|%(?:25){0,3}23)[xX]?[0-9a-fA-F]+(?!;|[0-9a-fA-F]|%(?:25){0,3}3[bB])|[sS][hH][yY])|=(?:[c-fC-F][0-9a-fA-F]=[89abAB]|AD|0[0-8BCEF]|1[A-F]|7F|\\r?\\n|\\\\{1,4}[rn])|(?<!%(?:25){0,3}[89a-fA-F][0-9a-fA-F])%(?:25){0,3}[89abAB][0-9a-fA-F]`)
const isLoose = (text: string) => (text.includes("\\") || text.includes("=") || text.includes("&") || text.includes("%")) && LOOSE.test(text)
/** \0 with two digits behind it that can be its own, or a part of what follows: \0113. Not \033[ and \000, which are always one. */
const MAY_BE_NUL = /(?:\\|5c)0(?!00|33(?:\[|%(?:25){0,3}5b))[0-7]{2}/i

const BYTE = new RegExp(`(?:(?:${PERCENT}|${BACKSLASH}{1,4}x|=)([89a-f][0-9a-f])|${BACKSLASH}{1,4}0?([23][0-7]{2}))`, "gi")
/** Encodings within each other that are more than %25 before a percent sign, such as %5C%78%33%31. */
const ROUNDS = 3

export const isCoded = (text: string): boolean => (text.includes("%") || text.includes("\\") || text.includes("&")) && CODED.test(text)

/** What one of the ways in LOOSE_TOKENS stands for, or null when it is most likely none. */
function looseChar(all: string, { low, nul, esc, control, soft, dec, hex, shy }: Record<string, string | undefined>): string | null {
  if (low) return String.fromCharCode(parseInt(low, 8))
  if (nul) return "\0"
  if (esc) return "\x1b"
  // In quoted-printable the letters are capitals. In lower case it is something else: a=added.
  if (control) return /[a-z]/.test(control) ? null : String.fromCharCode(parseInt(control, 16))
  if (soft) return ""
  if (shy) return NAMED.shy
  const code = dec ? Number(dec) : parseInt(hex ?? "", 16)
  return code <= 0x10ffff ? String.fromCodePoint(code) : null
}

interface Decoded {
  text: string
  /** Where each character of it starts in the text before. */
  from: Int32Array
  /** Whether bytes were left as they are, for they are no text. */
  isBroken: boolean
}
/** Of the last `simpleCode`: where it ends, and where the part begins that `Stays` is asked about. At the end when it isn't. */
let simpleEnd = 0
let simpleDigits = 0
/**
 * The character of ASCII that the code at `i` stands for when it is one of %31, \x31, \u0031, &#x31;
 * and &#49;, as nearly all are, or -1. It says the same as TOKENS, in much less time: what those can
 * read in another way, such as %25, which more can follow, is none of these.
 */
function simpleCode(raw: string, i: number): number {
  const start = raw.charCodeAt(i)
  const kind = raw.charCodeAt(i + 1)
  let at = i + 1
  if (start === BACKSLASH_SIGN) {
    at++
    if ((kind | 32) === 117) {
      if (raw.charCodeAt(at) !== 48 || raw.charCodeAt(at + 1) !== 48) return -1
      at += 2
      // With eight digits it can be another one.
      let n = 2
      while (n < 6 && hexDigit(raw.charCodeAt(at + n)) < 16) n++
      if (n === 6) return -1
    } else if ((kind | 32) !== 120) return -1
  } else if (start === 38) {
    if (kind !== 35) return -1
    at++
    if ((raw.charCodeAt(at) | 32) === 120) at++
    else {
      let code = 0
      const first = at
      for (; at < first + 3; at++) {
        const digit = hexDigit(raw.charCodeAt(at))
        if (digit > 9) break
        code = code * 10 + digit
      }
      if (at < first + 2 || raw.charCodeAt(first) === 48 || code > 127 || raw.charCodeAt(at) !== 59) return -1
      simpleEnd = simpleDigits = at + 1
      return code
    }
  } else if (start !== PERCENT_SIGN) return -1
  const high = hexDigit(raw.charCodeAt(at))
  const low = hexDigit(raw.charCodeAt(at + 1))
  if (high > 7 || low > 15) return -1
  const code = high * 16 + low
  simpleEnd = at + 2
  simpleDigits = at
  if (start === PERCENT_SIGN) return code === PERCENT_SIGN || code === 38 || code === BACKSLASH_SIGN ? -1 : code
  if (start === 38) {
    if (!high || raw.charCodeAt(at + 2) !== 59) return -1
    simpleEnd++
    simpleDigits++
  } else if ((kind | 32) === 117) simpleDigits -= 2
  return code
}

/** Whether what the code at `from` to `to` stands for, with this number, is left as it is. */
type Stays = (from: number, to: number, code: number) => boolean
/** The decoded text. `loose`: also what LOOSE_TOKENS has, and with U+FFFD for bytes that are no text, as programs show them. `nul`: with \0 as that, whatever digits are behind it. */
function decodeOnce(raw: string, loose: boolean, nul: boolean, stays?: Stays): Decoded {
  // No code is shorter than what it stands for.
  const from = new Int32Array(raw.length)
  let count = 0
  let text = ""
  let done = 0
  let isBroken = false
  const keep = (to: number) => {
    if (done >= to) return
    text += raw.slice(done, to)
    for (; done < to; done++) from[count++] = done
  }
  const token = loose ? LOOSE_TOKEN_HERE : TOKEN_HERE
  for (let next = 0; next < raw.length; ) {
    // Each of them starts with one of these.
    const start = raw.charCodeAt(next)
    if (start !== PERCENT_SIGN && start !== BACKSLASH_SIGN && start !== 38 && (start !== 61 || !loose)) {
      next++
      continue
    }
    const simple = simpleCode(raw, next)
    if (simple >= 0) {
      const at = next
      next = simpleEnd
      if (simpleDigits < next && stays?.(simpleDigits, next, simple)) continue
      keep(at)
      text += ASCII[simple]
      from[count++] = at
      done = next
      continue
    }
    token.lastIndex = next
    const m = token.exec(raw)
    if (!m) {
      next++
      continue
    }
    next += m[0].length
    const [all, ofHex, x, u, braced, decimal, hex, percent, percentU, name] = m
    const bytes = ofHex ?? m.groups?.octal ?? m.groups?.quoted
    let to = m.index + all.length
    if (bytes) {
      const parts = [...bytes.matchAll(BYTE)]
      const values = Buffer.from(parts.map((p) => (p[1] ? parseInt(p[1], 16) : parseInt(p[2], 8))))
      let chars = values.toString("utf8")
      // U+FFFD can be in the text itself.
      const isText = !chars.includes("\ufffd") || Buffer.from(chars).equals(values)
      if (!isText && m.groups?.quoted) continue
      if (!isText && all[0] === "%" && !loose) {
        isBroken = true
        continue
      }
      // With a backslash, each can also be a character by itself.
      if (!isText) chars = all[0] === "%" || m.groups?.octal ? "\ufffd".repeat(values.length) : values.toString("latin1")
      if (stays?.(m.index, to, 0xff)) continue
      keep(m.index)
      let at = 0
      for (const c of chars) {
        for (let i = 0; i < c.length; i++) from[count++] = m.index + parts[at].index
        at += isText ? Buffer.byteLength(c) : 1
      }
      text += chars
    } else {
      // \U has eight digits, and after the four of \u can be others.
      const isLong = u?.length === 8 && all[all.length - 9] === "U"
      if (u?.length === 8 && !isLong) to -= 4
      const digits = x ?? (isLong ? u : u?.slice(0, 4)) ?? braced ?? hex ?? percent ?? percentU
      const code = decimal ? Number(decimal) : digits ? parseInt(digits, 16) : -1
      if (code > 0x10ffff) continue
      const isNul = nul && m.groups?.low?.[0] === "0"
      if (isNul) to -= 2
      const c = isNul ? "\0" : code >= 0 ? String.fromCodePoint(code) : name ? NAMED[name.toLowerCase()] : looseChar(all, m.groups ?? {})
      if (c === null || (digits && !decimal && stays?.(to - digits.length, to, code))) continue
      keep(m.index)
      text += c
      for (let i = 0; i < c.length; i++) from[count++] = m.index
    }
    done = to
  }
  keep(raw.length)
  return { text, from: from.subarray(0, count), isBroken }
}

interface Reading extends Read {
  isBroken: boolean
  /** Whether a code has digits that were encoded themselves, as %1b in %%31%62. */
  isMixed: boolean
  /**
   * The same text with a code whose digits were encoded themselves left as it is. They can as well be
   * the first ones of a value behind a percent sign: %%31%62%34%64::9 is % and 1b4d::9, or ESC and
   * 4d::9. Each of these codes, or only those of what is no letter, digit or sign of ASCII: null when
   * there are none of those, for then it is this reading again.
   */
  apart: (which: (typeof APART)[number]) => Reading | null
}
/** The other readings of a text that `isMixed`. */
const APART = ["odd", "all"] as const

function decode(raw: string, loose: boolean, nul = false): Reading {
  // All readings start with the same round, which is the longest.
  const first = decodeOnce(raw, loose, nul)
  const read = (which?: (typeof APART)[number]): Reading => {
    let { text, from, isBroken } = first
    let isMixed = false
    let isOdd = false
    for (let n = 1; n < ROUNDS && (isCoded(text) || (loose && isLoose(text))); n++) {
      const outer = from
      const isMix: Stays = (a, b, code) => {
        let isIt = false
        for (let i = a; i < b && !isIt; i++) isIt = (outer[i + 1] ?? raw.length) - outer[i] > 1
        if (!isIt) return false
        const odd = code < 32 || code > 126
        isMixed = true
        isOdd ||= odd
        return which === "all" || (which === "odd" && odd)
      }
      const next = decodeOnce(text, loose, nul, isMix)
      from = next.from.map((i) => outer[i])
      text = next.text
      isBroken ||= next.isBroken
    }
    return { text, at: (i) => from[i] ?? raw.length, isBroken, isMixed, apart: (other) => (other === "odd" && !isOdd ? null : read(other)) }
  }
  return read()
}

/** `out` with `more` beside it, whose places `at` gives in the text that `out` is about. Both are in order. */
export function beside(out: AddressSpan[], more: AddressSpan[], at = (i: number) => i): AddressSpan[] {
  if (!more.length) return out
  const both: AddressSpan[] = []
  let next = 0
  for (const span of more) {
    const from = at(span.from)
    const to = at(span.to)
    while (next < out.length && out[next].to <= from) both.push(out[next++])
    if (next >= out.length || out[next].from >= to) both.push({ from, to, ip: span.ip })
    // Of one that is partly in another, the rest would stay. Then both have one mask.
    else if (from < out[next].from || to > out[next].to) {
      const s = { from: Math.min(from, out[next].from), to: Math.max(to, out[next].to), ip: to > out[next].to ? span.ip : out[next].ip }
      while (next + 1 < out.length && out[next + 1].from < s.to) {
        next++
        if (out[next].to > s.to) [s.to, s.ip] = [out[next].to, out[next].ip]
      }
      out[next] = s
    }
  }
  return both.concat(out.slice(next))
}

/** Every encoded character has one of these, or what looks like one. */
const CODE_CHARS = /[%\\&=\uff05\ufe6a\uff3c\ufe68\uff06\ufe60\uff1d\ufe66\u207c\u208c]/g
const endsWord = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r"
/** What goes on behind a blank: "=" before a line break, and the sequence of a terminal that has no letter so far. */
const GOES_OVER = /(?:=|(?:\x1b|1b|33|\\e|27;?)[^g-tvwyzG-TVWYZ\s]{0,60})$/
const MAX_OVER = 64

interface Words {
  text: string
  /** The places in the original for those from `from` to `to`: more than one where the same word is there again. */
  places: (from: number, to: number) => [from: number, to: number][]
  all: () => [from: number, to: number][]
}
/** The words with a code in them, each once and with a blank behind it: in most texts they are few, and one that is there again says nothing new. */
function codedWords(raw: string): Words {
  const starts: number[] = []
  const from: number[][] = []
  const known = new Map<string, number>()
  let text = ""
  let done = 0
  for (;;) {
    // Set each time, for there is only one of it.
    CODE_CHARS.lastIndex = done
    const hit = CODE_CHARS.exec(raw)?.index ?? -1
    if (hit < 0) break
    const goesOver = (at: number) => GOES_OVER.test(raw.slice(Math.max(done, at - MAX_OVER), at))
    let a = hit
    while (a > done) {
      if (endsWord(raw[a - 1])) {
        let b = a - 1
        while (b > done && endsWord(raw[b - 1])) b--
        if (!goesOver(b)) break
        a = b
      } else a--
    }
    let b = hit
    while (b < raw.length) {
      if (endsWord(raw[b])) {
        if (!goesOver(b)) break
        while (b < raw.length && endsWord(raw[b])) b++
      } else b++
    }
    done = b
    const word = raw.slice(a, b)
    if (!hasForms(word) && !isCoded(word) && !isLoose(word)) continue
    const n = known.get(word)
    if (n !== undefined) from[n].push(a)
    else {
      known.set(word, starts.length)
      starts.push(text.length)
      from.push([a])
      text += `${word} `
    }
  }
  const lengthOf = (n: number) => (starts[n + 1] ?? text.length) - starts[n] - 1
  /** The word with the character at `i`. */
  const wordAt = (i: number) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (starts[mid] <= i) low = mid
      else high = mid - 1
    }
    return low
  }
  return {
    text,
    places: (a, b) => {
      const out: [number, number][] = []
      for (let n = wordAt(a); n < starts.length && starts[n] < b; n++) {
        const [x, y] = [Math.max(0, a - starts[n]), Math.min(lengthOf(n), b - starts[n])]
        if (x < y) for (const start of from[n]) out.push([start + x, start + y])
      }
      return out
    },
    all: () => from.flatMap((places, n) => places.map((a): [number, number] => [a, a + lengthOf(n)])).sort((a, b) => a[0] - b[0]),
  }
}

/** A decoded text, and where each character of it starts in the text before. */
interface Read {
  text: string
  at: (i: number) => number
}
/**
 * The edges in a decoded text. A value can also start or end at a character that shows as nothing
 * and is encoded: where that isn't decoded, there is something else.
 */
function edgesIn({ text, at }: Read, outer: Edge | undefined): Edge | undefined {
  if (!hasHidden(text)) return outer && ((i, side) => outer(at(i), side))
  const isCode = (i: number) => i >= 0 && i < text.length && at(i + 1) - at(i) > 1 && showsNothing(text.charCodeAt(i))
  const isNul = (i: number) => i < 0 || i >= text.length || text[i] === "\0"
  // In UTF-16 a NUL is behind every letter, and keeps none of them apart.
  const isWide = (i: number, step: number) => text[i] === "\0" && isNul(i + step) && isNul(i + 2 * step)
  return (i, side) => outer?.(at(i), side) || (side === "start" ? isCode(i - 1) && !isWide(i - 1, 2) : isCode(i) && !isWide(i, -2))
}

/** Whether an encoded character of the decoded text can be read in more ways than one, such as one that shows as nothing. */
function hasFormInCode({ text, at }: Read): boolean {
  if (!hasForms(text)) return false
  for (let i = 0; i < text.length; ) {
    const c = String.fromCodePoint(text.codePointAt(i)!)
    if ((c > "\x7e" || c < " ") && at(i + c.length) - at(i) > c.length && mayDiffer(c.codePointAt(0)!)) return true
    i += c.length
  }
  return false
}

/** Whether the form has a code that isn't in the text itself. */
function hasNewCode(text: string, form: Pick<PlainForm, "text" | "start">): boolean {
  if (!isCoded(form.text) && !isLoose(form.text)) return false
  for (const m of form.text.matchAll(LOOSE_TOKEN)) {
    const from = form.start(m.index)
    if (text.slice(from, form.start(m.index + m[0].length - 1) + 1) !== m[0]) return true
  }
  return false
}

/** Something to look for. */
export interface Listed {
  find: Finder
  /** `findForMasking`, or the one for what is written in ASCII. */
  inForms: typeof findForMasking<AddressSpan>
  /** A quick check whether it can be in the text at all. */
  mayBeIn?: (text: string) => boolean
  /** Whether a search in this form of a text takes time. For a name, `mayBeIn` says nearly all of it. */
  isWork?: (form: string) => boolean
}

/**
 * How many characters are searched or decoded at most for one text, whose codes can be read in
 * many ways that go on from each other: for each of its own. Counted and not timed, so that it
 * doesn't depend on how busy the computer is. Beyond this and the reserve, all words with a code are masked.
 */
const WORK = 28
/** The same for any text, as if it had this many characters more. */
const LEAST = 50
/** What each search takes beside the length of its text, in characters: for short ones it is most of the time. */
const EACH = 200
/** How much more than its own a text can take, without EACH. */
const MOST_MORE = 32_000
/** For the few short texts that need more: for all texts of a record together, and of an answer. */
const RECORD_WORK = 128_000
const ANSWER_WORK = 12 * RECORD_WORK
/** What is left for the texts of a record beyond their own. */
export interface Reserve {
  left: number
  /** The same for all records of the answer. */
  all: { left: number }
}
/** For another record of the same answer, or for one that is by itself. */
export const newReserve = (all: Reserve["all"] = { left: ANSWER_WORK }): Reserve => ({ left: RECORD_WORK, all })
/** Of a word that wasn't searched nothing is shown. */
export const UNKNOWN_MASK = "***"

/** Texts that were looked at, and at which level: without edges, and with some. A text that turns up again says the same. */
type Seen = [plain: Map<string, number>, withEdges: Map<string, number>]
const nothingSeen = (): Seen => [new Map(), new Map()]
function isNew([plain, withEdges]: Seen, text: string, edge: Edge | undefined, level = 0): boolean {
  if ((withEdges.get(text) ?? Infinity) <= level || (!edge && (plain.get(text) ?? Infinity) <= level)) return false
  ;(edge ? withEdges : plain).set(text, level)
  return true
}

/**
 * Finds listed values with encoded letters or digits, or with an encoded character in them that
 * shows as nothing. The first in the list go first where two find something. For one text of
 * `length` characters and all that is in it, for the limit is for all of that together. What that
 * leaves out comes from the `reserve`, which other texts can have used up: then more is masked. `isWhole`:
 * something on the list has a blank in it, so no word can be looked at by itself. It gives null for
 * a text without any code. `edge` has to say the same for every place, for each word is searched
 * once. `also` puts what it finds in the words with a code to what was found there.
 */
export function codedFinder(listed: Listed[], length: number, isWhole = false, reserve = newReserve()): (raw: string, edge?: Edge, also?: (text: string, found: AddressSpan[]) => AddressSpan[]) => AddressSpan[] | null {
  let left = WORK * (length + LEAST)
  let most = WORK * length + MOST_MORE
  const spend = (text: string) => {
    most -= text.length
    left -= text.length + EACH
    if (left >= 0) return
    reserve.left += left
    reserve.all.left += left
    left = 0
  }
  /** Said once for the text: what comes later can't be searched either, when a part before it wasn't. */
  let isOver = false
  const isDone = () => (isOver ||= most <= 0 || (left <= 0 && (reserve.left <= 0 || reserve.all.left <= 0)))
  /** The texts with an encoded character that has forms itself. */
  const withForms = new Set<string>()
  /**
   * At which level a form of `text` is decoded too, once the text itself was, or 0. Mostly that says
   * nothing new, for what a code stands for is the same in the form. But a character that isn't encoded
   * can be nothing while an encoded one keeps two values apart, which no form of the decoded text
   * says. That needs one level less.
   */
  const levelOf = (text: string, form: PlainForm, level: number) => (hasNewCode(text, form) ? level : withForms.has(text) ? Math.max(level, 2) : 0)
  /** What was found, without and with `edge`. In base64, the same texts are there more than once. */
  const known = [new Map<string, AddressSpan[]>(), new Map<string, AddressSpan[]>()]

  /** What is in `text`. All that turns up on the way has its places in it, so each is searched once. */
  const search = (text: string, edge?: Edge): AddressSpan[] => {
    const [codes, texts] = [nothingSeen(), nothingSeen()]
    const finders = listed.map(({ find, inForms, mayBeIn, isWork }): Finder => {
      const forms = nothingSeen()
      const once: Finder = (form, inner) => {
        if (isDone() || !isNew(forms, form, inner)) return NONE
        if (isWork?.(form)) spend(form)
        return find(form, inner)
      }
      return (t, e) => (mayBeIn && !mayBeIn(t) ? NONE : inForms(t, once, e))
    })
    const inCodes = (raw: string, e: Edge | undefined, level: number): AddressSpan[] => {
      let out = NONE
      let again = isLoose(raw)
      const isStrict = isCoded(raw)
      if (!level || (!isStrict && !again) || isDone() || !isNew(codes, raw, e, level)) return out
      const noted = <T extends Read | null>(decoded: T): T => {
        spend(raw)
        if (decoded && !withForms.has(raw) && hasFormInCode(decoded)) withForms.add(raw)
        return decoded
      }
      const read = (loose: boolean, nul = false) => noted(decode(raw, loose, nul))
      const strict = isStrict ? read(false) : null
      if (strict) again ||= strict.isBroken || isLoose(strict.text)
      const loose = again ? [read(true)] : []
      if (again && MAY_BE_NUL.test(raw)) loose.push(read(true, true))
      if (strict) {
        // What is loose in it is as it was.
        if (withForms.has(raw)) withForms.add(strict.text)
        out = inDecoded(strict, out, e, level)
        if (strict.isMixed) for (const which of APART) {
          const other = noted(strict.apart(which))
          if (other) out = inDecoded(other, out, e, level)
        }
        // Read in one go, what is loose can take in what is only now a digit, or go on after it.
        if (level < ROUNDS && hasNewCode(raw, { text: strict.text, start: strict.at })) out = beside(out, inCodes(strict.text, edgesIn(strict, e), level + 1), strict.at)
      }
      for (const decoded of loose) out = inDecoded(decoded, out, e, level)
      return out
    }
    /** `out` with what is found in the decoded text beside it. */
    const inDecoded = (decoded: Read, out: AddressSpan[], e: Edge | undefined, level: number): AddressSpan[] => {
      const { text: t, at } = decoded
      const inner = edgesIn(decoded, e)
      if (isDone() || !isNew(texts, t, inner, level)) return out
      spend(t)
      for (const find of finders) out = beside(out, find(t, inner), at)
      // A character that shows as nothing can have stood within an escape: %3<U+200B>1.
      if (level >= ROUNDS || !hasForms(t)) return out
      return beside(out, findAsciiForMasking(t, (formText, formEdge, form) => (form ? inCodes(formText, formEdge, levelOf(t, form, level + 1)) : NONE), inner), at)
    }
    return findAsciiForMasking(text, (formText, e, form) => inCodes(formText, e, form ? levelOf(text, form, 1) : 1), edge)
  }

  return (raw, edge, also) => {
    let hasCode = isCoded(raw) || isLoose(raw)
    if (!hasCode && hasForms(raw)) findAsciiForMasking(raw, (form) => {
      hasCode ||= isCoded(form) || isLoose(form)
      return NONE
    })
    if (!hasCode) return null
    const before = also ? undefined : known[edge ? 1 : 0].get(raw)
    if (before) return before
    const words = isWhole ? null : codedWords(raw)
    const text = words?.text ?? raw
    let spans = isDone() ? NONE : search(text, edge)
    if (also && !isDone()) spans = also(text, spans)
    let out = spans
    if (isOver) out = (words?.all() ?? [[0, raw.length]]).map(([from, to]) => ({ from, to, ip: UNKNOWN_MASK }))
    else if (words) out = spans.flatMap(({ from, to, ip }) => words.places(from, to).map(([a, b]) => ({ from: a, to: b, ip }))).sort((a, b) => a.from - b.from)
    if (!also) known[edge ? 1 : 0].set(raw, out)
    return out
  }
}

/**
 * The same for what is left of a text beside the masks of a first search: decoded once and in one
 * way, so it takes little and needs no limit. For a text that `isCoded`, also where the part itself isn't.
 */
export function findCodedOnce(raw: string, finders: Finder[], edge?: Edge): AddressSpan[] {
  const first = decode(raw, false)
  const readings = first.isMixed ? [first, ...APART.flatMap((which) => first.apart(which) ?? [])] : [first]
  return readings.reduce((all, decoded) => {
    const inner = edgesIn(decoded, edge)
    return finders.reduce((out, find) => beside(out, find(decoded.text, inner), decoded.at), all)
  }, NONE)
}

// ---- Base64 ----

// Both alphabets, and no matter where a run of their characters starts: words before it that
// have no other character between them shift it, so it is decoded from each of its first four.

const MIN_RUN = 6
/** Of a longer run the rest is not looked at. */
const MAX_RUN = 1 << 20
const RUN = /[\w+/-]{6,}/g
const RUN_ESCAPED = /(?:[\w+/-]|%(?:25){0,3}2[bf]){6,}/gi
const ESCAPED_CHAR = /%(?:25){0,3}2([bf])/gi
/** A line break, also written as \n, \\r, \x0a, \u000a, %0A or &#10;, or with the backslash of a shell before it. */
export const LINE_BREAK = `\\\\{0,8}[\\r\\n]|(?:\\\\{1,8}|${PERCENT}5[cC])(?:[rn]|x0[aAdD]|u000[aAdD])|${PERCENT}0[aAdD]|&(?:amp;)?#(?:1[03]|[xX]0?[aAdD]);`
const HAS_BREAK = new RegExp(LINE_BREAK)
const BREAK = new RegExp(LINE_BREAK, "g")
const BREAK_HERE = new RegExp(LINE_BREAK, "y")
const REAL_BREAK = /[\r\n]/g
/** Every break that is written in another way has one of these. As plain searches, for every string comes through here. */
const mayEscape = (text: string) => text.includes("\\") || text.includes("%") || text.includes("&#") || text.includes("&amp;#")
const mayBreak = (text: string) => text.includes("\n") || text.includes("\r") || mayEscape(text)
const ESCAPED_HERE = /%(?:25){0,3}2[bf]/iy
/** The end of an escape that stands before a run: %3D is no part of it. */
const HEAD = /^(?:25){0,3}[0-9a-f]{2}/i
const PADDING = /(?:=|%(?:25){0,3}3d){1,2}/iy
const LEVELS = 2
/** Shorter readable parts of other data say nothing. */
const MIN_TEXT = 6
const MIN_CHARS = 4

const VALUE = new Uint8Array(128)
;[..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].forEach((c, i) => (VALUE[c.charCodeAt(0)] = i))
VALUE["-".charCodeAt(0)] = 62
VALUE["_".charCodeAt(0)] = 63
const IN_PIECE = VALUE.map((n, code) => (n || code === "A".charCodeAt(0) ? 1 : 0))
/** Characters of a text. NUL, for UTF-16 has it between them. Other control characters are in `mixedParts`. */
const READABLE = new Uint8Array(256)
for (let i = 0x20; i < 0x7f; i++) READABLE[i] = 1
for (const c of "\0\t\n\r\x1b") READABLE[c.charCodeAt(0)] = 1

/** Whether the four characters from `i` on are three of a readable text. */
function groupReadable(s: string, i: number): boolean {
  const b = VALUE[s.charCodeAt(i + 1)]
  if (!READABLE[(VALUE[s.charCodeAt(i)] << 2) | (b >> 4)]) return false
  const c = VALUE[s.charCodeAt(i + 2)]
  return READABLE[((b & 15) << 4) | (c >> 2)] === 1 && READABLE[((c & 3) << 6) | VALUE[s.charCodeAt(i + 3)]] === 1
}
/** Whether two groups in a row are readable, which is rare when it isn't base64 of a text. */
function looksReadable(s: string, start: number): boolean {
  // Of two neighbours, one is among every second group. Only beside a readable one is another looked at.
  for (let i = start + 4; i + 3 < s.length; i += 8) {
    if (groupReadable(s, i) && (groupReadable(s, i - 4) || (i + 7 < s.length && groupReadable(s, i + 4)))) return true
  }
  return false
}
/** Too short for that: then all of it has to be. */
const isShort = (s: string) => s.length < 12
/** Whether `s` can be base64 of a text when it is read from character `phase` on. */
const mayRead = (s: string, phase: number) => (phase === 0 && isShort(s) ? groupReadable(s, 0) : looksReadable(s, phase))

/** Whether `b` can be the second byte of a character in UTF-8 that starts with `lead`. */
const goesOn = (lead: number, b: number) => (b & 0xc0) === 0x80 && (lead === 0xe0 ? b >= 0xa0 : lead === 0xed ? b < 0xa0 : lead === 0xf0 ? b >= 0x90 : lead !== 0xf4 || b < 0x90)
/** How many bytes the character at `i` has when it is well-formed UTF-8, or 0. */
function sizeAt(bytes: Buffer, i: number): number {
  const b = bytes[i]
  if (b < 0x80) return READABLE[b]
  const size = b >= 0xc2 && b < 0xe0 ? 2 : b >= 0xe0 && b < 0xf0 ? 3 : b >= 0xf0 && b < 0xf5 ? 4 : 0
  if (size && !goesOn(b, bytes[i + 1])) return 0
  for (let k = 2; k < size; k++) if ((bytes[i + k] & 0xc0) !== 0x80) return 0
  return size
}

/** Fewer readable bytes at an end are there by chance too often. */
const MIN_END = 4
/** Whether the bytes end in a readable text, of which the last character can be cut. */
export function endsReadable(bytes: Buffer): boolean {
  for (let from = Math.max(0, bytes.length - MIN_END - 3); from <= bytes.length - MIN_END; from++) {
    let i = from
    for (let size = 1; i < bytes.length && size; i += size) size = sizeAt(bytes, i)
    if (i >= bytes.length || (i > from && bytes[i] >= 0xc2 && bytes.length - i < 4)) return true
  }
  return false
}

/** The readable parts of the bytes. */
function readableParts(bytes: Buffer): [number, number][] {
  const out: [number, number][] = []
  let start = 0
  for (let i = 0; i <= bytes.length; ) {
    const size = i < bytes.length ? sizeAt(bytes, i) : 0
    if (size) {
      i += size
      continue
    }
    if (i - start >= MIN_TEXT || (start === 0 && i === bytes.length && i >= MIN_CHARS)) out.push([start, i])
    start = ++i
  }
  return out
}

const isJoint = (c: string) => c === "/" || c === "-" || c === "_" || c === "+"

/** Finds listed values in a decoded text, in any other form. In any order. */
export type Locate = (text: string, edge?: Edge) => { from: number; to: number }[]
const ANYWHERE: Edge = () => true
type Range = [from: number, to: number]
const NOWHERE: Range[] = []

const MIN_MIXED = Math.ceil(((MIN_TEXT + 1) * 8) / 6)
const SHOWN = 1
const CONTROL = 2
const NUL = 3
/** By each byte: one of these, 4 to 6 for the first of 2 to 4 bytes of UTF-8, or 0 for what no value goes on after. */
const KIND = Uint8Array.from({ length: 256 }, (_, b) =>
  b === 0 ? NUL : "\t\n\r".includes(String.fromCharCode(b)) ? 0 : b < 0x20 || b === 0x7f ? CONTROL : b < 0x7f ? SHOWN : b < 0xc2 ? 0 : b < 0xe0 ? 4 : b < 0xf0 ? 5 : b < 0xf5 ? 6 : 0)

// Every run of base64 is asked for parts as below, and most bytes of other data have none. A table
// says so much sooner than a look at each byte: for each state of the part so far, and each byte
// behind it, it has the next state.

/** The state in which all bytes so far are in one part, of which fewer are enough. From here on, all are. */
const ALL = 96
/** The state with which it can be such a part. */
const MIXED = 2 * ALL
const PART_STEPS = (() => {
  const steps = new Uint8Array((MIXED + 1) * 256).fill(MIXED)
  const lengths = MIN_TEXT + 2
  /** `length`: of the part, in bytes. `has`: 1 with a control character, 2 with one beyond ASCII. `more`: how many bytes of a character are still to come. */
  const state = (length: number, has: number, more: number) => (Math.min(length, lengths - 1) * 3 + has) * 4 + more
  for (let from = 0; from < MIXED; from++) {
    const isAll = from >= ALL
    const more = from % 4
    const has = Math.floor(from / 4) % 3
    const length = Math.floor((from % ALL) / 12)
    for (let b = 0; b < 256; b++) {
      const goes = more > 0 && (b & 0xc0) === 0x80
      const kind = goes ? 0 : KIND[b]
      // Another byte in a character that isn't complete ends the part, and can start the next.
      const isSame = goes || (!more && kind > 0)
      const n = (isSame ? length : 0) + (goes || kind ? 1 : 0)
      const now = goes ? (more === 1 ? 2 : has) : Math.max(isSame ? has : 0, kind === CONTROL ? 1 : 0)
      const least = isAll && isSame ? MIN_CHARS : MIN_TEXT
      const isMixed = (now === 1 && n > least) || (now === 2 && n >= least)
      const next = goes ? state(n, now, more - 1) : kind ? state(n, now, kind >= 4 ? kind - 3 : 0) : 0
      steps[(from << 8) | b] = isMixed ? MIXED : (isAll && isSame ? ALL : 0) + next
    }
  }
  return steps
})()
/** What the characters of the last run stand for: it is read from four of them on. */
let sixBits = new Uint8Array(256)
let sixBitsOf = ""
/** False only when `mixedParts` has nothing for it, which has to be long enough for one. */
function mayMix(s: string, phase: number): boolean {
  if (s !== sixBitsOf) {
    if (sixBits.length < s.length) sixBits = new Uint8Array(2 * s.length)
    for (let i = 0; i < s.length; i++) sixBits[i] = VALUE[s.charCodeAt(i)]
    sixBitsOf = s
  }
  let state = ALL
  let i = phase
  for (; i + 3 < s.length; i += 4) {
    const four = (sixBits[i] << 18) | (sixBits[i + 1] << 12) | (sixBits[i + 2] << 6) | sixBits[i + 3]
    state = PART_STEPS[(PART_STEPS[(PART_STEPS[(state << 8) | (four >> 16)] << 8) | ((four >> 8) & 0xff)] << 8) | (four & 0xff)]
    if (state === MIXED) return true
  }
  // One or two bytes more.
  if (i + 1 < s.length) state = PART_STEPS[(state << 8) | (sixBits[i] << 2) | (sixBits[i + 1] >> 4)]
  if (i + 2 < s.length) state = PART_STEPS[(state << 8) | ((sixBits[i + 1] & 15) << 4) | (sixBits[i + 2] >> 2)]
  return state === MIXED
}

/**
 * The parts of what `s` says from character `phase` on that are readable but for control
 * characters in them, or, unless all readable parts are looked at anyway (`readable`), for
 * characters beyond ASCII: with one of those after every letter it doesn't look like a text.
 * Half of all bytes are one or the other, so this looks at every run of base64 without decoding
 * it, and other bytes give few parts.
 */
function mixedParts(s: string, phase: number, readable: boolean): Range[] {
  let out = NOWHERE
  // Most runs are words: too short for such a part, which has a control character more than MIN_TEXT. But all of one can be a value.
  const short = s.length - phase < MIN_MIXED
  if (short ? phase : !mayMix(s, phase)) return out
  let start = 0
  let shown = 0
  let controls = 0
  /** Characters of more than one byte. */
  let wide = 0
  let more = 0
  /** The first byte of one, when its second is next. */
  let lead = 0
  let leadAt = 0
  let at = 0
  let bits = 0
  let value = 0
  // The last turn is for the end of the last part. That end is in the loop and no function, for every word comes through here.
  for (let i = phase; ; i++) {
    const isLast = i >= s.length
    let b = 0
    let kind = 0
    let end = -1
    if (isLast) end = more ? leadAt : at
    else {
      value = ((value << 6) | VALUE[s.charCodeAt(i)]) & 0xffff
      bits += 6
      if (bits < 8) continue
      bits -= 8
      b = (value >> bits) & 0xff
      if (more) {
        if (lead ? goesOn(lead, b) : (b & 0xc0) === 0x80) {
          lead = 0
          if (!--more) wide++
          at++
          continue
        }
        // What this byte is can start after the one that went nowhere.
        end = leadAt
      }
      kind = KIND[b]
      if (!kind && end < 0) end = at
      if (short && end >= 0) return out
    }
    if (end >= 0) {
      const isAll = start === 0 && end === at && at >= MIN_CHARS
      if ((controls && shown >= (isAll ? MIN_CHARS : MIN_TEXT)) || (wide && !readable && (isAll || end - start >= MIN_TEXT))) {
        if (out === NOWHERE) out = []
        out.push([start, end])
      }
      if (isLast) return out
      shown = controls = wide = more = lead = 0
      start = kind ? at : at + 1
    }
    if (kind === SHOWN) shown++
    else if (kind === CONTROL) controls++
    else if (kind >= 4) {
      more = kind - 3
      lead = b
      leadAt = at
    }
    at++
  }
}
const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]+/g

/** By each unit of UTF-16:1 for a character with a NUL as its other byte, 2 for one that shows as nothing, looks like another or can be half of such a one, 0 for all others. */
let units: Uint8Array | null = null
const unitTable = () => (units ??= Uint8Array.from({ length: 0x10000 }, (_, u) => ((u >= 0xd800 && u < 0xe000) || hasForms(String.fromCharCode(u)) ? 2 : u >= 0x20 && u < 0x100 ? 1 : 0)))

/**
 * The bytes of values in UTF-16 that have characters between them which show as nothing. Without
 * those, valuesIn finds them: their second byte is a NUL. Bytes that are something else hardly
 * ever have a few such units in a row, so nearly all of them are only looked at once.
 */
function wideValues(bytes: Buffer, locate: Locate): Range[] {
  if (!bytes.includes(0)) return NOWHERE
  const table = unitTable()
  const out: Range[] = []
  for (const first of [0, 1]) {
    for (const low of [0, 1]) {
      let shown = 0
      let hidden = 0
      for (let i = first; ; i += 2) {
        const kind = i + 1 < bytes.length ? table[bytes[i + low] | (bytes[i + 1 - low] << 8)] : 0
        if (kind === 1) shown++
        else if (kind === 2) hidden++
        else {
          if (hidden && shown >= 2) {
            const start = i - 2 * (shown + hidden)
            const part = bytes.subarray(start, i)
            for (const { from, to } of locate((low ? Buffer.from(part).swap16() : part).toString("utf16le"))) out.push([start + 2 * from, start + 2 * to])
          }
          shown = hidden = 0
          if (i + 1 >= bytes.length) break
        }
      }
    }
  }
  return out
}

/** The bytes that the found values have in the readable part `a` to `b`. */
function valuesIn(bytes: Buffer, a: number, b: number, locate: Locate): Range[] {
  const text = bytes.toString("utf8", a, b)
  // The NULs of UTF-16 are among the characters that it looks behind.
  const spans = locate(text)
  if (!spans.length) return []
  if (text.length === b - a) return spans.map(({ from, to }) => [a + from, a + to])
  const at: number[] = []
  let byte = a
  for (const c of text) {
    for (let i = 0; i < c.length; i++) at.push(byte)
    byte += Buffer.byteLength(c)
  }
  at.push(b)
  return spans.map(({ from, to }) => [at[from], at[to]])
}

/**
 * Where the base64 with a listed value is in `s`, in order: of each line that has a part of
 * the value, all of it but for the words of a path before or after the base64. Nor what only a
 * character that doesn't show keeps apart from it (`edge`, by the line and the place in `s`):
 * that can be the end of another value, of which the rest would stay.
 */
function inRun(s: string, inLines: readonly Range[] | null, locate: Locate, edge?: (line: number, i: number, side: "start" | "end") => boolean): Range[] {
  let found: Map<number, Range[]> | null = null
  for (let phase = 0; phase < 4; phase++) {
    const readable = mayRead(s, phase)
    const mixed = mixedParts(s, phase, readable)
    if (!readable && !mixed.length) continue
    // Few runs come this far.
    const lines = inLines ?? [[0, s.length]]
    const single = lines.length === 1
    found ??= new Map()
    const bytes = Buffer.from(phase ? s.slice(phase) : s, "base64")
    let done = 0
    let line = 0
    const parts: [number, number, Range[]?][] = []
    if (readable) {
      for (const [a, b] of readableParts(bytes)) parts.push([a, b])
      const wide = wideValues(bytes, locate)
      if (wide.length) parts.push([0, bytes.length, wide])
    }
    for (const [a, b] of mixed) {
      // First without them, which is one search instead of several.
      if (!locate(bytes.toString("utf8", a, b).replace(CONTROL_CHARS, ""), ANYWHERE).length) continue
      const values = valuesIn(bytes, a, b, locate)
      if (values.length) parts.push([a, b, values])
    }
    for (const [a, b, values] of parts) {
      const start = phase + Math.floor(a / 3) * 4
      const end = Math.min(s.length, phase + Math.ceil(b / 3) * 4)
      if (values) line = done = 0
      if (single && end <= done) continue
      while (lines[line][1] <= start) line++
      for (const [x, y] of (values ?? valuesIn(bytes, a, b, locate)).sort((p, q) => p[0] - q[0])) {
        // The characters that have a bit of the value.
        const first = phase + Math.floor((x * 8) / 6)
        const last = phase + Math.floor((y * 8 - 1) / 6)
        while (lines[line][1] <= first) line++
        for (let n = line; n < lines.length && lines[n][0] <= last; n++) {
          const [from, to] = lines[n]
          let ranges = found.get(n)
          if (!ranges) found.set(n, (ranges = []))
          const known = ranges[ranges.length - 1]
          if (known && known[0] <= Math.max(from, first) && known[1] >= Math.min(to, last + 1)) continue
          const r: Range = [Math.max(from, first), Math.min(to, last + 1)]
          // An edge counts where the base64 can start or end: it has groups of four, and is readable from there. Else it is within what is glued to it.
          const isStart = (i: number) => edge !== undefined && i >= start && (i - phase) % 4 === 0 && edge(n, i, "start")
          const isEnd = (i: number) => edge !== undefined && i <= end && edge(n, i, "end")
          // Not again over what is masked: a run can have many values.
          while (r[0] > from && (r[0] > start || !isJoint(s[r[0] - 1])) && !isStart(r[0])) r[0] = known && known[0] < r[0] && known[1] >= r[0] ? known[0] : r[0] - 1
          while (r[1] < to && (r[1] < end || !isJoint(s[r[1]])) && !isEnd(r[1])) r[1]++
          if (single && r[0] === from && r[1] === to) return [r]
          ranges.push(r)
          done = r[1]
        }
      }
    }
  }
  if (!found?.size) return NOWHERE
  return [...found].sort((a, b) => a[0] - b[0]).flatMap(([, ranges]) => ranges.sort((a, b) => a[0] - b[0]))
}

/** Pieces of base64 with only line breaks between them, as one text. */
interface Joined {
  text: string
  lines: Range[]
  /** Where character `i`, or the end, of line `n` is in the raw text. */
  at: (n: number, i: number) => number
}

const isBlank = (c: string) => c === " " || c === "\t"

const GAP = new RegExp(`^(?:${LINE_BREAK}|[ \\t>])+$`)
/** Whether nothing but a line break is between two lines of base64. */
export const isLineGap = (text: string): boolean => GAP.test(text) && HAS_BREAK.test(text)

/** Where the characters of a piece with %2B or %2F start in the raw text. */
function startsOf(raw: string, from: number, to: number): number[] {
  const out: number[] = []
  let done = from
  for (const m of raw.slice(from, to).matchAll(ESCAPED_CHAR)) {
    for (; done <= from + m.index; done++) out.push(done)
    done = from + m.index + m[0].length
  }
  for (; done < to; done++) out.push(done)
  return out
}

function join(raw: string, pieces: Range[]): Joined {
  const lines: Range[] = []
  let text = ""
  for (const [from, to] of pieces) {
    const piece = raw.slice(from, to)
    const start = text.length
    text += piece.includes("%") ? piece.replace(ESCAPED_CHAR, (_, c: string) => (c === "b" || c === "B" ? "+" : "/")) : piece
    lines.push([start, text.length])
  }
  // Most have no value in them, so this is worked out only when asked for.
  let known = -1
  let starts: number[] = []
  const at = (n: number, i: number) => {
    const [from, to] = pieces[n]
    const [a, b] = lines[n]
    if (to - from === b - a) return from + i - a
    if (known !== n) [known, starts] = [n, startsOf(raw, from, to)]
    return starts[i - a] ?? to
  }
  return { text, lines, at }
}

/** All the base64 that goes on over line breaks, however long the lines are. */
function* joinedRuns(raw: string): Generator<Joined> {
  /** Before it, all is done. */
  let pos = 0
  const escapes = mayEscape(raw)
  const breakHere = () => {
    const c = raw[pos]
    if (c === "\n" || c === "\r") {
      pos++
      return true
    }
    if (c !== "\\" && c !== "%" && c !== "&") return false
    BREAK_HERE.lastIndex = pos
    if (!BREAK_HERE.test(raw)) return false
    pos = BREAK_HERE.lastIndex
    return true
  }
  for (;;) {
    // The expressions are set each time, for a text within the text is looked at in between.
    let start: number
    let next: number
    if (escapes) {
      BREAK.lastIndex = pos
      const m = BREAK.exec(raw)
      if (!m) return
      start = m.index
      next = BREAK.lastIndex
    } else {
      REAL_BREAK.lastIndex = pos
      if (!REAL_BREAK.test(raw)) return
      next = REAL_BREAK.lastIndex
      start = next - 1
    }
    let to = start
    while (to > pos && isBlank(raw[to - 1])) to--
    let from = to
    while (from > pos) {
      if (!IN_PIECE[raw.charCodeAt(from - 1)]) {
        ESCAPED_HERE.lastIndex = from - 1
        if (raw[from - 1] !== "%" || !ESCAPED_HERE.test(raw)) break
      }
      from--
    }
    pos = next
    // The end of an escape is no part of it, as below.
    if (raw[from - 1] === "%") from += HEAD.exec(raw.slice(from, Math.min(to, from + 8)))?.[0].length ?? 0
    if (from >= to || to - from > MAX_RUN) continue
    let pieces: Range[] = [[from, to]]
    let size = to - from
    do {
      // After a break, a shell that asks for more has a ">".
      do {
        while (isBlank(raw[pos]) || raw[pos] === ">") pos++
      } while (breakHere())
      let end = pos
      for (;;) {
        if (IN_PIECE[raw.charCodeAt(end)]) end++
        else {
          ESCAPED_HERE.lastIndex = end
          if (raw[end] !== "%" || !ESCAPED_HERE.test(raw)) break
          end = ESCAPED_HERE.lastIndex
        }
      }
      if (end === pos) break
      if (size + end - pos > MAX_RUN) {
        if (pieces.length > 1) yield join(raw, pieces)
        pieces = []
        size = 0
      }
      if (end - pos <= MAX_RUN) {
        pieces.push([pos, end])
        size += end - pos
      }
      pos = end
      while (isBlank(raw[pos])) pos++
    } while (breakHere())
    if (pieces.length > 1 && size >= MIN_RUN && !(pieces.length === 2 && isNoText(raw, pieces[0], pieces[1]))) yield join(raw, pieces)
  }
}

/** Of two pieces: the last word of a line and the first of the next, as in nearly every output, are settled here. */
function isNoText(raw: string, [a, b]: Range, [c, d]: Range): boolean {
  const text = raw.slice(a, b) + raw.slice(c, d)
  if (text.includes("%")) return false
  // Each piece was looked at by itself, so of the parts of other data only one that goes over from the first to the second says more.
  // By itself the second is read in whole groups, for which up to three of its characters are left out: a part that starts there counts too.
  // A short one was only looked at from its first character on (mixedParts), so there every part counts.
  // And the letter of an escaped break is before the second one then, which only this keeps out of the mask.
  const isAny = IN_PIECE[raw.charCodeAt(c - 1)] === 1 || [b - a, d - c].some((n) => n >= MIN_MIXED - 2 && n < MIN_MIXED + 3)
  const goesOver = (phase: number) =>
    mixedParts(text, phase, false).some(([from, to]) => isAny || (phase + Math.floor((from * 8) / 6) < b - a + 3 && phase + Math.ceil((to * 8) / 6) > b - a))
  for (let phase = 0; phase < 4; phase++) if (mayRead(text, phase) || goesOver(phase)) return false
  return true
}

/**
 * The lines of one base64 alone, when there are other words on the lines before or after it:
 * they are all of one length, and the last can be shorter. Else a letter of what follows could
 * be read as a part of a value at the end. `shorter`: without the shorter one, which can be the
 * word after it.
 */
function* evenLines({ text, lines, at }: Joined, shorter: boolean): Generator<Joined> {
  const length = (n: number) => lines[n][1] - lines[n][0]
  const part = (first: number, n: number): Joined => {
    const start = lines[first][0]
    return { text: text.slice(start, lines[n - 1][1]), lines: lines.slice(first, n).map(([a, b]) => [a - start, b - start]), at: (k, i) => at(first + k, start + i) }
  }
  for (let first = 0, n = 1; n <= lines.length; n++) {
    if (n < lines.length && length(n) <= length(n - 1) && length(n - 1) === length(first)) continue
    if (!shorter && n - first > 1 && n - first < lines.length) yield part(first, n)
    if (shorter && n - first > 2 && length(n - 1) < length(first)) yield part(first, n - 1)
    first = n
  }
}

const BREAK_AT_END = new RegExp(`(?:${LINE_BREAK})$`)

/** All of both, in order. The letters of an escaped break before a line in `out` stay out. */
function merged(raw: string, out: AddressSpan[], more: AddressSpan[]): AddressSpan[] {
  if (!out.length || !more.length) return out.length ? out : more
  const all: AddressSpan[] = []
  let next = 0
  for (const s of more) {
    while (next < out.length && out[next].to < s.from) all.push(out[next++])
    const same = out[next]
    if (same && same.from > s.from && same.from - s.from <= 5 && same.to >= s.to && BREAK_AT_END.test(raw.slice(Math.max(0, s.from - 12), same.from))) continue
    if (!same || same.from > s.to) all.push(s)
    else out[next] = { ...same, from: Math.min(same.from, s.from), to: Math.max(same.to, s.to) }
  }
  return all.concat(out.slice(next)).reduce<AddressSpan[]>((list, s) => {
    const last = list[list.length - 1]
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to)
    else list.push({ ...s })
    return list
  }, [])
}

/** Where the lines with a part of a value are in the raw text. */
function spansOf(raw: string, { text, lines, at }: Joined, locate: Locate, mask: string, edge?: Edge): AddressSpan[] {
  const ranges = inRun(text, lines, locate, edge && ((n, i, side) => edge(at(n, i), side)))
  if (!ranges.length) return NONE
  const out: AddressSpan[] = []
  let line = 0
  for (const [a, b] of ranges) {
    while (lines[line][1] <= a) line++
    const from = at(line, a)
    let to = at(line, b)
    PADDING.lastIndex = to
    if (b === text.length) to += PADDING.exec(raw)?.[0].length ?? 0
    const last = out[out.length - 1]
    if (last && from <= last.to) last.to = Math.max(last.to, to)
    else out.push({ from, to, ip: mask })
  }
  return out
}

/** Base64 that has a listed value in it: line by line, and as what the lines say together. */
export function findBase64(raw: string, locate: Locate, mask: string, edge?: Edge, level = 1): AddressSpan[] {
  if (raw.length < MIN_RUN) return NONE
  const inside: Locate = level < LEVELS ? (text, edge) => {
    const found = locate(text, edge)
    const deeper = findAsciiForMasking(text, (form) => findBase64(form, locate, mask, undefined, level + 1))
    return found.length && deeper.length ? [...found, ...deeper] : found.length ? found : deeper
  } : locate
  const alone = inLines(raw, inside, mask, edge)
  if (!mayBreak(raw)) return alone
  const together: AddressSpan[] = []
  for (const joined of joinedRuns(raw)) {
    let spans = spansOf(raw, joined, inside, mask, edge)
    // Merged once for all parts, or many parts with a value each would take too long.
    if (joined.lines.length > 2) for (const shorter of [false, true]) {
      const inParts: AddressSpan[] = []
      for (const part of evenLines(joined, shorter)) for (const span of spansOf(raw, part, inside, mask, edge)) inParts.push(span)
      spans = merged(raw, spans, inParts)
    }
    for (const span of spans) together.push(span)
  }
  return merged(raw, together, alone)
}

/** Every event has some, and as base64 they say nothing. */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Within runs of the characters, each on one line. */
function inLines(raw: string, locate: Locate, mask: string, edge?: Edge): AddressSpan[] {
  let out = NONE
  const runs = raw.includes("%") ? RUN_ESCAPED : RUN
  let next = 0
  for (;;) {
    // Set each time, for a run within a run is looked for with the same expression.
    runs.lastIndex = next
    const m = runs.exec(raw)
    if (!m) return out
    const { 0: run, index } = m
    next = index + run.length
    let s = run.length > MAX_RUN ? run.slice(0, MAX_RUN) : run
    let at = (i: number) => index + i
    if (s.includes("%")) {
      const from: number[] = []
      let text = ""
      let done = 0
      const keep = (to: number) => {
        text += s.slice(done, to)
        for (; done < to; done++) from.push(index + done)
      }
      for (const m of s.matchAll(ESCAPED_CHAR)) {
        keep(m.index)
        text += m[1].toLowerCase() === "b" ? "+" : "/"
        from.push(index + m.index)
        done = m.index + m[0].length
      }
      keep(s.length)
      const end = index + s.length
      s = text
      at = (i) => from[i] ?? end
    }
    const head = raw[index - 1] === "%" ? (HEAD.exec(s)?.[0].length ?? 0) : 0
    if (head) s = s.slice(head)
    if (s.length < MIN_RUN || (s.length === 36 && UUID.test(s))) continue
    for (const [a, b] of inRun(s, null, locate, edge && ((_, i, side) => edge(at(head + i), side)))) {
      const from = at(head + a)
      let to = at(head + b)
      PADDING.lastIndex = to
      if (b === s.length) to += PADDING.exec(raw)?.[0].length ?? 0
      if (out === NONE) out = []
      const last = out[out.length - 1]
      if (last && from <= last.to) last.to = Math.max(last.to, to)
      else out.push({ from, to, ip: mask })
    }
  }
}
