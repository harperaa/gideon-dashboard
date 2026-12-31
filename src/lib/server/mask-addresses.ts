// Finds listed addresses in a text for ./always-mask, in every form in which a person could
// read them. This is for masking only. What a purge selects is decided by findV4 and findV6
// in lib/purge/core, which know fewer forms: hiding too much is harmless, deleting it is not.
//
// Beyond those two it finds an address
// - with letters, digits or an escape such as \x31 directly before or after it. A text that is
//   a valid address as it stands is only that one: 192.0.2.100 is not 192.0.2.10.
// - with its octets reversed, as in reverse DNS names: 10.2.0.192 or 10-2-0-192. For a range of
//   more than 65,536 addresses that counts only before in-addr.arpa, for too many addresses are
//   one of it when they are reversed.
// - with other separators in it: 192-0-2-10, 192_0_2_10, 192[.]0[.]2[.]10 or with "dot" in
//   brackets, and with escaped ones, such as %2E or %3A, %5B.%5D or &#46;.
// - as programs also take one: as a single number, with hex or octal numbers, or with fewer than
//   four. A number that could be any other counts only for an address that is listed by itself, and
//   one with 0x also for a range of at most 65,536.
// - as eight hex digits alone, when it is listed by itself. Then also with its bytes in reverse, alone
//   and with 0x.
// - within an IPv6 address that is made from it: 6to4, NAT64 and IPv4-compatible.
// - for IPv6: with dashes, digit by digit forwards and reversed, as before ip6.arpa, and as 32
//   digits alone, for a range only when that is a /48 or smaller.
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
  /** `has` for an IPv4 address as a number, which takes much less time. */
  hasNumber: (n: number) => boolean
  /** The same, but of the ranges only for those of a /16 or smaller: few numbers are in one by chance. */
  hasNarrow: (n: number) => boolean
  /** Whether the eight groups are an IPv6 address on the list, or in a range of a /48 or smaller. */
  hasNarrowGroups: (groups: ArrayLike<number>) => boolean
  /** `has` for the eight groups of an IPv6 address, also when it is made from an IPv4 address. */
  mayHaveGroups: (groups: ArrayLike<number>) => boolean
  /** By the first group of an IPv6 address: 0 when `mayHaveGroups` is false for every one that starts with it. */
  heads: Uint8Array
}

const numberOf = (ip: string) => ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0)
const dotted = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".")
/** The number with its four bytes in reverse, as programs that take it from memory print it. */
const swapped = (n: number) => (((n & 255) << 24) | ((n & 0xff00) << 8) | ((n >>> 8) & 0xff00) | (n >>> 24)) >>> 0
/** The listed address that a hex number is: `isListed` says it for one in the usual order, and reversed it has to be listed by itself. */
function hexAddress(n: number, isListed: (n: number) => boolean, list: AddressList): string | null {
  if (isListed(n)) return dotted(n)
  return list.numbers.has(swapped(n)) ? dotted(swapped(n)) : null
}
/** The eight groups of a valid IPv6 address. */
function groupsOf(ip: string): number[] {
  const [bare] = ip.split("%")
  const tail = bare.slice(bare.lastIndexOf(":") + 1)
  const n = tail.includes(".") ? numberOf(tail) : 0
  const hex = tail.includes(".") ? `${bare.slice(0, -tail.length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}` : bare
  const [head, rest] = hex.split("::").map((s) => (s ? s.split(":").map((g) => parseInt(g, 16)) : []))
  return rest ? [...head, ...Array<number>(8 - head.length - rest.length).fill(0), ...rest] : head
}
/** Where the IPv4 address is in the groups of an IPv6 one that is made from it, or -1. */
function embeddedAt(g: ArrayLike<number>): number {
  if (g[0] === 0x2002) return 1
  if ((g[0] !== 0 || g[1] !== 0) && (g[0] !== 0x64 || g[1] !== 0xff9b)) return -1
  return g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 ? 6 : -1
}

/** From the first to the last of each entry, and whether a value is in any of them. */
function ranges<T>(entries: [first: T, last: T][], compare: (a: T, b: T) => number): (value: T) => boolean {
  const sorted = entries.sort((a, b) => compare(a[0], b[0]))
  // With the last of all up to there, for one can be within another.
  for (let i = 1; i < sorted.length; i++) if (compare(sorted[i - 1][1], sorted[i][1]) > 0) sorted[i] = [sorted[i][0], sorted[i - 1][1]]
  return (value) => {
    let low = 0
    let high = sorted.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (compare(sorted[mid][0], value) <= 0) low = mid + 1
      else high = mid
    }
    return low > 0 && compare(value, sorted[low - 1][1]) <= 0
  }
}
function compareGroups(a: ArrayLike<number>, b: ArrayLike<number>): number {
  for (let i = 0; i < 8; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

export function addressList(entries: string[]): AddressList {
  const all = new net.BlockList()
  const exact = new net.BlockList()
  const numbers = new Set<number>()
  const v4: [number, number][] = []
  const v6: [ArrayLike<number>, ArrayLike<number>][] = []
  const narrow: typeof v4 = []
  const narrow6: typeof v6 = []
  const heads = new Uint8Array(0x10000)
  for (const head of [0, 0x64, 0x2002]) heads[head] = 1
  for (const entry of entries) {
    const [addr, prefix] = entry.split("/")
    const ip = normalizeIp(addr)!
    const family = ip.family === 4 ? "ipv4" : "ipv6"
    const bits = ip.family === 4 ? 32 : 128
    const size = prefix === undefined ? bits : Number(prefix)
    if (size === bits) {
      all.addAddress(ip.addr, family)
      exact.addAddress(ip.addr, family)
      if (ip.family === 4) numbers.add(numberOf(ip.addr))
    } else all.addSubnet(ip.addr, size, family)
    if (ip.family === 4) {
      const count = 2 ** (32 - size)
      const first = Math.floor(numberOf(ip.addr) / count) * count
      v4.push([first, first + count - 1])
      if (size >= 16) narrow.push([first, first + count - 1])
    } else {
      const free = (i: number) => 0xffff >> Math.min(16, Math.max(0, size - 16 * i))
      const groups = groupsOf(ip.addr)
      const [first, last] = [groups.map((g, i) => g & ~free(i)), groups.map((g, i) => g | free(i))]
      v6.push([first, last])
      if (size >= 48) narrow6.push([first, last])
      heads.fill(1, first[0], last[0] + 1)
    }
  }
  const check = (list: net.BlockList) => (raw: string) => {
    const ip = normalizeIp(raw)
    return ip !== null && list.check(ip.addr, ip.family === 4 ? "ipv4" : "ipv6")
  }
  const hasNumber = ranges(v4, (a, b) => a - b)
  const hasGroups = ranges(v6, compareGroups)
  const mayHaveGroups = (g: ArrayLike<number>) => {
    if (hasGroups(g)) return true
    const isMapped = g[5] === 0xffff && g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0
    const at = isMapped ? 6 : embeddedAt(g)
    return at > 0 && hasNumber(g[at] * 65536 + g[at + 1])
  }
  return { has: check(all), hasExact: check(exact), numbers, hasNumber, hasNarrow: ranges(narrow, (a, b) => a - b), hasNarrowGroups: ranges(narrow6, compareGroups), mayHaveGroups, heads }
}

/** An escaped character at the end of a text: \x0a, %20, %252F, \u0031, \n, and the same with the backslash as %5C. */
export const ESCAPE = /(?:%(?:25){0,3}[0-9a-f]{2}|(?:\\|%(?:25){0,3}5c)(?:x[0-9a-f]{2}|u[0-9a-f]{4}|U[0-9a-f]{8}|[abefnrtv]))$/i
/** \012 and \0. A backslash can also stand before an address for another reason. */
export const OCTAL = /(?:\\|%(?:25){0,3}5c)[0-7]{1,3}$/i
/** The start of one that has fewer digits, or that goes on with the first letters of what follows: \x0face is \x0f and ace, or \x0 and face. */
export const SHORT_ESCAPE = /(?:(?:\\|%(?:25){0,3}5c)(?:x[0-9a-f]?|u[0-9a-f]{0,3})|%(?:25){0,3}[0-9a-f]|&(?:amp;)?#(?:\d{1,6}|x[0-9a-f]{0,6}))$/i
/** %2525255CU0000000a */
export const MAX_ESCAPE = 18

const PERCENT = "%(?:25){0,3}"
/** What comes before the two hex digits of an escaped separator within a value: %2E, %252E, \x2e, \u002e. */
const ENCODED = `(?:${PERCENT}|\\\\{1,2}(?:x|u00))`
const SIMPLE_DOT = `(?:\\\\{0,2}\\.|[\\[({](?:\\.|[Dd][Oo][Tt])[\\])}]|${ENCODED}2[Ee])`

// Percent-encoding also escapes the backslash and the brackets of an escaped separator, and
// what HTML writes one with: "[.]" in a form arrives as %5B.%5D. Only few texts have any of
// these, and looking for all of them takes longer, so the others are searched as they were.
const RARE = /%(?:25){0,3}(?:5[bcd]|2[36]|(?:28|7b)(?:\.|dot|%(?:25){0,3}2e))|&(?:#|period|colon)|\[[:-]\]|\\[:-]/i
const BACKSLASH = `(?:\\\\|${PERCENT}5c)`
/** A separator in all its forms. `html`: what stands between "&" and ";", `word`: what it is called, in brackets. For regular expressions that ignore case. */
function separator(plain: string, hex: string, html: string, word = ""): string {
  const one = `(?:${plain}|(?:${PERCENT}|${BACKSLASH}{1,2}(?:x|u00))${hex}|(?:&|${PERCENT}26)(?:${html})(?:;|${PERCENT}3b))`
  return `(?:${BACKSLASH}{0,2}${one}|(?:[\\[({]|${PERCENT}(?:5b|28|7b))${BACKSLASH}{0,2}${word ? `(?:${one}|${word})` : one}(?:[\\])}]|${PERCENT}(?:5d|29|7d)))`
}
const htmlCode = (decimal: string, hex: string) => `(?:#|${PERCENT}23)(?:0{0,5}${decimal}|x0{0,4}${hex})`
/** A dot as it can be written in an address or a name. */
export const DOT = separator("\\.", "2e", `${htmlCode("46", "2e")}|period`, "dot")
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
  // The escape can also be a shorter one, and what follows start within it: \x0203 is \x02 and 03, or \x0 and 203.
  return escaped.length ? [...escaped, ...offsets.filter((at) => at < Math.max(...escaped) && !escaped.includes(at)), ...edges] : offsets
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
  return { anywhere: new RegExp(`(?<!\\d)${source}`, `g${flags}`), here: new RegExp(source, `y${flags}`), between: new RegExp(`${separator}(?=\\d)`, `y${flags}`) }
}
const V4 = v4(`(?:${SIMPLE_DOT}|[_-]|${ENCODED}2[Dd])`)
const RARE_V4 = v4(`(?:${DOT}|${DASH}|_)`, "i")
/** Another address can be glued to it. */
const ARPA = new RegExp(`^${DOT}in-addr${DOT}arpa(?!(?!\\d{1,3}${DOT}\\d)[\\w-])`, "i")
const ARPA_LENGTH = 2 * MAX_DOT + 12
/** Where the in-addr.arpa ends that starts at `at`, or `at` when there is none. Without it, an address before it may no longer count. */
export const arpaEnd = (text: string, at: number): number => at + (ARPA.exec(text.slice(at, at + ARPA_LENGTH + MAX_DOT + 4))?.[0].length ?? 0)

/** One to four numbers, by themselves or right behind an escape or a colour: in %203405803785 the number starts after the space. */
function numbers(separator: string) {
  const one = "(?:0x[0-9a-f]+|\\d+)"
  return new RegExp(`(?:(?<![0-9a-z]|\\d\\.)|${ESCAPE.source.slice(0, -1)}|\\u001b\\[[\\d;]{0,16}m)(${one}(?:${separator}${one}){0,3})(?![0-9a-z]|${separator}\\d)`, "gi")
}
const NUMBERS = numbers(SIMPLE_DOT)
const RARE_NUMBERS = numbers(DOT)
/**
 * Without one of these a text has no address in such a form: a hex number, a long one, one above
 * 255 behind a separator, or one that starts with 0 in front of a separator or behind one. The
 * search itself takes longer than this, and few texts need it.
 */
const ZERO = /0[xX][0-9a-fA-F]|(?:(?<!\d)|[%x][0-9a-fA-F]{2}|u[0-9a-fA-F]{4})0\d+[.\\[({%]|[.\])}eE]0\d/
const LONG = /\d{8}/
const ABOVE_255 = /[.\])}eE](?:[3-9]\d\d|2(?:5[6-9]|[6-9]\d)|\d{4})/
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
  if (parts.length === 1 && isHex) return hexAddress(n, list.hasNarrow, list)
  return list.numbers.has(n) ? dotted(n) : null
}

const mayHaveNumbers = (text: string) => ZERO.test(text) || LONG.test(text) || ABOVE_255.test(text)
/**
 * The same between the addresses in `found`. With a dot between them, one and the other look like an
 * address with too many numbers: 0xc000020a.192.0.2.10.
 */
function findNumbersBetween(text: string, found: AddressSpan[], isRare: boolean, list: AddressList): AddressSpan[] {
  if (!found.length || !(isRare || mayHaveNumbers(text))) return []
  const out: AddressSpan[] = []
  let done = 0
  for (const { from, to } of [...found, { from: text.length, to: text.length }]) {
    if (from > done) for (const s of findNumbers(text.slice(done, from), isRare, list)) out.push({ ...s, from: done + s.from, to: done + s.to })
    done = Math.max(done, to)
  }
  return out
}
function findNumbers(text: string, isRare: boolean, list: AddressList): AddressSpan[] {
  const out: AddressSpan[] = []
  if (!isRare && !mayHaveNumbers(text)) return out
  for (const m of text.matchAll(isRare ? RARE_NUMBERS : NUMBERS)) {
    const to = m.index + m[0].length
    const ip = fromNumbers(m[1], isRare ? RARE_SPLIT : SIMPLE_SPLIT, list)
    if (ip !== null) out.push({ from: to - m[1].length, to, ip })
  }
  return out
}

const DOT_HERE = new RegExp(SIMPLE_DOT, "y")
const RARE_DOT_HERE = new RegExp(DOT, "iy")
/** As short as 1.1.256. */
const MIN_NUMBERS = 7
/** No number of an address needs more digits, with zeros in front of it. */
const MAX_DIGITS = 12
const MAX_HEX = 16
const GOES_BEFORE = /(?:[0-9a-z]|\d\.)$/i
const GOES_ON = /^(?:[0-9a-z]|\.\d)/i
const X = 120
const COLON_CODE = 58
/** The value of a hex digit, or 99. */
const digitOf = (code: number) => (code >= 48 && code < 58 ? code - 48 : (code | 32) >= 97 && (code | 32) < 103 ? (code | 32) - 87 : 99)
/** How much a number counts for that has 3, 2, 1 or no others behind it. */
const WEIGHTS = [2 ** 24, 2 ** 16, 2 ** 8, 1]

/**
 * With `span`, which can reach beyond the last one: the end of one value and the start of the next
 * can look like one. Then both have one mask, which shows the end of the second one.
 */
function add(out: AddressSpan[], span: AddressSpan) {
  const last = out.at(-1)
  if (!last || span.from >= last.to) out.push(span)
  else if (span.to > last.to) out[out.length - 1] = { ...span, from: last.from }
}
/** Where to look on behind a value: at its end, or where a blank can be in it, for there another one can start. */
function nextPlace(from: number, to: number, edge: Edge): number {
  for (let at = from + 1; at < to; at++) if (edge(at, "start")) return at
  return to
}

/**
 * The same for those that have a place at one of their ends or both where a blank can be. With
 * such places everywhere, one can start and end at every digit, so each start is read once, by
 * counting, and all that takes longer is only done for what that finds on the list.
 */
function findNumbersAtEdges(text: string, isRare: boolean, list: AddressList, edge: Edge): AddressSpan[] {
  const out: AddressSpan[] = []
  const separator = isRare ? RARE_DOT_HERE : DOT_HERE
  /** The ends of the separators, by where they start: every number is read from each of its digits. */
  const separators = new Map<number, number>()
  const behindSeparator = (at: number) => {
    let to = separators.get(at)
    if (to === undefined) {
      separator.lastIndex = at
      to = separator.test(text) ? separator.lastIndex : -1
      separators.set(at, to)
    }
    return to
  }
  /** What is behind the number that was read last, which starts at `from`: the same for nearly every digit of the one before it. */
  let last: { from: number; sum: number; ends: number[] } = { from: -1, sum: 0, ends: [] }
  /** Puts into `ends` where the last number can end, if number `i` starts at `from` and those before it are `sum`. */
  const read = (from: number, i: number, sum: number, ends: number[]) => {
    const isZero = text.charCodeAt(from) === 48
    const isHex = isZero && (text.charCodeAt(from + 1) | 32) === X && digitOf(text.charCodeAt(from + 2)) < 16
    const isListed = (n: number) => (i === 3 ? list.hasNumber(n) : i === 0 && isHex ? hexAddress(n, list.hasNarrow, list) !== null : list.numbers.has(n))
    const base = isHex ? 16 : isZero ? 8 : 10
    const first = isHex ? from + 2 : from
    const max = first + (isHex ? MAX_HEX : MAX_DIGITS)
    const limit = 256 * WEIGHTS[i]
    let value = 0
    let isHit = isZero && isListed(sum)
    // Of 0x1, the 0 alone can be one too.
    if (isHex && isHit) ends.push(from + 1)
    let to = first
    for (; to < max; to++) {
      const digit = digitOf(text.charCodeAt(to))
      if (digit >= (isHex ? 16 : 10)) break
      const next = digit < base ? value * base + digit : Infinity
      // With more digits it only gets larger.
      if (next >= limit) return
      if (next !== value) isHit = isListed(sum + next)
      value = next
      if (isHit) ends.push(to + 1)
    }
    if (i === 3 || value > 255) return
    const behind = behindSeparator(to)
    if (behind < 0 || digitOf(text.charCodeAt(behind)) > 9) return
    const all = sum + value * WEIGHTS[i]
    if (i) return read(behind, i + 1, all, ends)
    if (last.from !== behind || last.sum !== all) {
      last = { from: behind, sum: all, ends: [] }
      read(behind, 1, all, last.ends)
    }
    for (const end of last.ends) ends.push(end)
  }
  const ends: number[] = []
  for (let at = 0; at < text.length; at++) {
    if (digitOf(text.charCodeAt(at)) > 9) continue
    ends.length = 0
    read(at, 0, 0, ends)
    if (!ends.length) continue
    const isEdge = edge(at, "start")
    if (!isEdge && GOES_BEFORE.test(text.slice(Math.max(0, at - 2), at)) && !ESCAPE.test(text.slice(Math.max(0, at - MAX_ESCAPE), at))) continue
    for (let k = ends.length - 1; k >= 0; k--) {
      const to = ends[k]
      if (to - at < MIN_NUMBERS) break
      if (!edge(to, "end") && (!isEdge || GOES_ON.test(text.slice(to, to + 2)))) continue
      const ip = fromNumbers(text.slice(at, to), isRare ? RARE_SPLIT : SIMPLE_SPLIT, list)
      if (ip === null) continue
      add(out, { from: at, to, ip })
      at = nextPlace(at, to, edge) - 1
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
  const usual = both(both(findDotted(text, isRare, list, edge), findNumbers(text, isRare, list)), findHexDigits(text, 8, (digits) => {
    const ip = hexAddress(parseInt(digits, 16), (n) => list.numbers.has(n), list)
    return ip !== null && !DATE.test(digits) ? ip : null
  }, edge))
  const found = both(usual, findNumbersBetween(text, usual, isRare, list))
  return edge ? both(found, findNumbersAtEdges(text, isRare, list, edge)) : found
}

/** 20261230 */
const DATE = /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/
/** `chars` as a table, by their codes. */
const tableOf = (chars: string) => Uint8Array.from({ length: 128 }, (_, code) => Number(chars.includes(String.fromCharCode(code))))
const HEX = tableOf("0123456789abcdefABCDEF")
const isIn = (table: Uint8Array, text: string, i: number) => {
  const code = text.charCodeAt(i)
  return code < 128 && table[code] === 1
}
/**
 * Where the next `size` characters in a row start that are all in `table`, from `at` on, or -1. The
 * last one of them is looked at first, so that most of a text is skipped: this takes a small part of
 * the time of a regular expression, and nearly every text has none.
 */
function nextRun(text: string, table: Uint8Array, size: number, at: number): number {
  while (at + size <= text.length) {
    let i = at + size - 1
    while (i >= at && isIn(table, text, i)) i--
    if (i < at) return at
    at = i + 1
  }
  return -1
}
const ID_BEHIND = /^-[0-9a-f]{4}-[0-9a-f]{4}-/i
/**
 * Addresses written as `size` hex digits and nothing else, which stand alone: not within longer
 * ones, such as hashes and IDs. `addressOf` gets them, and says which listed address they are.
 */
function findHexDigits(text: string, size: 8 | 32, addressOf: (digits: string) => string | null, edge?: Edge): AddressSpan[] {
  const out: AddressSpan[] = []
  for (let index = nextRun(text, HEX, size, 0), end = 0; index >= 0; index = nextRun(text, HEX, size, end)) {
    end = index + size
    while (isIn(HEX, text, end)) end++
    const run = text.slice(index, end)
    const read = (at: number) => {
      const ip = addressOf(run.slice(at, at + size))
      if (ip === null) return false
      const from = index + at
      const to = from + size
      const before = text.slice(Math.max(0, from - MAX_ESCAPE), from)
      if (/[0-9a-z]$/i.test(before) && !ESCAPE.test(before) && !edge?.(from, "start")) return false
      if (/^[0-9a-z]/i.test(text.slice(to, to + 1)) && !edge?.(to, "end")) return false
      if (ID_BEHIND.test(text.slice(to, to + 11))) return false
      out.push({ from, to, ip })
      return true
    }
    // The digits before them can be the end of an escape: %20 or \x0a. Without a blank in it, a run has one other place.
    if (!edge) read(run.length - size)
    else for (let at = 0; at + size <= run.length; ) at += read(at) ? size : 1
  }
  return out
}

/** All of both, in order. The same digits can be read in both ways: then the first one says what they are. */
function both(found: AddressSpan[], more: AddressSpan[]): AddressSpan[] {
  if (!found.length || !more.length) return found.length ? found : more
  const out: AddressSpan[] = []
  for (let i = 0, k = 0; i < found.length || k < more.length; ) {
    const isMore = i >= found.length || (k < more.length && more[k].from < found[i].from)
    add(out, isMore ? more[k++] : found[i++])
  }
  return out
}

function findDotted(text: string, isRare: boolean, list: AddressList, edge?: Edge): AddressSpan[] {
  const out: AddressSpan[] = []
  const { anywhere, here, between } = isRare ? RARE_V4 : V4
  /** Where the number behind the separator at `at` starts, or -1. */
  const behindSeparator = (at: number) => {
    between.lastIndex = at
    return between.test(text) ? between.lastIndex : -1
  }
  const startsOf = (m: RegExpExecArray) => {
    const b = behindSeparator(m.index + m[1].length)
    const c = behindSeparator(b + m[2].length)
    return [m.index, b, c, behindSeparator(c + m[3].length)]
  }
  const isEven = (m: RegExpExecArray) => {
    const at = startsOf(m)
    const [one, two, three] = [1, 2, 3].map((i) => text.slice(at[i - 1] + m[i].length, at[i]))
    return one === two && two === three
  }
  const isListedAt = (at: number) => {
    here.lastIndex = at
    const m = here.exec(text)
    return m !== null && read(m) !== null
  }
  const read = (m: RegExpExecArray): AddressSpan | null => {
    const [all, first, b, c, last] = m
    // Of two kinds, one of them "_", it is most likely a time in the name of a file: 2026-10-07_09-14-10.
    const lines = all.split("_").length - 1
    if (lines && lines < 3) return null
    const before = text.slice(Math.max(0, m.index - MAX_ESCAPE), m.index)
    const lastAt = m.index + all.length - last.length
    const tails = ends(last, isOctet, 3, behind(lastAt, edge))
    if (!tails.length) return null
    /**
     * One of a range in reverse. Its first number is the one that the mask shows, and in a range each
     * one counts, so the digits of an escape must not be in it: %207.100.51.198 is %20 and 7.
     */
    let inRange: AddressSpan | null = null
    for (const at of starts(first, before, isOctet, 3, behind(m.index, edge))) {
      if (inRange && !(at > 0 && ESCAPE.test(before + first.slice(0, at)))) continue
      for (const n of tails) {
        const octets = [first.slice(at), b, c, last.slice(0, n)].map(Number)
        const span = { from: m.index + at, to: lastAt + n }
        const ip = octets.join(".")
        if (list.has(ip)) return { ...span, ip }
        const reversed = octets.reverse().join(".")
        if (list.hasExact(reversed)) return { ...span, ip: reversed }
        if (n === last.length && (list.hasNarrow(numberOf(reversed)) || (list.has(reversed) && arpaEnd(text, span.to) > span.to))) {
          inRange = { ...span, ip: reversed }
          break
        }
      }
    }
    return inRange
  }
  let at = 0
  /**
   * Where another address can start within the last number of the one before it: when that ended in
   * a run of digits, at each of them, for the one could as well be shorter, and else at an edge.
   */
  let places: number[] = []
  /**
   * The second to the last number of one with another number behind it, when none starts there: in
   * 100_100.64.0.1 the first four numbers can be one of a range, and the last four as well. Those
   * count when they have the same separator throughout, and both have one mask.
   */
  let later: number[] = []
  for (;;) {
    const place = places.shift()
    const other = place === undefined ? later.shift() : undefined
    const start = place ?? other
    const re: RegExp = start === undefined ? anywhere : here
    re.lastIndex = start ?? at
    const m = re.exec(text)
    if (!m) {
      if (start === undefined) return out
      continue
    }
    const span = other === undefined || isEven(m) ? read(m) : null
    if (span && (other === undefined || span.to > at)) {
      add(out, span)
      at = span.to
      const isGlued = /\d/.test(text[at] ?? "")
      places = []
      for (let i = m.index + m[0].length - m[4].length + 1; i <= at; i++) if (isGlued || (i < at && edge?.(i, "start"))) places.push(i)
      const next = behindSeparator(at)
      const [, second, third, fourth] = startsOf(m)
      // The fourth is all that both have, so that also needs the same separator before it: not 192.0.2.10-12-30-05.
      later = next < 0 || isListedAt(next) ? [] : text.slice(third + m[3].length, fourth) === text.slice(at, next) ? [second, third, fourth] : [second, third]
    } else if (start === undefined) at = m.index + m[1].length // It can start at a later number: "1.2.100.64.0.1".
  }
}

/** With a zone, such as %eth0, behind what can be an address. What reads as an escape (%20) is not one: another address can follow it. */
const V6_RUN = /(?<![0-9A-Fa-f:.])[0-9A-Fa-f:.]+(?:(?<=:[0-9A-Fa-f]{0,4}:[0-9A-Fa-f.]{0,15})%(?![0-9A-Fa-f]{2})\w{1,16})?/g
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
/** Not with a dot: behind an address that is a mask by now, a run can start with one, as in ".64:ff9b::1". */
const isGroup = (s: string) => s.length <= 4 && !s.includes(".")
/** Longer than any address with its zone. */
const MAX_V6 = 64
/** The length without colons and dots at the end, or without dots only. */
function trimmed(s: string, colons = true): number {
  let n = s.length
  while (n && ((colons && s[n - 1] === ":") || s[n - 1] === ".")) n--
  return n
}

/** The listed IPv4 address that an IPv6 one is made from, in 2002:…::/16, 64:ff9b::/96 or ::/96. */
function within(ip: string, list: AddressList): string | null {
  if (!/^(?:2002:|0*64:ff9b:|[0:]+:)/i.test(ip)) return null
  const all = groupsOf(ip)
  const at = embeddedAt(all)
  // ::1 and the like are addresses of their own.
  if (at < 0 || all[at] < 256) return null
  const v4 = dotted(all[at] * 65536 + all[at + 1])
  return list.has(v4) ? `::${v4}` : null
}

/** Two colons, each in any of its forms (COLON). */
const TWO_COLONS = /(?::|3a|58|colon)[^]*?(?::|3a|58|colon)/i
/** Whether an IPv6 address with colons can be in the text: every one has two, and most texts don't. */
export const mayHaveV6 = (raw: string): boolean =>
  raw.indexOf(":", raw.indexOf(":") + 1) > 0 || ((raw.includes("%") || raw.includes("\\") || raw.includes("&")) && TWO_COLONS.test(raw))

/** Listed IPv6 addresses: each in a run of hex digits and colons, which can have a word before it or a port after it. */
export function findMaskedV6(raw: string, list: AddressList, edge?: Edge): AddressSpan[] {
  const found = both(both(findV6WithDashes(raw, list, edge), findV6Digits(raw, list)), findV6Alone(raw, list, edge))
  if (!mayHaveV6(raw)) return found
  const { text, at: origin } = decoded(raw)
  const usual = both(findInRuns(text, origin, list), found)
  return edge ? both(usual, findV6AtEdges(text, origin, list, edge)) : usual
}

/** Of the 32 digits of an address: its groups. */
const groupsOfDigits = (digits: string) => digits.match(/.{4}/g)!.map((g) => parseInt(g, 16))
const written = (groups: ArrayLike<number>) => Array.from(groups, (g) => g.toString(16)).join(":")

/** 20010db8000000000000000000000010. */
export const findV6Alone = (text: string, list: AddressList, edge?: Edge): AddressSpan[] => findHexDigits(text, 32, (digits) => {
  const groups = groupsOfDigits(digits)
  return list.hasNarrowGroups(groups) ? written(groups) : null
}, edge)

/** Seven dashes, or two of them in a row that stand for the zeros. Without either, words, dates and IDs are none. */
const DASHED = /[0-9a-f]--|[0-9a-f]-(?:[0-9a-f]{1,4}-){6}[0-9a-f]/i
/** 2001-db8--10, as in host names. */
function findV6WithDashes(text: string, list: AddressList, edge?: Edge): AddressSpan[] {
  if (!text.includes("-") || !DASHED.test(text)) return []
  // Of the same length. What has colons is read by itself.
  const plain = text.replace(/[:-]/g, (c) => (c === "-" ? ":" : " "))
  // Other words with dashes can be before it, but "--1" is an option more likely than an address.
  return findV6AtEdges(plain, (i) => i, list, (i, side) => (side === "start" ? plain[i] !== ":" : edge?.(i, side) === true))
}

/** What can be between two digits. */
const BETWEEN = `(?:${SIMPLE_DOT}|[_-])`
const DIGITS = new RegExp(`[0-9a-f](?:${BETWEEN}[0-9a-f]){31,}`, "gi")
/** All characters that DIGITS can have, and how many it has at least. */
const IN_DIGITS = tableOf("0123456789abcdefABCDEF.\\[](){}oOtTxXuU%_-")
const MIN_DIGITS = 63
const DIGIT = new RegExp(`([0-9a-f])(?:${BETWEEN}|$)`, "gi")
/** 0.1.0.0. and so on up to .1.0.0.2.ip6.arpa, also the other way round. */
function findV6Digits(text: string, list: AddressList): AddressSpan[] {
  const out: AddressSpan[] = []
  if (nextRun(text, IN_DIGITS, MIN_DIGITS, 0) < 0) return out
  for (const { 0: run, index } of text.matchAll(DIGITS)) {
    const digits = [...run.matchAll(DIGIT)].map((m) => ({ at: index + m.index, value: parseInt(m[1], 16) }))
    // From each on, 32 of them. Most are settled by their first group.
    const group = (at: number, step: 1 | -1) => (((((digits[at].value << 4) | digits[at + step].value) << 4) | digits[at + 2 * step].value) << 4) | digits[at + 3 * step].value
    const read = (first: number, step: 1 | -1) => {
      if (!list.heads[group(first, step)]) return null
      const groups = Array.from({ length: 8 }, (_, i) => group(first + 4 * i * step, step))
      return list.mayHaveGroups(groups) ? readV6(written(groups), list) : null
    }
    for (let i = 0; i + 32 <= digits.length; i++) {
      const ip = read(i, 1) ?? read(i + 31, -1)
      if (ip === null) continue
      out.push({ from: digits[i].at, to: digits[i + 31].at + 1, ip })
      i += 31
    }
  }
  return out
}

/** The listed address that `text` is, or that one is made from which it is. */
function readV6(text: string, list: AddressList): string | null {
  return !net.isIPv6(text) ? null : list.has(text) ? text : within(text, list)
}

const all = new Uint16Array(8)
/** Whether an address of these groups can be on the list: `count` of them in `groups`, and zeros from `gap` on if that is not negative. */
function mayHave(groups: Uint16Array, count: number, gap: number, list: AddressList): boolean {
  if (gap < 0 ? count !== 8 : count > 7) return false
  const head = gap < 0 ? 8 : gap
  for (let i = 0; i < 8; i++) all[i] = i < head ? groups[i] : i < 8 - count + head ? 0 : groups[i - 8 + count]
  return list.mayHaveGroups(all)
}

const groups = new Uint16Array(10)
/**
 * Puts into `ends` where an address on the list can end that starts at `at`, in order, by the
 * values of its groups alone.
 */
function endsOfV6(run: string, at: number, list: AddressList, ends: number[]) {
  let count = 0
  let gap = -1
  let digits = 0
  let to = at
  for (; to < run.length; to++) {
    const code = run.charCodeAt(to)
    const digit = digitOf(code)
    if (digit < 16) {
      if (digits === 4) return
      groups[count] = (digits ? groups[count] * 16 : 0) + digit
      digits++
      if (mayHave(groups, count + 1, gap, list)) ends.push(to + 1)
    } else if (code !== COLON_CODE) break
    else if (digits) {
      // Most starts end here.
      if (!count && gap < 0 && !list.heads[groups[0]]) return
      if (++count === 8) return
      digits = 0
    } else if (to === at) {
      if (run.charCodeAt(to + 1) !== COLON_CODE || !list.heads[0]) return
    } else {
      if (gap >= 0) return
      gap = count
      if (mayHave(groups, count, gap, list)) ends.push(to + 1)
    }
  }
  if (digits && run[to] === ".") {
    // The last two groups as an IPv4 address.
    let n = 0
    let octet = 0
    let dots = 0
    let size = 0
    for (to -= digits; to < run.length; to++) {
      const digit = digitOf(run.charCodeAt(to))
      if (digit < 10) {
        octet = octet * 10 + digit
        if (++size > 3 || octet > 255) return
        if (dots < 3) continue
        groups[count] = n >>> 8
        groups[count + 1] = (n & 255) * 256 + octet
        if (count < 7 && mayHave(groups, count + 2, gap, list)) ends.push(to + 1)
      } else {
        if (run[to] !== "." || !size || dots === 3) break
        n = n * 256 + octet
        dots++
        octet = size = 0
      }
    }
  }
  // With a zone, which says nothing about the address.
  if (run[to] === "%" && ends.at(-1) === to) for (let i = to + 2; i <= run.length; i++) ends.push(i)
}

/** Those that have a place at one of their ends or both where a blank can be. See findNumbersAtEdges. */
function findV6AtEdges(text: string, origin: (i: number) => number, list: AddressList, edge: Edge): AddressSpan[] {
  const out: AddressSpan[] = []
  const ends: number[] = []
  for (const { 0: run, index } of text.matchAll(V6_RUN)) {
    if (run.indexOf(":", run.indexOf(":") + 1) <= 0) continue
    // Where a group can start or end as the text is, and where it can with a blank.
    const isPlace = (i: number) => i === 0 || i === run.length || run[i - 1] === ":" || run[i] === ":" || run[i] === "%" || run[i] === "."
    const isEdge: Edge = (i, side) => edge(origin(index + i), side)
    for (let at = 0; at < run.length; at++) {
      ends.length = 0
      endsOfV6(run, at, list, ends)
      if (!ends.length) continue
      const starts = isEdge(at, "start")
      if (!starts && !isPlace(at)) continue
      for (let k = ends.length - 1; k >= 0; k--) {
        const to = ends[k]
        if (!isEdge(to, "end") && !(starts && isPlace(to))) continue
        const ip = readV6(run.slice(at, to), list)
        if (ip === null) continue
        add(out, { from: origin(index + at), to: origin(index + to), ip })
        // Where it goes on like an address, another one can start at every group of it. See findInRuns.
        if (run[to] !== ":") at = nextPlace(at, to, isEdge) - 1
        break
      }
    }
  }
  return out
}

function findInRuns(text: string, origin: (i: number) => number, list: AddressList): AddressSpan[] {
  const out: AddressSpan[] = []
  const listed: number[] = []
  for (const { 0: run, index } of text.matchAll(V6_RUN)) {
    const second = run.indexOf(":", run.indexOf(":") + 1)
    if (second <= 0) continue
    /** Where an address on the list can end that starts at `at`. */
    const endsAt = (at: number) => {
      listed.length = 0
      endsOfV6(run, at, list, listed)
      return listed
    }
    const zone = run.indexOf("%")
    const bare = zone < 0 ? run : run.slice(0, zone)
    const end = trimmed(run)
    // A full stop can be behind it, also when it ends in "::".
    const tos = new Set([run.length, trimmed(run, false), end, bare.length])
    // The last group, with what is glued to it, and with a port after a dot.
    const body = bare.slice(0, trimmed(bare))
    const colon = body.lastIndexOf(":") + 1
    const [group] = body.slice(colon).split(".")
    for (const n of ends(group, isGroup, 4)) tos.add(colon + n)
    tos.add(run.slice(0, end).lastIndexOf(":"))
    search: for (let from = 0; from >= 0 && from < run.length; from = run.indexOf(":", from) + 1 || -1) {
      const next = run.indexOf(":", from)
      const first = next < 0 ? "" : run.slice(from, next)
      // By counting, which takes much less time than to read each of them. In nearly every text there is none.
      let isAny = false
      for (let start = from + Math.max(0, first.length - 4); !isAny && start <= from + first.length; start++) isAny = endsAt(start).length > 0
      if (!isAny) continue
      const offsets = first ? starts(first, text.slice(Math.max(0, index + from - MAX_ESCAPE), index + from), isGroup, 4) : [0]
      // One that starts with "::" can have an escape in front of it that looks like a group: \x0a::1.
      if (first && run[next + 1] === ":" && ESCAPE.test(text.slice(Math.max(0, index + next - MAX_ESCAPE), index + next))) offsets.push(first.length)
      for (const at of offsets) {
        const start = from + at
        const listed = endsAt(start)
        if (!listed.length) continue
        // No address goes on with a second "::", or with a ninth group.
        const isWhole = (to: number) => run[to] === ":" && (run[to + 1] === ":" || !run.slice(start, to).includes("::"))
        for (const to of [...tos, ...listed.filter(isWhole)]) {
          if (to <= start || to - start > MAX_V6 || !listed.includes(to)) continue
          const ip = readV6(run.slice(start, to), list)
          if (ip === null) continue
          const span = { from: origin(index + start), to: origin(index + to), ip }
          const last = out.at(-1)
          if (!last || span.from >= last.to) out.push(span)
          else out[out.length - 1] = { from: Math.min(last.from, span.from), to: Math.max(last.to, span.to), ip: span.to < last.to ? last.ip : ip }
          // What is behind a colon is something else: 2001:db8::10::face. Or it belongs to another address, which
          // starts in this one or behind it: fe80::2001:db8::10. Those that overlap have one mask.
          if (run[to] !== ":") break search
          break
        }
      }
    }
  }
  return out
}
