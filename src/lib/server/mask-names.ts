// Finds a listed host name in a text for ./always-mask, with the names below it. Like
// ./mask-addresses, this is for masking only: a purge selects nothing by host name.
//
// A letter or digit directly beside it makes it another, longer name, unless that character
// belongs to an escape: %2Fexample.com, but not 2Fexample.com. "_" is in no registered name.
// "-" is: my-example.com belongs to somebody else. Below a name of three or more labels it is
// most likely the same owner's, so my-host.example.com is masked for host.example.com.
//
// Each place where the name itself stands is looked at once, and what is around it only up
// to a fixed length, so the time grows with the length of the text and no faster.
import type { AddressSpan } from "@/lib/purge/core"
import { hasHidden, type Edge, type Find } from "@/lib/purge/hidden-chars"
import { DOT, ESCAPE, MAX_DOT, MAX_ESCAPE, OCTAL, SHORT_ESCAPE } from "./mask-addresses"

const MAX_LABELS = 8
const MAX_LABEL = 63
const DOT_BEFORE = new RegExp(`${DOT}$`, "i")
/** A colour or another terminal sequence ends in a letter: ESC[31m, or %1B%5B31m when it is percent-encoded. */
const TERMINAL = /(?:\x1b|%(?:25){0,3}1b|(?:\\|%(?:25){0,3}5c)(?:x1b|e|0?33|u001b))(?:\[|%(?:25){0,3}5b)(?:[\d;]|%(?:25){0,3}3b){0,12}[a-z]$/i
const MAX_TERMINAL = 48
const LETTER_BEFORE = /[\p{L}\p{N}]$/u
const LABEL_BEFORE = new RegExp(`[\\p{L}\\p{N}_-]{1,${MAX_LABEL + 1}}$`, "u")
/** An escape that a label starts with, without its first character. A letter such as in \n could as well be the label's. */
const ESCAPE_HEAD = /^(?:(?:\\|%(?:25){0,3}5c)(?:x[0-9a-f]{2}|u[0-9a-f]{4})|%(?:25){0,3}[0-9a-f]{2})/i

/** Whether a letter or digit stands directly before `at`, and isn't the end of an escape. */
function isGlued(text: string, at: number, edge?: Edge): boolean {
  const before = (length: number) => text.slice(Math.max(0, at - length), at)
  return LETTER_BEFORE.test(before(2)) && !ESCAPE.test(before(MAX_ESCAPE)) && !OCTAL.test(before(MAX_ESCAPE)) && !SHORT_ESCAPE.test(before(MAX_ESCAPE)) && !TERMINAL.test(before(MAX_TERMINAL)) && !edge?.(at, "start")
}
const LETTER_AFTER = /^[\p{L}\p{N}]/u
const endsAt = (text: string, at: number, edge?: Edge) => !LETTER_AFTER.test(text.slice(at, at + 2)) || edge?.(at, "end") === true
/** Where to go on after a match at `at` that is none. In the middle of a character it would be found again. */
const after = (text: string, at: number) => at + (text.codePointAt(at)! > 0xffff ? 2 : 1)

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
/** Accents and the like, which are of no one script. The vowel signs of a script are letters of its words. */
const GENERAL_MARK = "(?=\\p{M})\\p{Script=Inherited}"
const SYLLABLE = /^[\uac00-\ud7a3]/
/**
 * The one mark that is a letter in another case, the Greek iota. Where case doesn't count, each
 * would match the other: a run of the mark could start a name at every place, and the time would
 * grow with the square of its length. So a character that is nothing else stands for it.
 */
const IOTA = "\u0345"
const IOTA_MARK = "\ue345"
const markForms = (text: string) => text.replaceAll(IOTA, IOTA_MARK)

/**
 * A regular expression for `name` in a text that has marks (markForms): with each letter as one
 * character or as several, its marks in any order, and any number of others on it. A letter
 * without a mark that it has in the name is another one.
 */
export function withMarks(name: string): string {
  return (name.normalize("NFC").match(/[^]\p{M}*/gu) ?? []).map((letter) => {
    const isSyllable = SYLLABLE.test(letter)
    const [base, ...marks] = isSyllable ? [...letter] : [...new Set(letter.normalize("NFD"))]
    // One class for all of them: with a mark that fits in two ways, each one more would double the time.
    const isMark = `[\\p{M}${IOTA_MARK}]`
    const other = /^[\x20-\x7e]$/.test(base) ? isMark : `(?=${isMark})[\\p{Script=Inherited}${IOTA_MARK}${markForms(marks.join(""))}]`
    const more = `(?:(?!${IOTA})${other})*`
    const having = (list: string[]) => list.map((mark) => `(?=${more}${markForms(mark)})`).join("") + more
    // Korean can be written letter by letter, and all of a syllable but its last letter can be one character.
    if (isSyllable) {
      const all = base.normalize("NFD")
      return `(?:${[...new Set([base, all.slice(0, 2).normalize("NFC") + all.slice(2), all])].join("|")})${having(marks)}`
    }
    // Some of its marks can be in the character already.
    const ways = [`${literal(base)}${having(marks)}`]
    for (let n = 1; n < 2 ** Math.min(marks.length, 4); n++) {
      const one = (base + marks.filter((_, i) => n & (1 << i)).join("")).normalize("NFC")
      if ([...one].length === 1) ways.push(`${one}${having(marks.filter((_, i) => !(n & (1 << i))))}`)
    }
    return ways.length > 1 ? `(?:${ways.join("|")})` : ways[0]
  }).join("")
}
/** `source`, made with `letters` for the name in it. Only a text with marks is searched with those, which takes longer. */
function expressions(source: (letters: (name: string) => string) => string) {
  const usual = source(literal)
  const here = new RegExp(usual, "iuy")
  let marked: string | undefined
  return {
    /** What gives the matches in the text one by one. It can be told where to go on. */
    in(text: string) {
      const isMarked = hasHidden(text)
      const re = new RegExp(isMarked ? (marked ??= source(withMarks)) : usual, "giu")
      const searched = isMarked ? markForms(text) : text
      return { next: () => re.exec(searched), goOn: (at: number) => void (re.lastIndex = at) }
    },
    /**
     * Where the name `m` ends, or -1 where it goes on as another one. With a letter behind its
     * last marks it is only a name when those are no part of it, for they end a word too.
     */
    end(text: string, m: RegExpExecArray, edge?: Edge): number {
      const to = m.index + m[0].length
      if (endsAt(text, to, edge)) return to
      if (!hasHidden(text)) return -1
      here.lastIndex = m.index
      const length = here.exec(text)?.[0].length ?? 0
      return length && m.index + length < to && endsAt(text, m.index + length, edge) ? m.index + length : -1
    },
  }
}

/** What a mask can show the end of: without marks, which could be read as a part of its reference (lib/mask-ref). */
const plain = (match: string) => match.replace(ON_LETTERS, "")
const ON_LETTERS = new RegExp(`(?:${GENERAL_MARK}|\\p{Default_Ignorable_Code_Point})+`, "gu")

/** A function that finds `text` anywhere, or, with `whole`, where it is all there is. */
export function textFinder(text: string, whole = false): Find<AddressSpan> {
  const expression = expressions((letters) => (whole ? `^${letters(text)}$` : letters(text)))
  return (all) => {
    const out: AddressSpan[] = []
    const matches = expression.in(all)
    for (let m = matches.next(); m; m = matches.next()) {
      const to = m.index + m[0].length
      out.push({ from: m.index, to, ip: plain(all.slice(m.index, to)) })
    }
    return out
  }
}

/** A function that finds the username `name` where no letter or digit is directly beside it. */
export function userFinder(name: string): Find<AddressSpan> {
  const expression = expressions((letters) => letters(name))
  return (text, edge) => {
    const out: AddressSpan[] = []
    const matches = expression.in(text)
    for (let m = matches.next(); m; m = matches.next()) {
      const to = expression.end(text, m, edge)
      if (to >= 0 && !isGlued(text, m.index, edge)) out.push({ from: m.index, to, ip: plain(text.slice(m.index, m.index + m[0].length)) })
      else matches.goOn(after(text, m.index))
    }
    return out
  }
}

/** A function that finds `name` in a text, in order. `ip` of a span is the text found. */
export function nameFinder(name: string): Find<AddressSpan> {
  const labels = name.split(".")
  const expression = expressions((letters) => labels.map(letters).join(DOT))

  /** Whether the name that starts at `from` is not the end of a longer one. */
  const startsAt = (text: string, from: number, edge?: Edge): boolean => {
    if (text[from - 1] !== "-") return !isGlued(text, from, edge)
    if (labels.length > 2) return true
    let at = from
    for (; text[at - 1] === "-"; at--) if (edge?.(at, "start")) return true
    return !isGlued(text, at, edge)
  }

  /** Where the names below the one at `from` start. */
  const withLabels = (text: string, from: number): number => {
    for (let n = 0; n < MAX_LABELS; n++) {
      const dot = DOT_BEFORE.exec(text.slice(Math.max(0, from - MAX_DOT), from))
      if (!dot) break
      const end = from - dot[0].length
      const label = LABEL_BEFORE.exec(text.slice(Math.max(0, end - 2 * (MAX_LABEL + 1)), end))
      if (!label || [...label[0]].length > MAX_LABEL) break
      const start = end - label[0].length
      const escape = start > 0 ? ESCAPE_HEAD.exec(text.slice(start - 1, end)) : null
      const own = escape ? start - 1 + escape[0].length : start
      if (own >= end) break
      from = own
      // After an escape, the next turn ends unless that was a dot: %2E, or the end of %5B.%5D.
    }
    return from
  }

  return (text, edge) => {
    const out: AddressSpan[] = []
    const matches = expression.in(text)
    for (let m = matches.next(); m; m = matches.next()) {
      const to = expression.end(text, m, edge)
      if (to < 0 || !startsAt(text, m.index, edge)) {
        matches.goOn(after(text, m.index))
        continue
      }
      let from = withLabels(text, m.index)
      // A name found before can be a part of the names below this one.
      while (out.length && out[out.length - 1].from >= from) out.pop()
      if (out.length) from = Math.max(from, out[out.length - 1].to)
      out.push({ from, to, ip: plain(text.slice(from, to)) })
    }
    return out
  }
}
