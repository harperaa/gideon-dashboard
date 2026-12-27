// Finds listed addresses in a text for ./always-mask, in every form in which a person could
// read them. This is for masking only. What a purge selects is decided by findV4 and findV6
// in lib/purge/core, which know fewer forms: hiding too much is harmless, deleting it is not.
//
// Beyond those two it finds an address
// - with letters, digits or an escape such as \x31 directly before or after it. A text that is
//   a valid address as it stands is only that one: 192.0.2.100 is not 192.0.2.10.
// - with its octets reversed, as in reverse DNS names: 10.2.0.192 or 10-2-0-192. For a range
//   that counts only before in-addr.arpa, for any address could be another one reversed.
// - with escaped separators in it, such as %2E or %3A, %5B.%5D or &#46;.
import net from "node:net"
import { normalizeIp, type AddressSpan } from "@/lib/purge/core"

export interface AddressList {
  /** On the list, by itself or in a range. */
  has: (ip: string) => boolean
  /** On the list by itself. */
  hasExact: (ip: string) => boolean
}

export function addressList(entries: string[]): AddressList {
  const all = new net.BlockList()
  const exact = new net.BlockList()
  for (const entry of entries) {
    const [addr, prefix] = entry.split("/")
    const ip = normalizeIp(addr)!
    const family = ip.family === 4 ? "ipv4" : "ipv6"
    if (prefix === undefined || Number(prefix) === (ip.family === 4 ? 32 : 128)) {
      all.addAddress(ip.addr, family)
      exact.addAddress(ip.addr, family)
    } else all.addSubnet(ip.addr, Number(prefix), family)
  }
  const check = (list: net.BlockList) => (raw: string) => {
    const ip = normalizeIp(raw)
    return ip !== null && list.check(ip.addr, ip.family === 4 ? "ipv4" : "ipv6")
  }
  return { has: check(all), hasExact: check(exact) }
}

/** An escaped character at the end of a text: \x0a, %20, %252F, \u0031, \n, and the same with the backslash as %5C. */
export const ESCAPE = /(?:%(?:25){0,3}[0-9a-f]{2}|(?:\\|%(?:25){0,3}5c)(?:x[0-9a-f]{2}|u[0-9a-f]{4}|U[0-9a-f]{8}|[abefnrtv]))$/i
/** \012 and \0. A backslash can also stand before an address for another reason. */
export const OCTAL = /(?:\\|%(?:25){0,3}5c)[0-7]{1,3}$/i
/** %2525255CU0000000a */
export const MAX_ESCAPE = 18

const PERCENT = "%(?:25){0,3}"
/** What comes before the two hex digits of an escaped separator within a value: %2E, %252E, \x2e, \u002e. */
const ENCODED = `(?:${PERCENT}|\\\\{1,2}(?:x|u00))`
const SIMPLE_DOT = `(?:\\\\{0,2}\\.|\\[\\.\\]|${ENCODED}2[Ee])`

// Percent-encoding also escapes the backslash and the brackets of an escaped separator, and
// what HTML writes one with: "[.]" in a form arrives as %5B.%5D. Only few texts have any of
// these, and looking for all of them takes longer, so the others are searched as they were.
const RARE = /%(?:25){0,3}(?:5[bcd]|2[36])|&(?:#|period|colon)|\[[:-]\]|\\[:-]/i
const BACKSLASH = `(?:\\\\|${PERCENT}5c)`
/** A separator in all its forms. `html`: what stands between "&" and ";". For regular expressions that ignore case. */
function separator(plain: string, hex: string, html: string): string {
  const one = `(?:${plain}|(?:${PERCENT}|${BACKSLASH}{1,2}(?:x|u00))${hex}|(?:&|${PERCENT}26)(?:${html})(?:;|${PERCENT}3b))`
  return `(?:${BACKSLASH}{0,2}${one}|(?:\\[|${PERCENT}5b)${BACKSLASH}{0,2}${one}(?:\\]|${PERCENT}5d))`
}
const htmlCode = (decimal: string, hex: string) => `(?:#|${PERCENT}23)(?:0{0,5}${decimal}|x0{0,4}${hex})`
/** A dot as it can be written in an address or a name. */
export const DOT = separator("\\.", "2e", `${htmlCode("46", "2e")}|period`)
const COLON = separator(":", "3a", `${htmlCode("58", "3a")}|colon`)
const DASH = separator("-", "2d", htmlCode("45", "2d"))
/** The longest of them: brackets and two backslashes, 9 characters each, around an HTML code of 34. */
export const MAX_DOT = 70

/**
 * Where an address can start in `run`, the digits up to its first separator; `before` is the
 * text in front of them. The longest reading comes first.
 */
function starts(run: string, before: string, isGroup: (s: string) => boolean, max: number): number[] {
  const offsets: number[] = []
  for (let at = Math.max(0, run.length - max); at < run.length; at++) if (isGroup(run.slice(at))) offsets.push(at)
  const after = (escape: RegExp) => offsets.filter((at) => at > 0 && escape.test(before + run.slice(0, at)))
  if (offsets[0] === 0) return [0, ...after(ESCAPE)]
  const escaped = [...after(ESCAPE), ...after(OCTAL)]
  return escaped.length ? escaped : offsets
}

/** Where it can end in `run`, the digits after its last separator. The longest comes first. */
function ends(run: string, isGroup: (s: string) => boolean, max: number): number[] {
  if (run.length <= max && isGroup(run)) return [run.length]
  const out: number[] = []
  for (let to = Math.min(max, run.length); to > 0; to--) if (isGroup(run.slice(0, to))) out.push(to)
  return out
}

const isOctet = (s: string) => Number(s) <= 255
/** `anywhere` finds the next one, `here` only one at `lastIndex`. */
function v4(separator: string, flags = "") {
  const source = `(\\d+)${separator}(\\d{1,3})${separator}(\\d{1,3})${separator}(\\d+)`
  return { anywhere: new RegExp(`(?<!\\d)${source}`, `g${flags}`), here: new RegExp(source, `y${flags}`) }
}
const V4 = v4(`(?:${SIMPLE_DOT}|-|${ENCODED}2[Dd])`)
const RARE_V4 = v4(`(?:${DOT}|${DASH})`, "i")
const ARPA = new RegExp(`^${DOT}in-addr${DOT}arpa(?![\\w-])`, "i")
const ARPA_LENGTH = 2 * MAX_DOT + 12

/** Listed IPv4 addresses, in order. `ip` is the address meant, also when it is written in reverse. */
export function findMaskedV4(text: string, list: AddressList): AddressSpan[] {
  const out: AddressSpan[] = []
  const { anywhere, here } = RARE.test(text) ? RARE_V4 : V4
  const read = (m: RegExpExecArray): AddressSpan | null => {
    const [all, first, b, c, last] = m
    const before = text.slice(Math.max(0, m.index - MAX_ESCAPE), m.index)
    const lastAt = m.index + all.length - last.length
    const tails = ends(last, isOctet, 3)
    if (!tails.length) return null
    for (const at of starts(first, before, isOctet, 3)) {
      for (const n of tails) {
        const octets = [first.slice(at), b, c, last.slice(0, n)].map(Number)
        const span = { from: m.index + at, to: lastAt + n }
        const ip = octets.join(".")
        if (list.has(ip)) return { ...span, ip }
        const reversed = octets.reverse().join(".")
        if (list.hasExact(reversed)) return { ...span, ip: reversed }
        if (n === last.length && list.has(reversed) && ARPA.test(text.slice(span.to, span.to + ARPA_LENGTH))) return { ...span, ip: reversed }
      }
    }
    return null
  }
  let at = 0
  /** The last address ended within a run of digits, where another one can start. */
  let within = false
  for (;;) {
    const re: RegExp = within ? here : anywhere
    re.lastIndex = at
    const m = re.exec(text)
    if (!m) {
      if (!within) return out
      within = false
      continue
    }
    const span = read(m)
    if (span) out.push(span)
    // The address can start at a later number: "1.2.100.64.0.1".
    at = span ? span.to : m.index + m[1].length
    within = span !== null && /\d/.test(text[at] ?? "")
  }
}

/** With a zone, such as %eth0. What reads as an escape (%20) is not one: another address can follow it. */
const V6_RUN = /(?<![0-9A-Fa-f:.])[0-9A-Fa-f:.]+(?:%(?![0-9A-Fa-f]{2})\w{1,16})?/g
const V6_ENCODED = new RegExp(`${ENCODED}(?:(3a)|2e)`, "gi")
const RARE_V6_ENCODED = new RegExp(`(${COLON})|${DOT}`, "gi")
/** The text with its escaped colons and dots as such, and where each character of it was. */
function decoded(raw: string): { text: string; at: (i: number) => number } {
  const found = [...raw.matchAll(RARE.test(raw) ? RARE_V6_ENCODED : V6_ENCODED)]
  if (!found.length) return { text: raw, at: (i) => i }
  let text = ""
  let done = 0
  const from: number[] = []
  const keep = (to: number) => {
    text += raw.slice(done, to)
    for (; done < to; done++) from.push(done)
  }
  for (const m of found) {
    keep(m.index)
    text += m[1] ? ":" : "."
    from.push(m.index)
    done = m.index + m[0].length
  }
  keep(raw.length)
  return { text, at: (i) => from[i] ?? raw.length }
}
const isGroup = (s: string) => s.length <= 4
/** Longer than any address with its zone. */
const MAX_V6 = 64
/** The length without colons and dots at the end. */
function trimmed(s: string): number {
  let n = s.length
  while (n && (s[n - 1] === ":" || s[n - 1] === ".")) n--
  return n
}

/** Listed IPv6 addresses: each in a run of hex digits and colons, which can have a word before it or a port after it. */
export function findMaskedV6(raw: string, list: AddressList): AddressSpan[] {
  const out: AddressSpan[] = []
  // Every one has two colons, and most texts don't.
  if (raw.indexOf(":", raw.indexOf(":") + 1) <= 0 && !raw.includes("%") && !raw.includes("\\") && !raw.includes("&")) return out
  const { text, at: origin } = decoded(raw)
  for (const { 0: run, index } of text.matchAll(V6_RUN)) {
    const second = run.indexOf(":", run.indexOf(":") + 1)
    if (second <= 0) continue
    const zone = run.indexOf("%")
    const bare = zone < 0 ? run : run.slice(0, zone)
    const end = trimmed(run)
    const tos = new Set([run.length, end, bare.length])
    // The last group, with what is glued to it, and with a port after a dot.
    const body = bare.slice(0, trimmed(bare))
    const colon = body.lastIndexOf(":") + 1
    const [group] = body.slice(colon).split(".")
    for (const n of ends(group, isGroup, 4)) tos.add(colon + n)
    tos.add(run.slice(0, end).lastIndexOf(":"))
    search: for (let from = 0, tries = 0; from >= 0 && from < run.length && tries < 3; from = run.indexOf(":", from) + 1 || -1, tries++) {
      const next = run.indexOf(":", from)
      const first = next < 0 ? "" : run.slice(from, next)
      const offsets = first ? starts(first, text.slice(Math.max(0, index + from - MAX_ESCAPE), index + from), isGroup, 4) : [0]
      for (const at of offsets) {
        for (const to of tos) {
          const start = from + at
          if (to <= start || to - start > MAX_V6) continue
          const ip = run.slice(start, to)
          if (!net.isIPv6(ip) || !list.has(ip)) continue
          out.push({ from: origin(index + start), to: origin(index + to), ip })
          break search
        }
      }
    }
  }
  return out
}
