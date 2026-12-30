// Finds listed host names and IPv6 addresses in the IDs gideon makes for the canaries it
// derives itself, for ./always-mask. Masking only: a purge selects nothing by them.
//
// Such an ID is "prompt-bait-<service>-<name>-<hash>", or "bait-<function>-<name>-<hash>" for
// a secret in a bait file. The name is the address the service listens on (or a label), in
// lower case, with one dash for each run of other characters, and cut after 24 characters:
//   host.example.com:22        host-example-com-22
//   [2001:db8::10]:22          2001-db8-10-22
//   [2001:db8:1:2:3:4:5:6]:22  2001-db8-1-2-3-4-5-6-22
//   a-long-name.example.com    a-long-name-example-com
//   a-longer-name.example.com  a-longer-name-example-co
// So dots, colons and the place of "::" are lost, and the end can be missing. Only in these
// IDs is a text read that way. IPv4 addresses with dashes are found by ./mask-addresses, and
// are never cut.
import { v6Mask } from "@/lib/mask"
import { normalizeIp, type AddressSpan } from "@/lib/purge/core"
import type { Find } from "@/lib/purge/hidden-chars"

const ID = /((?:prompt-)?bait-[a-z0-9]+-)([a-z0-9]+(?:-[a-z0-9]+)*)/gi
const MAX_NAME = 24
const WITH_HASH = new RegExp(`^([a-z0-9-]{1,${MAX_NAME}})-[0-9a-f]{10}(?![a-z0-9])`)
/** The same with more letters behind it, for where a blank can be between them. */
const HASH_AT_EDGE = new RegExp(WITH_HASH.source.replace("(?![a-z0-9])", ""))
/** Shorter ends of a name are in too many words. */
const MIN_PART = 4
const MAX_KNOWN = 2000

/** gideon's own rule (`slug` in its internal/canary). */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

/** An address or range: the lowest and highest value of each of its 8 groups. */
interface Entry {
  addr: string
  low: number[]
  high: number[]
}
function entryOf(raw: string): Entry | null {
  const [addr, prefix] = raw.split("/")
  const ip = normalizeIp(addr)
  if (ip?.family !== 6) return null
  // The URL parser writes every form in the same way, without dots.
  const [head, rest] = new URL(`http://[${ip.addr}]`).hostname.slice(1, -1).split("::")
  const read = (s = "") => (s ? s.split(":").map((g) => parseInt(g, 16)) : [])
  const [a, b] = [read(head), read(rest)]
  const groups = [...a, ...Array<number>(8 - a.length - b.length).fill(0), ...b]
  const free = groups.map((_, k) => 0xffff >> Math.min(16, Math.max(0, (prefix === undefined ? 128 : Number(prefix)) - 16 * k)))
  return { addr: ip.addr, low: groups.map((g, k) => g & ~free[k]), high: groups.map((g, k) => g | free[k]) }
}

/** The values a group can have that starts with these digits. */
function ranges(digits: string): [number, number][] {
  const v = parseInt(digits, 16)
  return Array.from({ length: 5 - digits.length }, (_, more) => [v * 16 ** more, (v + 1) * 16 ** more - 1])
}

// An attacker chooses the names, and each is compared with the whole list in every way it can
// be read. So the two functions below only compare numbers and create nothing.

/** Whether the `n` groups from `first` on are the address of `e`, with `gap` zero groups in front of the one at `at`. */
function fitsAt(values: number[], first: number, n: number, last: [number, number][] | null, e: Entry, gap: number, at: number): boolean {
  for (let k = 0; k < 8; k++) {
    const i = k < at ? k : k < at + gap ? -1 : k - gap
    if (i >= n) return true
    const low = e.low[k]
    const high = e.high[k]
    if (last && i === n - 1) {
      let can = false
      for (const r of last) if (r[0] <= high && r[1] >= low) can = true
      if (!can) return false
    } else {
      const v = i < 0 ? 0 : values[first + i]
      if (v < low || v > high) return false
    }
  }
  return true
}

/**
 * Whether the `n` groups (two or more) from `first` on can be the address of `e`, with "::"
 * anywhere. `last`: the last one, and what follows it, is not all there; what it can be.
 */
function fits(values: number[], first: number, n: number, last: [number, number][] | null, e: Entry): boolean {
  // Nothing can stand in front of a first group that isn't 0. This settles nearly every case.
  if (e.low[0] && (values[first] < e.low[0] || values[first] > e.high[0])) return false
  const missing = 8 - n
  for (let gap = last ? 0 : missing; gap <= missing; gap++) {
    for (let at = 0; at <= (gap ? n : 0); at++) if (fitsAt(values, first, n, last, e, gap, at)) return true
  }
  return false
}

const isGroup = (word: string) => /^[0-9a-f]{1,4}$/.test(word)

/** A function that finds what is listed in the IDs in a text, in order. `ip` of a span is its mask. */
export function canaryIdFinder(addresses: string[], hostnames: string[]): Find<AddressSpan> {
  const entries = [...new Set(addresses)].map(entryOf).filter((e) => e !== null)
  const hosts = [...new Set(hostnames)]
    .map((h) => ({ slug: slug(h), mask: h.includes(".") ? `****.${h.toLowerCase().split(".").at(-1)}` : "****" }))
    .filter((h) => h.slug)
    .sort((a, b) => b.slug.length - a.slug.length)

  /** `whole`: with its hash, so that nothing but the 24 characters can have cut it. `address`: it is one, not a label. */
  function look(name: string, whole: boolean, address: boolean): AddressSpan | null {
    const words = [...name.matchAll(/[a-z0-9]+/g)].map((m) => ({ text: m[0], from: m.index, to: m.index + m[0].length }))
    // A dash at the end of the 24 characters is dropped.
    const full = name.length >= MAX_NAME - 1
    const cut = full || !whole

    for (const h of hosts) {
      const at = `-${name}-`.indexOf(`-${h.slug}-`)
      // What is in front of it in an address is a name below it.
      if (at >= 0) return { from: address ? 0 : at, to: at + h.slug.length, ip: h.mask }
    }
    if (cut) {
      for (const h of hosts) {
        const part = words.find((w) => name.length - w.from >= MIN_PART && h.slug.startsWith(name.slice(w.from)))
        if (part) return { from: address ? 0 : part.from, to: name.length, ip: h.mask }
      }
    }

    // -1: no group of an address.
    const values = entries.length ? words.map((w) => (isGroup(w.text) ? parseInt(w.text, 16) : -1)) : []
    const last = cut && values.length && values[values.length - 1] >= 0 ? ranges(words[words.length - 1].text) : null
    for (let i = 0; i < values.length; i++) {
      let end = i
      while (end < values.length && end - i < 8 && values[end] >= 0) end++
      for (; end - i >= 2; end--) {
        const n = end - i
        const span = { from: words[i].from, to: words[end - 1].to }
        if (entries.some((e) => fits(values, i, n, null, e))) return { ...span, ip: v6Mask(words.slice(i, end).map((w) => w.text).join(":")) }
        const part = last && end === words.length && (i === 0 || n > 2) ? entries.find((e) => fits(values, i, n, last, e)) : undefined
        if (part) return { ...span, ip: v6Mask(part.addr) }
      }
    }

    // A name so long that the listed part of it can be what is missing.
    const v6 = words.length >= 4 && words.slice(0, 4).every((w) => isGroup(w.text))
    return address && whole && full && hosts.length && !v6 ? { from: 0, to: name.length, ip: "****" } : null
  }

  const known = new Map<string, AddressSpan | null>()
  return (text, edge) => {
    const out: AddressSpan[] = []
    if (!entries.length && !hosts.length) return out
    for (const m of text.matchAll(ID)) {
      const [, head, rest] = m
      const lower = rest.toLowerCase()
      let hashed = WITH_HASH.exec(lower)?.[1]
      if (hashed === undefined && edge) {
        const open = HASH_AT_EDGE.exec(lower)
        if (open && edge(m.index + head.length + open[0].length, "end")) hashed = open[1]
      }
      const prompt = /^prompt-/i.test(head)
      // Without "prompt-" and the hash it is any text about bait.
      if (!hashed && !prompt) continue
      const name = hashed ?? lower.slice(0, MAX_NAME).replace(/-$/, "")
      const address = prompt && !/^prompt-bait-bait-$/i.test(head)
      const key = `${hashed !== undefined}${address}${name}`
      let span = known.get(key)
      if (span === undefined) {
        span = look(name, hashed !== undefined, address)
        if (known.size >= MAX_KNOWN) known.clear()
        known.set(key, span)
      }
      const start = m.index + head.length
      if (span) out.push({ from: start + span.from, to: start + span.to, ip: span.ip })
    }
    return out
  }
}
