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
import type { Edge, Find } from "@/lib/purge/hidden-chars"
import { DOT, ESCAPE, MAX_DOT, MAX_ESCAPE, OCTAL } from "./mask-addresses"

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
  return LETTER_BEFORE.test(before(2)) && !ESCAPE.test(before(MAX_ESCAPE)) && !OCTAL.test(before(MAX_ESCAPE)) && !TERMINAL.test(before(MAX_TERMINAL)) && !edge?.(at, "start")
}
const LETTER_AFTER = /^[\p{L}\p{N}]/u
const endsAt = (text: string, at: number, edge?: Edge) => !LETTER_AFTER.test(text.slice(at, at + 2)) || edge?.(at, "end") === true
/** Where to go on after a match at `at` that is none. In the middle of a character it would be found again. */
const after = (text: string, at: number) => at + (text.codePointAt(at)! > 0xffff ? 2 : 1)

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")

/** A function that finds the username `name` where no letter or digit is directly beside it. */
export function userFinder(name: string): Find<AddressSpan> {
  const source = literal(name)
  return (text, edge) => {
    const out: AddressSpan[] = []
    const re = new RegExp(source, "giu")
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const to = m.index + m[0].length
      if (endsAt(text, to, edge) && !isGlued(text, m.index, edge)) out.push({ from: m.index, to, ip: m[0] })
      else re.lastIndex = after(text, m.index)
    }
    return out
  }
}

/** A function that finds `name` in a text, in order. `ip` of a span is the text found. */
export function nameFinder(name: string): Find<AddressSpan> {
  const labels = name.split(".")
  const source = labels.map(literal).join(DOT)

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
    const re = new RegExp(source, "giu")
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const to = m.index + m[0].length
      if (!endsAt(text, to, edge) || !startsAt(text, m.index, edge)) {
        re.lastIndex = after(text, m.index)
        continue
      }
      let from = withLabels(text, m.index)
      // A name found before can be a part of the names below this one.
      while (out.length && out[out.length - 1].from >= from) out.pop()
      if (out.length) from = Math.max(from, out[out.length - 1].to)
      out.push({ from, to, ip: text.slice(from, to) })
    }
    return out
  }
}
