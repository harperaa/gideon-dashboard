// Whether a text has anything to do with an address, however it is written there: a listed name
// can hold one as 203-0-113-9 or backwards, and an IPv6 address can have an IPv4 one inside. This
// only decides that something is NOT sent, so what might be a mention is one. What is masked is
// decided in ../always-mask, and what is purged in lib/purge/core; both know fewer forms.
import net from "node:net"
import { formsForMasking, hasHidden } from "@/lib/purge/hidden-chars"
import { findMaskedV4, findMaskedV6 } from "../mask-addresses"
import { bytesOf } from "./public-ip"

/** The text, and all that it can be read as without the characters in it that don't show. */
export const readings = (text: string): string[] => [text, ...formsForMasking(text).map((f) => f.text)]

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
const HEX = "(?<![0-9a-f])"
const NO_HEX = "(?![0-9a-f])"
const grouped = (hex: string) => hex.match(/.{4}/g)!.join(":")

/** Every reading of the text as an address, forwards and backwards. */
function addressesIn(text: string): Set<string> {
  const out = new Set<string>()
  const add = (ip: string) => {
    if (net.isIP(ip)) out.add(canonical(ip))
    return false // so that the search goes on with the next reading
  }
  const both = (octets: (string | number)[]) => {
    const numbers = octets.map(Number)
    add(numbers.join("."))
    add(numbers.reverse().join("."))
  }
  const every = { has: add, hasExact: add }
  findMaskedV4(text, every)
  findMaskedV6(text, every)
  // An IPv6 address in a host name: 2001-db8-0-0-0-0-0-1, 2001-db8--1.
  for (const [run] of text.matchAll(/[0-9a-f]{1,4}(?:[-.:]{1,2}[0-9a-f]{0,4}){2,}/gi)) {
    const parts = run.split(/[-.:]/)
    for (let from = 0; from < parts.length; from++) {
      for (let to = from + 3; to <= Math.min(parts.length, from + 9); to++) add(parts.slice(from, to).join(":"))
    }
  }
  // As one number, with and without separators in it.
  for (const [hex] of text.matchAll(new RegExp(`${HEX}[0-9a-f]{32}${NO_HEX}`, "gi"))) add(grouped(hex))
  for (const [hex] of text.matchAll(new RegExp(`(?<![1-9a-f])[0-9a-f]{8}${NO_HEX}`, "gi"))) both(hex.match(/../g)!.map((h) => parseInt(h, 16)))
  for (const [digits] of text.matchAll(/(?<!\d)\d{12}(?!\d)/g)) both(digits.match(/.{3}/g)!)
  for (const [digits] of text.matchAll(/(?<!\d)\d{8,10}(?!\d)/g)) {
    const n = Number(digits)
    if (n < 2 ** 32) both([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
  }
  return out
}

/** Every range in the text: with a prefix, from one address to another, with a star, or as a zone of reverse DNS. */
function rangesIn(text: string, min: { ipv4: number; ipv6: number }): net.BlockList {
  const out = new net.BlockList()
  const add = (ip: string, prefix: number) => {
    if (!net.isIP(ip)) return
    const family = familyOf(ip)
    if (prefix >= min[family] && prefix <= (family === "ipv4" ? 32 : 128)) out.addSubnet(ip, prefix, family)
  }
  const plain = (v4: string) => v4.split(/[.-]/).map(Number).join(".")
  const V4 = "\\d{1,3}(?:[.-]\\d{1,3}){3}"
  // Not the version in "agent-192-0-2-1/1.0".
  for (const [, ip, prefix] of text.matchAll(new RegExp(`(${V4})/(\\d{1,2})(?!\\d|\\.\\d)`, "g"))) add(plain(ip), Number(prefix))
  for (const [, ip, prefix] of text.matchAll(/(?<![0-9a-f:.])([0-9a-f:]{0,45}:[0-9a-f:.]{0,45})\/(\d{1,3})(?!\d)/gi)) add(ip, Number(prefix))
  for (const [, from, to] of text.matchAll(new RegExp(`(${V4}) ?(?:-|–|\\.\\.|to) ?(${V4})`, "gi"))) {
    if (!net.isIPv4(plain(from)) || !net.isIPv4(plain(to)) || (min.ipv4 && plain(from).split(".", 2).join() !== plain(to).split(".", 2).join())) continue
    try {
      out.addRange(plain(from), plain(to), "ipv4")
    } catch {
      // the other way round
    }
  }
  for (const [, start] of text.matchAll(/(?<![\d.-])((?:\d{1,3}[.-]){1,3})[*x](?![a-z\d])/gi)) {
    const octets = start.split(/[.-]/).filter(Boolean)
    add([...octets.map(Number), 0, 0, 0].slice(0, 4).join("."), 8 * octets.length)
  }
  for (const [, zone] of text.matchAll(/(?<![\d.])((?:\d{1,3}\.){1,3})in-addr\.arpa/gi)) {
    const octets = zone.split(".").filter(Boolean).map(Number).reverse()
    add([...octets, 0, 0, 0].slice(0, 4).join("."), 8 * octets.length)
  }
  for (const [, zone] of text.matchAll(/((?:[0-9a-f]\.){1,32})ip6\.arpa/gi)) {
    const digits = zone.split(".").filter(Boolean).reverse().join("")
    add(grouped(digits.padEnd(32, "0")), 4 * digits.length)
  }
  return out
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
const plainText = (texts: string[]) => texts.flatMap(readings).join("\n").normalize("NFKC").replace(/[[({\\]+([.:-])[\])}]*/g, "$1").replace(/_/g, "-")

/** Whether there is any address or range in the text. */
export function mentionsAny(text: string): boolean {
  const plain = plainText([text])
  return addressesIn(plain).size > 0 || rangesIn(plain, { ipv4: 0, ipv6: 0 }).rules.length > 0
}

/**
 * Tells of an address, in its common spelling, whether one of the texts mentions it or a range that
 * has it. `min`: larger ranges than these don't count, such as the 0.0.0.0/0 in a setting.
 */
export function mentionedIn(texts: string[], min = { ipv4: 0, ipv6: 0 }): (ip: string) => boolean {
  const text = plainText(texts)
  const named = addressesIn(text)
  const ranges = rangesIn(text, min)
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
