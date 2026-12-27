// Finds listed values for ./always-mask whose own letters and digits are encoded: as %31, \x31,
// \u0031 or &#49;, or in base64. This is for masking only: a purge selects nothing by it.
//
// The text is decoded, and searched with the finders for plain text. An attacker chooses the
// text, so all of this takes time in proportion to its length: each part is decoded a fixed
// number of times. Nearly every text has none of it, which is settled first.
import type { AddressSpan } from "@/lib/purge/core"

/** Finds listed values in a text, in order. `ip` of a span is its mask. */
export type Finder = (text: string) => AddressSpan[]

const NONE: AddressSpan[] = []

// ---- Letters and digits one by one ----

const PERCENT = "%(?:25){0,3}"
const BACKSLASH = `(?:\\\\|${PERCENT}5c)`
/** An encoded letter, digit, "-" or "_". What is encoded otherwise, such as %2F, the finders for plain text know. */
const CODED = new RegExp(`${PERCENT}(?:3\\d|[46][1-9a-f]|[57][0-9a]|2d|5f|[c-f][0-9a-f]|23)|(?:\\\\|5c)[xu][0-9a-f]{2}|&(?:amp;)?#`, "i")
/** In this order: UTF-8 bytes above 7F, \x31 or \u0031, &#49; or &#x31;, and %31. */
const TOKEN = new RegExp(
  [
    `((?:${PERCENT}[89a-f][0-9a-f])+)`,
    `${BACKSLASH}{1,4}(?:x([0-9a-f]{2})|u([0-9a-f]{4}))`,
    `(?:&(?:amp;)?|${PERCENT}26)(?:#|${PERCENT}23)(?:0{0,5}([1-9]\\d{1,4})|x0{0,4}([1-9a-f][0-9a-f]{1,3}))(?:;|${PERCENT}3b)`,
    `${PERCENT}([0-7][0-9a-f])`,
  ].join("|"),
  "gi",
)
const BYTE = new RegExp(`${PERCENT}([89a-f][0-9a-f])`, "gi")
/** Encodings within each other that are more than %25 before a percent sign, such as %5C%78%33%31. */
const ROUNDS = 3

const isCoded = (text: string) => (text.includes("%") || text.includes("\\") || text.includes("&")) && CODED.test(text)

/** The decoded text, and where each character of it starts in `raw`. */
function decodeOnce(raw: string): { text: string; from: number[] } {
  const from: number[] = []
  let text = ""
  let done = 0
  const keep = (to: number) => {
    text += raw.slice(done, to)
    for (; done < to; done++) from.push(done)
  }
  for (const m of raw.matchAll(TOKEN)) {
    const [all, bytes, x, u, decimal, hex, percent] = m
    if (bytes) {
      const parts = [...bytes.matchAll(BYTE)]
      const chars = Buffer.from(parts.map((p) => parseInt(p[1], 16))).toString("utf8")
      if (chars.includes("\ufffd")) continue
      keep(m.index)
      let at = 0
      for (const c of chars) {
        for (let i = 0; i < c.length; i++) from.push(m.index + parts[at].index)
        at += Buffer.byteLength(c)
      }
      text += chars
    } else {
      keep(m.index)
      text += String.fromCharCode(decimal ? Number(decimal) : parseInt(x ?? u ?? hex ?? percent, 16))
      from.push(m.index)
    }
    done = m.index + all.length
  }
  keep(raw.length)
  return { text, from }
}

function decode(raw: string): { text: string; at: (i: number) => number } {
  let { text, from } = decodeOnce(raw)
  for (let n = 1; n < ROUNDS && isCoded(text); n++) {
    const next = decodeOnce(text)
    const outer = from
    from = next.from.map((i) => outer[i])
    text = next.text
  }
  return { text, at: (i) => from[i] ?? raw.length }
}

/** Listed values with encoded letters or digits. The first finders go first where two find something. */
export function findCoded(raw: string, finders: Finder[]): AddressSpan[] {
  if (!isCoded(raw)) return NONE
  const { text, at } = decode(raw)
  let out: AddressSpan[] = []
  for (const find of finders) {
    const more = find(text)
    if (!more.length) continue
    // Both are in order.
    const both: AddressSpan[] = []
    let next = 0
    for (const { from, to, ip } of more) {
      while (next < out.length && out[next].to <= at(from)) both.push(out[next++])
      if (next >= out.length || out[next].from >= at(to)) both.push({ from: at(from), to: at(to), ip })
    }
    out = both.concat(out.slice(next))
  }
  return out
}

// ---- Base64 ----

// Both alphabets, and no matter where a run of their characters starts: words before it that
// have no other character between them shift it, so it is decoded from each of its first four.

const MIN_RUN = 6
/** Of a longer run the rest is not looked at. */
const MAX_RUN = 1 << 20
const RUN = /[\w+/-]{6,}/g
/** A run goes on in the next line when lines are as long as programs make them. */
const RUN_LINES =/[\w+/-]{6,}(?:(?<=[\w+/-]{60})\r?\n[\w+/-]+)*/g
const RUN_ESCAPED = /(?:[\w+/-]|%(?:25){0,3}2[bf]){6,}(?:(?<=[\w+/-]{60})\r?\n(?:[\w+/-]|%(?:25){0,3}2[bf])+)*/gi
const ESCAPED_CHAR = /%(?:25){0,3}2([bf])|[\r\n]+/gi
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
/** Characters of a text. NUL, for UTF-16 has it between them. */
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

/** How many bytes the character at `i` has when it is well-formed UTF-8, or 0. */
function sizeAt(bytes: Buffer, i: number): number {
  const b = bytes[i]
  if (b < 0x80) return READABLE[b]
  const size = b >= 0xc2 && b < 0xe0 ? 2 : b >= 0xe0 && b < 0xf0 ? 3 : b >= 0xf0 && b < 0xf5 ? 4 : 0
  for (let k = 1; k < size; k++) if ((bytes[i + k] & 0xc0) !== 0x80) return 0
  return size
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

/** Where the base64 with a listed value is in a run of its characters. */
function inRun(s: string, holds: (text: string) => boolean): [number, number][] {
  const out: [number, number][] = []
  for (let phase = 0; phase < 4; phase++) {
    if (!(phase === 0 && isShort(s) ? groupReadable(s, 0) : looksReadable(s, phase))) continue
    const bytes = Buffer.from(phase ? s.slice(phase) : s, "base64")
    let done = 0
    for (const [a, b] of readableParts(bytes)) {
      if (phase + Math.ceil(b / 3) * 4 <= done) continue
      const text = bytes.toString("utf8", a, b)
      const narrow = text.includes("\0") ? text.replaceAll("\0", "") : ""
      if (!holds(text) && (narrow.length < MIN_CHARS || !holds(narrow))) continue
      // All of the run, but for the words of a path before or after it.
      let from = phase + Math.floor(a / 3) * 4
      let to = Math.min(s.length, phase + Math.ceil(b / 3) * 4)
      while (from > 0 && !isJoint(s[from - 1])) from--
      while (to < s.length && !isJoint(s[to])) to++
      if (from === 0 && to === s.length) return [[from, to]]
      out.push([from, to])
      done = to
    }
  }
  return out
}

/** Base64 that has a listed value in it. `holds` says whether a decoded text has one, in any other form. */
export function findBase64(raw: string, holds: (text: string) => boolean, mask: string, level = 1): AddressSpan[] {
  if (raw.length < MIN_RUN) return NONE
  let out = NONE
  const runs = raw.includes("%") ? RUN_ESCAPED : raw.includes("\n") ? RUN_LINES : RUN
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
    if (s.includes("%") || s.includes("\n")) {
      const from: number[] = []
      let text = ""
      let done = 0
      const keep = (to: number) => {
        text += s.slice(done, to)
        for (; done < to; done++) from.push(index + done)
      }
      for (const m of s.matchAll(ESCAPED_CHAR)) {
        keep(m.index)
        if (m[1]) {
          text += m[1].toLowerCase() === "b" ? "+" : "/"
          from.push(index + m.index)
        }
        done = m.index + m[0].length
      }
      keep(s.length)
      const end = index + s.length
      s = text
      at = (i) => from[i] ?? end
    }
    const head = raw[index - 1] === "%" ? (HEAD.exec(s)?.[0].length ?? 0) : 0
    if (head) s = s.slice(head)
    if (s.length < MIN_RUN) continue
    const inside = (text: string) => holds(text) || (level < LEVELS && findBase64(text, holds, mask, level + 1).length > 0)
    const found = inRun(s, inside).sort((a, b) => a[0] - b[0])
    for (const [a, b] of found) {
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
