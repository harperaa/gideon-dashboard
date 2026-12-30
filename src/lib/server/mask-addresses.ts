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
// - as programs also take one: as a single number, with hex or octal numbers, or with fewer than
//   four. A number that could be any other counts only for an address that is listed by itself.
// - within an IPv6 address that is made from it: 6to4, NAT64 and IPv4-compatible.
import net from "node:net"
import { normalizeIp, type AddressSpan } from "@/lib/purge/core"
import type { Edge } from "@/lib/purge/hidden-chars"

export interface AddressList {
  /** On the list, by itself or in a range. */
  has: (ip: string) => boolean
  /** On the list by itself. */
  hasExact: (ip: string) => boolean
  /** The IPv4 addresses on the list by themselves, as numbers. */
  numbers: Set<number>
}

const numberOf = (ip: string) => ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0)
const dotted = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".")

export function addressList(entries: string[]): AddressList {
  const all = new net.BlockList()
  const exact = new net.BlockList()
  const numbers = new Set<number>()
  for (const entry of entries) {
    const [addr, prefix] = entry.split("/")
    const ip = normalizeIp(addr)!
    const family = ip.family === 4 ? "ipv4" : "ipv6"
    if (prefix === undefined || Number(prefix) === (ip.family === 4 ? 32 : 128)) {
      all.addAddress(ip.addr, family)
      exact.addAddress(ip.addr, family)
      if (ip.family === 4) numbers.add(numberOf(ip.addr))
    } else all.addSubnet(ip.addr, Number(prefix), family)
  }
  const check = (list: net.BlockList) => (raw: string) => {
    const ip = normalizeIp(raw)
    return ip !== null && list.check(ip.addr, ip.family === 4 ? "ipv4" : "ipv6")
  }
  return { has: check(all), hasExact: check(exact), numbers }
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
 * text in front of them. The longest reading comes first. `edge` is about places in the run.
 */
function starts(run: string, before: string, isGroup: (s: string) => boolean, max: number, edge?: Edge): number[] {
  const offsets: number[] = []
  for (let at = Math.max(0, run.length - max); at < run.length; at++) if (isGroup(run.slice(at))) offsets.push(at)
  const after = (escape: RegExp) => offsets.filter((at) => at > 0 && escape.test(before + run.slice(0, at)))
  const edges = edge ? offsets.filter((at) => at > 0 && edge(at, "start")) : []
  if (offsets[0] === 0) return [0, ...after(ESCAPE), ...edges]
  const escaped = [...after(ESCAPE), ...after(OCTAL)]
  return escaped.length ? [...escaped, ...edges] : offsets
}

/** Where it can end in `run`, the digits after its last separator. The longest comes first. */
function ends(run: string, isGroup: (s: string) => boolean, max: number, edge?: Edge): number[] {
  const isWhole = run.length <= max && isGroup(run)
  const out: number[] = isWhole ? [run.length] : []
  if (isWhole && !edge) return out
  for (let to = Math.min(max, run.length - (isWhole ? 1 : 0)); to > 0; to--) if (isGroup(run.slice(0, to)) && (!isWhole || edge!(to, "end"))) out.push(to)
  return out
}
/** The same for places from `at` on. */
const behind = (at: number, edge?: Edge): Edge | undefined => edge && ((i, side) => edge(at + i, side))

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

/** One to four numbers, by themselves or right behind an escape or a colour: in %203405803785 the number starts after the space. */
function numbers(separator: string) {
  const one = "(?:0x[0-9a-f]+|\\d+)"
  return new RegExp(`(?:(?<![0-9a-z]|\\d\\.)|${ESCAPE.source.slice(0, -1)}|\\u001b\\[[\\d;]{0,16}m)(${one}(?:${separator}${one}){0,3})(?![0-9a-z]|${separator}\\d)`, "gi")
}
const NUMBERS = numbers(SIMPLE_DOT)
const RARE_NUMBERS = numbers(DOT)
/**
 * Without one of these a text has no address in such a form: a hex number, a long one, one above
 * 255 behind a separator, or one that starts with 0 in front of a separator. The search itself
 * takes longer than this, and few texts need it.
 */
const ZERO = /0(?:[xX][0-9a-fA-F]|(?<!\d0)\d{1,3}[.\\[%])/
const LONG = /\d{8}/
const ABOVE_255 = /[.\]eE](?:[3-9]\d\d|2(?:5[6-9]|[6-9]\d)|\d{4})/
const SIMPLE_SPLIT = new RegExp(SIMPLE_DOT, "i")
const RARE_SPLIT = new RegExp(DOT, "i")

/** The address that the numbers stand for, or null when it isn't listed, or they are most likely something else. */
function fromNumbers(source: string, separator: RegExp, list: AddressList): string | null {
  const parts = source.split(separator)
  const isHex = parts.some((p) => /^0x/i.test(p))
  // findMaskedV4 reads those.
  if (parts.length === 4 && !isHex && !parts.some((p) => /^0\d/.test(p))) return null
  let n = 0
  for (const [i, part] of parts.entries()) {
    const isOctal = /^0\d/.test(part)
    if (isOctal && /[89]/.test(part)) return null
    const value = /^0x/i.test(part) ? parseInt(part, 16) : parseInt(part, isOctal ? 8 : 10)
    const left = parts.length - 1 - i
    // The last number has all the bytes that are left.
    if (value >= (left ? 256 : 256 ** (4 - i))) return null
    n += value * 256 ** (left ? 3 - i : 0)
    // 10.1 is a way to write 10.0.0.1, and 10.0.1 as well, but nearly always they are a number and a version.
    if (!left && !isHex && ((parts.length === 2 && value < 10_000) || (parts.length === 3 && value < 256))) return null
  }
  // Four numbers in hex or octal are an address, whatever it is.
  if (parts.length === 4) return list.has(dotted(n)) ? dotted(n) : null
  return list.numbers.has(n) ? dotted(n) : null
}

function findNumbers(text: string, isRare: boolean, list: AddressList): AddressSpan[] {
  const out: AddressSpan[] = []
  if (!isRare && !ZERO.test(text) && !LONG.test(text) && !ABOVE_255.test(text)) return out
  for (const m of text.matchAll(isRare ? RARE_NUMBERS : NUMBERS)) {
    const to = m.index + m[0].length
    const ip = fromNumbers(m[1], isRare ? RARE_SPLIT : SIMPLE_SPLIT, list)
    if (ip !== null) out.push({ from: to - m[1].length, to, ip })
  }
  return out
}

/** One to four numbers from a place on, none with more digits than an address can need. */
function numbersHere(separator: string) {
  const one = "(?:0x0{0,8}[0-9a-f]{1,8}|\\d{1,12})"
  return new RegExp(`${one}(?:${separator}${one}){0,3}`, "iy")
}
const NUMBERS_HERE = numbersHere(SIMPLE_DOT)
const RARE_NUMBERS_HERE = numbersHere(DOT)
/** As short as 1.1.256. */
const MIN_NUMBERS = 7
const GOES_BEFORE = /(?:[0-9a-z]|\d\.)$/i
const GOES_ON = /^(?:[0-9a-z]|\.\d)/i

/** The same for those that have a place at one of their ends or both where a blank can be. */
function findNumbersAtEdges(text: string, isRare: boolean, list: AddressList, edge: Edge): AddressSpan[] {
  const out: AddressSpan[] = []
  const re = isRare ? RARE_NUMBERS_HERE : NUMBERS_HERE
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at)
    if (code < 48 || code > 57) continue
    // First what is settled soonest: in most data few numbers are that long.
    re.lastIndex = at
    const longest = re.exec(text)?.[0].length ?? 0
    if (longest < MIN_NUMBERS) continue
    const isEdge = edge(at, "start")
    if (!isEdge && GOES_BEFORE.test(text.slice(Math.max(0, at - 2), at)) && !ESCAPE.test(text.slice(Math.max(0, at - MAX_ESCAPE), at))) continue
    for (let n = longest; n >= MIN_NUMBERS; n--) {
      const to = at + n
      if (!edge(to, "end") && (!isEdge || GOES_ON.test(text.slice(to, to + 2)))) continue
      const ip = fromNumbers(text.slice(at, to), isRare ? RARE_SPLIT : SIMPLE_SPLIT, list)
      if (ip === null) continue
      out.push({ from: at, to, ip })
      at = to - 1
      break
    }
  }
  return out
}

/** Listed IPv4 addresses, in order. `ip` is the address meant, also when it is written in reverse or as a number. */
export function findMaskedV4(text: string, list: AddressList, edge?: Edge): AddressSpan[] {
  // As short as 1.2.3.4, and no form of one is shorter. Many texts are.
  if (text.length < 7) return []
  const isRare = RARE.test(text)
  const found = both(findDotted(text, isRare, list, edge), findNumbers(text, isRare, list))
  return edge ? both(found, findNumbersAtEdges(text, isRare, list, edge)) : found
}

/** All of both, in order. The same digits can be read in both ways: then the first one counts. */
function both(found: AddressSpan[], more: AddressSpan[]): AddressSpan[] {
  if (!found.length || !more.length) return found.length ? found : more
  const out: AddressSpan[] = []
  for (let i = 0, k = 0; i < found.length || k < more.length; ) {
    const isMore = i >= found.length || (k < more.length && more[k].from < found[i].from)
    const span = isMore ? more[k++] : found[i++]
    if (span.from >= (out.at(-1)?.to ?? 0)) out.push(span)
  }
  return out
}

function findDotted(text: string, isRare: boolean, list: AddressList, edge?: Edge): AddressSpan[] {
  const out: AddressSpan[] = []
  const { anywhere, here } = isRare ? RARE_V4 : V4
  const read = (m: RegExpExecArray): AddressSpan | null => {
    const [all, first, b, c, last] = m
    const before = text.slice(Math.max(0, m.index - MAX_ESCAPE), m.index)
    const lastAt = m.index + all.length - last.length
    const tails = ends(last, isOctet, 3, behind(lastAt, edge))
    if (!tails.length) return null
    for (const at of starts(first, before, isOctet, 3, behind(m.index, edge))) {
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

/** The listed IPv4 address that an IPv6 one is made from, in 2002:…::/16, 64:ff9b::/96 or ::/96. */
function within(ip: string, list: AddressList): string | null {
  if (!/^(?:2002:|0*64:ff9b:|[0:]+:)/i.test(ip)) return null
  const [bare] = ip.split("%")
  const tail = bare.slice(bare.lastIndexOf(":") + 1)
  const n = tail.includes(".") ? numberOf(tail) : 0
  const hex = tail.includes(".") ? `${bare.slice(0, -tail.length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}` : bare
  const [head, rest] = hex.split("::").map((s) => (s ? s.split(":").map((g) => parseInt(g, 16)) : []))
  const all = rest ? [...head, ...Array<number>(8 - head.length - rest.length).fill(0), ...rest] : head
  const isEmpty = (from: number) => all.slice(from, 6).every((g) => g === 0)
  const at = all[0] === 0x2002 ? 1 : (all[0] === 0x64 && all[1] === 0xff9b && isEmpty(2)) || isEmpty(0) ? 6 : -1
  // ::1 and the like are addresses of their own.
  if (at < 0 || all[at] < 256) return null
  const v4 = dotted(all[at] * 65536 + all[at + 1])
  return list.has(v4) ? `::${v4}` : null
}

/** Listed IPv6 addresses: each in a run of hex digits and colons, which can have a word before it or a port after it. */
export function findMaskedV6(raw: string, list: AddressList, edge?: Edge): AddressSpan[] {
  // Every one has two colons, and most texts don't.
  if (raw.indexOf(":", raw.indexOf(":") + 1) <= 0 && !raw.includes("%") && !raw.includes("\\") && !raw.includes("&")) return []
  const { text, at: origin } = decoded(raw)
  const found = findInRuns(text, origin, list)
  return edge ? both(found, findV6AtEdges(text, origin, list, edge)) : found
}

/** The listed address that `text` is, or that one is made from which it is. */
function readV6(text: string, list: AddressList): string | null {
  return !net.isIPv6(text) ? null : list.has(text) ? text : within(text, list)
}

/** Those that have a place at one of their ends or both where a blank can be. */
function findV6AtEdges(text: string, origin: (i: number) => number, list: AddressList, edge: Edge): AddressSpan[] {
  const out: AddressSpan[] = []
  for (const { 0: run, index } of text.matchAll(V6_RUN)) {
    if (run.indexOf(":", run.indexOf(":") + 1) <= 0) continue
    // Where a group can start or end as the text is, and where it can with a blank.
    const isPlace = (i: number) => i === 0 || i === run.length || run[i - 1] === ":" || run[i] === ":" || run[i] === "%" || run[i] === "."
    const edgesOf = (side: "start" | "end") => Array.from({ length: run.length + 1 }, (_, i) => edge(origin(index + i), side))
    const [starts, ends] = [edgesOf("start"), edgesOf("end")]
    if (!starts.includes(true) && !ends.includes(true)) continue
    for (let at = 0; at < run.length; at++) {
      if (!starts[at] && !isPlace(at)) continue
      // Eight groups, or fewer with one "::": nearly all other parts are settled by counting.
      let colons = 0
      let gaps = 0
      let best: AddressSpan | null = null
      for (let to = at + 1; to <= run.length && to - at <= MAX_V6; to++) {
        if (run[to - 1] === ":") {
          colons++
          if (to - 2 >= at && run[to - 2] === ":") gaps++
        }
        if (gaps > 1 || colons > 8) break
        if (!(ends[to] || (starts[at] && isPlace(to))) || (!gaps && colons < 6)) continue
        const ip = readV6(run.slice(at, to), list)
        if (ip !== null) best = { from: origin(index + at), to: origin(index + to), ip }
      }
      if (!best) continue
      out.push(best)
      while (at + 1 < run.length && origin(index + at + 1) < best.to) at++
    }
  }
  return out
}

function findInRuns(text: string, origin: (i: number) => number, list: AddressList): AddressSpan[] {
  const out: AddressSpan[] = []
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
      // One that starts with "::" can have an escape in front of it that looks like a group: \x0a::1.
      if (first && run[next + 1] === ":" && ESCAPE.test(text.slice(Math.max(0, index + next - MAX_ESCAPE), index + next))) offsets.push(first.length)
      for (const at of offsets) {
        for (const to of tos) {
          const start = from + at
          if (to <= start || to - start > MAX_V6) continue
          const ip = readV6(run.slice(start, to), list)
          if (ip === null) continue
          out.push({ from: origin(index + start), to: origin(index + to), ip })
          break search
        }
      }
    }
  }
  return out
}
