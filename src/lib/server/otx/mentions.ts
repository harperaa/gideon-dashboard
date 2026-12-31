// Whether a text has anything to do with an address, however it is written there: a listed name
// can hold one as 203-0-113-9 or backwards, and an IPv6 address can have an IPv4 one inside. This
// only decides that something is NOT sent, so what might be a mention is one. What is masked is
// decided in ../always-mask, and what is purged in lib/purge/core; both know fewer forms.
import net from "node:net"
import { formsForMasking, hasHidden } from "@/lib/purge/hidden-chars"
import { findMaskedV4, findMaskedV6, type AddressList } from "../mask-addresses"
import { bytesOf } from "./public-ip"

const ESC = "\x1b"
/** Stands for it while the others are left out. */
const ESC_KEPT = "\ue01b"
/**
 * The text, and all that it can be read as without the characters in it that don't show. Also with
 * a terminal's escape characters left in it: a value can end at one, whatever is hidden in the value.
 */
export const readings = (text: string): string[] => [text, ...formsForMasking(text).map((f) => f.text), ...(text.includes(ESC) ? readings(text.replaceAll(ESC, ESC_KEPT)).map((t) => t.replaceAll(ESC_KEPT, ESC)) : [])]

/** An accent goes with its letter. It only counts as hidden when it shows as nothing, as a variation selector does. */
const ACCENT = /(?!\p{Default_Ignorable_Code_Point})\p{M}/u

/**
 * Whether a character that doesn't show stands inside a word or an address. With different ones,
 * inside a listed value and beside it, no reading above has the value alone: such a text is
 * neither kept nor sent.
 */
export function hiddenInWord(text: string): boolean {
  if (!hasHidden(text)) return false
  let word = false
  let hidden = false
  for (const c of text.normalize("NFC")) {
    if (hasHidden(c) && !ACCENT.test(c)) hidden = word
    else if (/\s/.test(c)) word = hidden = false
    else if (hidden) return true
    else word = true
  }
  return false
}

const canonical = (ip: string) => (net.isIPv6(ip) ? new net.SocketAddress({ address: ip.split("%")[0], family: "ipv6" }).address : ip)
const familyOf = (ip: string) => (net.isIPv4(ip) ? "ipv4" : "ipv6")
const grouped = (hex: string) => hex.match(/.{4}/g)!.join(":")

/** Smaller prefixes, which are larger ranges, don't count. */
interface Min {
  ipv4: number
  ipv6: number
}
/** The addresses and ranges in some texts. */
class Found {
  named = new Set<string>()
  ranges = new net.BlockList()
  private known = new Set<string>()
  private spelled = new Set<string>()
  private min: Min
  constructor(min: Min) {
    this.min = min
  }
  add(ip: string) {
    // A long text has the same ones many times, and reading an address takes longer than this.
    if (this.spelled.has(ip)) return
    this.spelled.add(ip)
    if (net.isIP(ip)) this.named.add(canonical(ip))
  }
  /** Forwards and backwards. */
  addBoth(octets: (string | number)[]) {
    const numbers = octets.map(Number)
    this.add(numbers.join("."))
    this.add(numbers.reverse().join("."))
  }
  addNumber(n: number) {
    if (n < 2 ** 32) this.addBoth([Math.floor(n / 2 ** 24), (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
  }
  /** All 32 digits of an IPv6 address, forwards and backwards. */
  addHex(hex: string) {
    this.add(grouped(hex))
    this.add(grouped([...hex].reverse().join("")))
  }
  addSubnet(ip: string, prefix: number) {
    if (!net.isIP(ip)) return
    const family = familyOf(ip)
    if (prefix < this.min[family] || prefix > (family === "ipv4" ? 32 : 128) || this.isKnown(`${ip}/${prefix}`)) return
    this.ranges.addSubnet(ip, prefix, family)
  }
  addSpan(from: string, to: string) {
    if (!net.isIP(from) || net.isIP(from) !== net.isIP(to) || this.isKnown(`${from}-${to}`)) return
    const family = familyOf(from)
    const start = (ip: string) => (family === "ipv4" ? ip.split(".").map(Number) : bytesOf(canonical(ip))).slice(0, this.min[family] / 8).join()
    if (start(from) !== start(to)) return
    try {
      this.ranges.addRange(from, to, family)
    } catch {
      // the other way round
    }
  }
  private isKnown(range: string) {
    const known = this.known.has(range)
    this.known.add(range)
    return known
  }
}

/** More than this between two numbers, and they don't belong together. */
const MAX_GAP = 6
/** What says in which base a number is, or that it is a character: 0xcb, 0o313, \xcb, %cb, &#203. */
const MARK = /(?:(?<![0-9a-z])0[xo]|\\x|\\u00|%|&#x?)(?=[0-9a-f])/gi
const BASES: [RegExp, number][] = [[/^\d{1,4}$/, 10], [/^[0-7]{1,6}$/, 8], [/^[0-9a-f]{1,4}$/i, 16]]
/** Four numbers as addresses. `hex`: they can be hexadecimal, which short words look like too. */
function ofFour(parts: string[], hex: boolean): string[] {
  return BASES.flatMap(([form, base]) => {
    if (!parts.every((p) => form.test(p)) || (base === 16 && !(hex && (parts.every((p) => p.length === 2) || parts.some((p) => /\d/.test(p)))))) return []
    const numbers = parts.map((p) => parseInt(p, base))
    return numbers.some((n) => n > 255) ? [] : [numbers.join("."), numbers.reverse().join(".")]
  })
}
/**
 * Numbers in a row that are an address, with anything between them and in any base. `each` gets
 * the addresses they can be, and where they end. `loose`: other digits can stand right before the
 * first and right after the last one.
 */
function numbersIn(text: string, loose: boolean, each: (ips: string[], to: number) => void) {
  const runs = [...text.matchAll(/[0-9a-f]+/gi)]
  const isLetter = (at: number) => /\p{L}/u.test(text[at] ?? "")
  const starts = (run: string) => [run, ...(loose ? [1, 2, 3, 4].filter((n) => n < run.length).map((n) => run.slice(-n)) : [])]
  const ends = (run: string) => [run, ...(loose ? [1, 2, 3, 4].filter((n) => n < run.length).map((n) => run.slice(0, n)) : [])]
  const seen = new Set<string>()
  const sixes = [...text.matchAll(/[0-9a-f:-]{6,}|(?<![0-9a-f])[0-9a-f]{1,4}([^0-9a-f\n]{1,6})(?:[0-9a-f]{1,4}\1){6}[0-9a-f]{1,4}(?![0-9a-f])/gi)]
    .filter(([m, gap]) => gap || (m.length <= 45 && net.isIPv6(m.replaceAll("-", ":"))))
    .map((m) => ({ from: m.index, to: m.index + m[0].length }))
  // How many before this one belong to it, and how many of those without a letter in between.
  let near = 0
  let plain = 0
  for (const [i, run] of runs.entries()) {
    const before = runs[i - 1]
    const gap = before ? text.slice(before.index + before[0].length, run.index) : "\n"
    const isNear = gap.length <= MAX_GAP && !gap.includes("\n")
    near = isNear ? near + 1 : 0
    plain = isNear && !/\p{L}/u.test(gap) ? plain + 1 : 0
    const to = run.index + run[0].length
    const last = (n: number) => runs.slice(i - n + 1, i + 1).map((r) => r[0])
    const isWord = (n: number) => loose || (!isLetter(runs[i - n + 1].index - 1) && !isLetter(to))
    if (near >= 3) {
      const [a, b, c, d] = last(4)
      const isBytes = [a, b, c, d].every((p) => p.length === 2) && /\d/.test(a + b + c + d)
      const hex = plain >= 3 && (isBytes || isWord(4))
      const key = [a, b, c, d, hex, text.slice(to, to + 6)].join()
      if (!seen.has(key)) {
        seen.add(key)
        const ips = starts(a).flatMap((first) => ends(d).flatMap((end) => ofFour([first, b, c, end], hex)))
        if (ips.length) each(ips, to)
      }
    }
    // cb00:7109. In an IPv6 address they are found by insideOf, and here would stand for all that begin like it.
    while (sixes[0]?.to < to) sixes.shift()
    if (plain >= 1 && !(sixes[0]?.from <= before.index) && isWord(2)) {
      const [a, b] = last(2)
      if (a.length >= 4 && b.length >= 4 && (loose || a.length + b.length === 8)) each(ofFour([...(a.slice(-4) + b.slice(0, 4)).match(/../g)!], true), to)
    }
    if (plain >= 7) {
      const groups = last(8)
      if (groups.slice(1, 7).every((s) => s.length <= 4)) {
        each(starts(groups[0]).flatMap((first) => ends(groups[7]).map((end) => [first, ...groups.slice(1, 7), end])).flatMap((all) => [all.join(":"), all.toReversed().join(":")]), to)
      }
    }
    if (plain >= 15) {
      const pairs = last(16)
      if (pairs.slice(1, 15).every((s) => s.length === 2)) {
        const all = [pairs[0].slice(-2).padStart(2, "0"), ...pairs.slice(1, 15), pairs[15].slice(0, 2).padStart(2, "0")]
        each([grouped(all.join("")), grouped(all.toReversed().join(""))], to)
      }
    }
  }
}

/** Every number in the text with so many digits, without zeros before it. `loose`: also as a part of a longer one. */
function digitsIn(text: string, digits: string, min: number, max: number, loose: boolean): string[] {
  if (!loose) return [...text.matchAll(new RegExp(`(?<![${digits}])0*([${digits}]{${min},${max}})(?![${digits}])`, "gi"))].map((m) => m[1])
  return [...text.matchAll(new RegExp(`[${digits}]{${min},}`, "gi"))].flatMap(([run]) => {
    const out: string[] = []
    for (let n = min; n <= max; n++) for (let at = 0; at + n <= run.length; at++) out.push(run.slice(at, at + n))
    return out
  })
}

/** An address of two to four numbers as programs read it: the last one fills what is left. 0xcb.0.0161.9, 203.0.28937. */
const PROGRAM_FORM = /(?<![\w.])(?:0x[0-9a-f]{1,8}|\d{1,12})(?:\.(?:0x[0-9a-f]{1,8}|\d{1,12})){1,3}(?!\w|\.\w)/gi
function asPrograms(text: string): number | null {
  const numbers = text.split(".").map((p) => (/^0x/i.test(p) ? parseInt(p, 16) : /^0[0-7]+$/.test(p) ? parseInt(p, 8) : Number(p)))
  const last = numbers.pop()!
  const room = 256 ** (4 - numbers.length)
  // Of two numbers, small ones are a version more likely.
  if (numbers.some((n) => n > 255) || last >= room || (numbers.length === 1 && last < 256)) return null
  return numbers.reduce((sum, n, i) => sum + n * 256 ** (3 - i), last)
}

const OPEN = "[\"'`<({[]*"
const CLOSE = "[\"'`>)}\\]]*"
const NUMBER = "(?:0x[0-9a-f]{1,8}|\\d{1,11})"
const PORT = "(?::(\\d{1,5}))?"
/** The port can be meant as a prefix, 192.0.2.0:24 for 192.0.2.0/24: the address is the first one of that range. */
const isRange = (ip: string, port: number) => port <= 32 && ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0) % 2 ** (32 - port) === 0
/** One address and nothing else, but for a word before it (`ip-192.0.2.1`), quotes or brackets, a port and a full stop. */
const WHOLE = new RegExp(`^(?:\\p{L}+[ :=@_-] ?)?${OPEN}(${NUMBER}(?:\\.${NUMBER}){3})${CLOSE}${PORT}${CLOSE}\\.?$`, "iu")
/** The address in its one spelling, with ::ffff:192.0.2.1 as IPv4. Null when it is none, or a range. */
export function plainAddress(text: string): string | null {
  const ip = net.isIP(text) ? canonical(text) : ""
  return (/^::ffff:([\d.]+)$/.exec(ip)?.[1] ?? ip) || null
}
/**
 * Every address that an entry can name when it is read whole. Unlike the search below, this must not
 * find too much: a part of an address, one with a mistake in it and a range name none.
 */
export function namedWhole(entry: string): string[] {
  return readings(entry).flatMap((form) => {
    const text = form.normalize("NFKC").trim().replace(/[[(]\.[\])]/g, ".")
    const v6 = plainAddress(text.replace(/\.$/, ""))
    if (v6) return v6
    const [, address, port] = WHOLE.exec(text) ?? []
    if (!address) return []
    // With zeros before a number, people and programs can mean different ones.
    const numbers = address.split(".").map(Number)
    const n = asPrograms(address)
    const ips = [
      ...(/^[\d.]+$/.test(address) && numbers.every((x) => x <= 255) ? [numbers.join(".")] : []),
      ...(n === null ? [] : [[n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".")]),
    ]
    // When one of them can be a range, a range can be meant.
    return port !== undefined && ips.some((ip) => isRange(ip, Number(port))) ? [] : ips
  })
}

const ALL_HEADS = new Uint8Array(0x10000).fill(1)
/** Every reading of the text as an address, forwards and backwards. */
function addressesIn(text: string, loose: boolean, found: Found) {
  const add = (ip: string) => {
    found.add(ip)
    return false // so that the search goes on with the next reading
  }
  const hasNumber = (n: number) => add([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."))
  // A list that has none of them, and so is asked for all.
  const every: AddressList = { has: add, hasExact: add, hasNumber, numbers: Object.assign(new Set<number>(), { has: hasNumber }), mayHaveGroups: () => true, heads: ALL_HEADS }
  findMaskedV4(text, every)
  findMaskedV6(text, every)
  // An IPv6 address in a host name: 2001-db8-0-0-0-0-0-1, 2001-db8--1.
  for (const [run] of text.matchAll(/[0-9a-f]{1,4}(?:[-.:]{1,2}[0-9a-f]{0,4}){2,}/gi)) {
    const parts = run.split(/[-.:]/)
    for (let from = 0; from < parts.length; from++) {
      for (let to = from + 3; to <= Math.min(parts.length, from + 9); to++) add(parts.slice(from, to).join(":"))
    }
  }
  for (const [form] of text.matchAll(PROGRAM_FORM)) {
    const n = asPrograms(form)
    if (n !== null) found.addNumber(n)
  }
  // As one number, with and without separators in it.
  for (const hex of digitsIn(text, "0-9a-f", 32, 32, loose)) found.addHex(hex)
  for (const [digits] of text.matchAll(/(?<![0-9a-f][.:-])[0-9a-f](?:([.:-])[0-9a-f])(?:\1[0-9a-f]){30}(?![.:-]?[0-9a-f])/gi)) found.addHex(digits.replace(/[.:-]/g, ""))
  for (const digits of digitsIn(text, "0-9", 38, 39, loose)) {
    const hex = BigInt(digits).toString(16)
    if (hex.length <= 32) add(grouped(hex.padStart(32, "0")))
  }
  for (const hex of digitsIn(text, "0-9a-f", 8, 8, loose)) found.addNumber(parseInt(hex, 16))
  for (const digits of digitsIn(text, "0-9", 12, 12, loose)) found.addBoth(digits.match(/.{3}/g)!)
  for (const digits of digitsIn(text, "0-9", 8, 10, loose)) found.addNumber(Number(digits))
  for (const digits of digitsIn(text, "0-7", 9, 11, loose)) found.addNumber(parseInt(digits, 8))
}

/** How long the prefix of a netmask is, or of a wildcard such as 0.0.0.255. Null when it is another address. */
function prefixOf(mask: string): number | null {
  const octets = mask.split(".").map(Number)
  if (octets[0] !== 255 && octets[0] !== 0) return null
  const bits = octets.map((n) => n.toString(2).padStart(8, "0")).join("")
  const end = bits.search(bits[0] === "1" ? "0" : "1")
  return end < 0 ? 32 : end
}

/** Every range in the text: with a prefix or a mask, from one address to another, with a star or without its end, or as a zone of reverse DNS. */
function rangesIn(text: string, loose: boolean, bare: boolean, found: Found) {
  const plain = (v4: string) => v4.split(/[.-]/).map(Number).join(".")
  const V4 = "\\d{1,3}(?:[.-]\\d{1,3}){3}"
  const V6 = "[0-9a-f:]{0,45}:[0-9a-f:.]{0,45}"
  const TO = " ?(?:-|–|—|~|\\.\\.|to) ?"
  /** Not in the middle of a longer number or address. */
  const start = loose ? "" : "(?<![\\d.-])"
  const end = loose ? "" : "(?!\\d)"
  const each = (source: string, work: (...groups: string[]) => void) => {
    for (const [, ...groups] of text.matchAll(new RegExp(source, "gi"))) work(...groups)
  }
  const addZone = (octets: string[]) => found.addSubnet([...octets.map(Number), 0, 0, 0].slice(0, 4).join("."), 8 * octets.length)
  // Not the version in "agent-192-0-2-1/1.0".
  each(`(${V4})/(\\d{1,2})${loose ? "" : "(?!\\d|\\.\\d)"}`, (ip, prefix) => found.addSubnet(plain(ip), Number(prefix)))
  each(`${loose ? "" : "(?<![0-9a-f:.])"}(${V6})/(\\d{1,3})${end}`, (ip, prefix) => found.addSubnet(ip, Number(prefix)))
  each(`(${V4})(?:/| |netmask |mask ){1,3}(${V4})`, (ip, mask) => {
    const prefix = net.isIPv4(plain(mask)) ? prefixOf(plain(mask)) : null
    if (prefix !== null) found.addSubnet(plain(ip), prefix)
  })
  each(`(${V4})${TO}(${V4})`, (from, to) => found.addSpan(plain(from), plain(to)))
  each(`(?<![0-9a-f:.])(${V6})${TO}(${V6})`, (from, to) => found.addSpan(from, to))
  // 203.0.113.1-20, and with a range in any place: 203.0.110-115.0-255
  each(`(${V4})${TO}(\\d{1,3})(?![\\d-]|\\.\\d)`, (from, to) => found.addSpan(plain(from), [...plain(from).split(".").slice(0, 3), Number(to)].join(".")))
  each(`${start}((?:\\d{1,3}(?:-\\d{1,3})?\\.){3}\\d{1,3}(?:-\\d{1,3})?)${loose ? "" : "(?!\\d|\\.\\d)"}`, (text) => {
    if (!text.includes("-")) return
    const parts = text.split(".").map((part) => part.split("-").map(Number))
    found.addSpan(parts.map((p) => p[0]).join("."), parts.map((p) => p.at(-1)).join("."))
  })
  each(`${start}((?:\\d{1,3}[.-]){1,3})[*x](?![a-z\\d])`, (octets) => addZone(octets.split(/[.-]/).filter(Boolean)))
  each(`${start}((?:\\d{1,3}[.-]){3})(?!\\d)`, (octets) => addZone(octets.split(/[.-]/).filter(Boolean)))
  // Three numbers alone are a version more likely where nobody meant to list anything.
  if (bare) each("(?<![\\w./-])(\\d{1,3}\\.\\d{1,3}\\.\\d{1,3})(?![\\w-]|\\.\\w)", (octets) => addZone(octets.split(".")))
  each(`${loose ? "" : "(?<![\\d.])"}((?:\\d{1,3}\\.){1,3})in-addr\\.arpa`, (zone) => addZone(zone.split(".").filter(Boolean).reverse()))
  each("((?:[0-9a-f]\\.){1,32})ip6\\.arpa", (zone) => {
    const digits = zone.split(".").filter(Boolean).reverse().join("")
    const ip = grouped(digits.padEnd(32, "0"))
    found.addSubnet(ip, 4 * digits.length)
    if (digits.length >= 12) found.add(ip) // long enough to have the IPv4 address of 6to4 in it
  })
  // With the netmask or the address in hexadecimal, or the address as one number.
  each(`(${V4})(?:/| |netmask |mask ){1,3}(?:0x)?([0-9a-f]{8})(?![0-9a-f])`, (ip, mask) => {
    const prefix = prefixOf(mask.match(/../g)!.map((byte) => parseInt(byte, 16)).join("."))
    if (prefix !== null) found.addSubnet(plain(ip), prefix)
  })
  each(`(?<![0-9a-f])(?:0x)?([0-9a-f]{8}|\\d{9,10})/(\\d{1,2})(?!\\d)`, (number, prefix) => {
    // Eight digits can be either.
    for (const n of [...(number.length === 8 ? [parseInt(number, 16)] : []), ...(/^\d+$/.test(number) ? [Number(number)] : [])]) {
      if (n < 2 ** 32) found.addSubnet([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."), Number(prefix))
    }
  })
  // More last numbers: 203.0.113.1,5,9-12.
  each(`(${V4})((?:, ?\\d{1,3}(?:-\\d{1,3})?)+)(?![\\d-]|\\.\\d)`, (ip, others) => {
    const network = plain(ip).split(".").slice(0, 3)
    for (const [, from, to] of others.matchAll(/(\d+)(?:-(\d+))?/g)) {
      const first = [...network, Number(from)].join(".")
      found.add(first)
      if (to) found.addSpan(first, [...network, Number(to)].join("."))
    }
  })
}

/** All of these in a text. */
function search(text: string, loose: boolean, bare: boolean, found: Found) {
  // Also without what stands around the separators: 203 . 0 . 113 . 9, 203(dot)0(dot)113(dot)9.
  const tight = text.replace(/[ \t([{<]{0,3}\bdot\b[ \t)\]}>]{0,3}/gi, ".").replace(/[ \t]{0,3}([.:/])[ \t]{0,3}/g, "$1")
  for (const form of new Set([text, tight])) {
    addressesIn(form, loose, found)
    rangesIn(form, loose, bare, found)
  }
  for (const form of new Set([text, text.replace(MARK, " ")])) {
    numbersIn(form, loose, (ips, to) => {
      const [, prefix] = /^ ?\/ ?(\d{1,2})(?!\d|\.\d)/.exec(form.slice(to, to + 7)) ?? []
      for (const ip of ips) {
        found.add(ip)
        if (prefix) found.addSubnet(ip, Number(prefix))
      }
    })
  }
}

// ---- IPv4 inside IPv6 ----

const v4At = (bytes: number[], ...at: number[]) => at.map((i) => bytes[i]).join(".")
/** At any place, and as RFC 6052 has them around byte 8. Only what begins with 0 is left out: that is a gap. */
function insideOf(bytes: number[]): string[] {
  const found = [...Array.from({ length: 13 }, (_, i) => v4At(bytes, i, i + 1, i + 2, i + 3)), v4At(bytes, 5, 6, 7, 9), v4At(bytes, 6, 7, 9, 10), v4At(bytes, 7, 9, 10, 11)]
  // Decimal in the groups: 2001:db8::203:0:113:9.
  const groups = Array.from({ length: 8 }, (_, i) => ((bytes[2 * i] << 8) | bytes[2 * i + 1]).toString(16))
  for (let i = 0; i < 5; i++) found.push(groups.slice(i, i + 4).join("."))
  return [...found, teredo(bytes)].filter((ip) => net.isIPv4(ip) && !ip.startsWith("0."))
}
/** Teredo has the client's address with its bits inverted. */
const teredo = (bytes: number[]) => bytes.slice(12).map((b) => b ^ 255).join(".")
/** The one that an IPv6 address most likely stands for: in the last four bytes, or as 6to4 and Teredo have it. */
const standsFor = (bytes: number[]) => [v4At(bytes, 12, 13, 14, 15), ...(v4At(bytes, 0, 1) === "32.2" ? [v4At(bytes, 2, 3, 4, 5)] : []), ...(v4At(bytes, 0, 1, 2, 3) === "32.1.0.0" ? [teredo(bytes)] : [])]
  .filter((ip) => !ip.startsWith("0."))

/** Those that stand for this IPv4 address, for a listed IPv6 range. */
function as6(ip: string): string[] {
  const [a, b, c, d] = ip.split(".").map((n) => Number(n).toString(16).padStart(2, "0"))
  return [`::ffff:${a}${b}:${c}${d}`, `::${a}${b}:${c}${d}`, `64:ff9b::${a}${b}:${c}${d}`, `2002:${a}${b}:${c}${d}::`]
}

/**
 * With the dot of 203[.]0[.]113[.]9 as a dot, and an underscore as a dash. Each text is read alone,
 * so that two never become one where a line break counts as not shown.
 */
const plainText = (texts: string[]) => texts.flatMap(readings).join("\n").normalize("NFKC").replace(OTHER_DIGIT, digitOf).replace(/(?<![[({\\])[[({\\]+([.:-])[\])}]*/g, "$1").replace(/_/g, "-")
/** Of a script with digits of its own, such as Arabic. They stand in a row of ten, from 0 on. */
const OTHER_DIGIT = /(?![0-9])\p{Nd}/gu
function digitOf(c: string): string {
  let before = 0
  while (/\p{Nd}/u.test(String.fromCodePoint(c.codePointAt(0)! - before - 1))) before++
  return String(before % 10)
}

function searchAll(texts: string[], min: Min): Found {
  const found = new Found(min)
  const bare = min.ipv4 === 0
  search(plainText(texts), false, bare, found)
  // One that doesn't show can be all that stands between an address and a digit beside it.
  const hidden = texts.filter(hasHidden)
  if (hidden.length) search(plainText(hidden), true, bare, found)
  return found
}

/** Whether there is any address or range in the text. */
export function mentionsAny(text: string): boolean {
  const { named, ranges } = searchAll([text], { ipv4: 0, ipv6: 0 })
  return named.size > 0 || ranges.rules.length > 0
}

/**
 * Tells of an address, in its common spelling, whether one of the texts mentions it or a range that
 * has it. `min`: larger ranges than these don't count, such as the 0.0.0.0/0 in a setting.
 */
export function mentionedIn(texts: string[], min: Min = { ipv4: 0, ipv6: 0 }): (ip: string) => boolean {
  const { named, ranges } = searchAll(texts, min)
  const inside = new Set<string>()
  const meant = new Set<string>()
  for (const ip of named) {
    if (net.isIPv4(ip)) meant.add(ip)
    else {
      const bytes = bytesOf(ip)
      for (const v4 of insideOf(bytes)) inside.add(v4)
      for (const v4 of standsFor(bytes)) meant.add(v4)
    }
  }
  return (ip) => {
    if (named.has(ip) || ranges.check(ip, familyOf(ip))) return true
    if (net.isIPv4(ip)) return inside.has(ip) || as6(ip).some((v6) => ranges.check(v6, "ipv6"))
    return insideOf(bytesOf(ip)).some((v4) => meant.has(v4) || ranges.check(v4, "ipv4"))
  }
}
