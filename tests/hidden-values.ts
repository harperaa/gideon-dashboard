// Characters that show as nothing, or only on the character before them, and what a reader
// still sees of a listed value when they are in it. All values are made up.

export const V4 = "192.0.2.10"
export const V6 = "2001:db8:1234:5678::10"
export const HOST = "host.example.com"
export const USER = "caseyops"
export const VALUES: Record<string, string> = { IPv4: V4, IPv6: V6, host: HOST, username: USER }
export const LISTS = { version: 1, ips: [V4, V6], hostnames: [HOST], usernames: [USER] }

/** One or more of each kind. */
export const CHARS: Record<string, string> = {
  "zero-width space": "\u200b", "zero-width non-joiner": "\u200c", "zero-width joiner": "\u200d", "word joiner": "\u2060", BOM: "\ufeff", "soft hyphen": "\u00ad",
  "left-to-right mark": "\u200e", "right-to-left mark": "\u200f", "Arabic letter mark": "\u061c", embedding: "\u202a", override: "\u202d", "end of embedding": "\u202c", isolate: "\u2066", "end of isolate": "\u2069",
  "invisible times": "\u2062", "invisible plus": "\u2064", "variation selector 1": "\ufe00", "variation selector 16": "\ufe0f", "variation selector 17": "\u{e0100}", "variation selector 18": "\u{e0101}",
  "variation selector 33": "\u{e0110}", "variation selector 256": "\u{e01ef}", "language tag": "\u{e0001}", "tag letter": "\u{e0041}", "grapheme joiner": "\u034f", "acute accent": "\u0301", overlay: "\u0335",
  keycap: "\u20e3", "Hangul fillers": "\u115f\u1160", "Hangul filler": "\u3164", "halfwidth Hangul filler": "\uffa0", "Mongolian separator": "\u180e", "Mongolian selector": "\u180b", "Khmer vowel": "\u17b4",
  "shorthand control": "\u{1bca0}", "musical control": "\u{1d173}", annotation: "\ufff9",
  NUL: "\0", "start of heading": "\x01", "vertical tab": "\x0b", "unit separator": "\x1f", escape: "\x1b", colour: "\x1b[31m", "end of a colour": "\x1b[0m", "colour of 24 bits": "\x1b[38;2;10;20;30m", "character set": "\x1b(B", delete: "\x7f", "next line": "\x85", "last control": "\x9f",
  "line separator": "\u2028", "paragraph separator": "\u2029", "replacement character": "\ufffd", "hieroglyph control": "\u{13430}",
}
export const FILLERS = ["\u3164", "\uffa0"]

/** Every character that can show as nothing, or only on the one before it. */
const WIDE = /[\p{Default_Ignorable_Code_Point}\p{M}\p{Cc}\ufff9-\ufffb\u2028\u2029\ufffd\u{13430}-\u{1343f}]/u
export const ALL_CHARS = Array.from({ length: 0x110000 }, (_, n) => String.fromCodePoint(n)).filter((c) => WIDE.test(c) && !"\t\n\r".includes(c))
/** Of those, the ones that take up no width in any program and leave everything else as it is. */
const ZERO_WIDTH = /[\u034f\u061c\u180b-\u180d\u180f\u200b-\u200f\u202a-\u202d\u2060-\u2064\u2066-\u206f\ufe00-\ufe0f\ufeff\u{e0001}\u{e0020}-\u{e007f}\u{e0100}-\u{e01ef}]/u
const ACCENT = /^(?!\p{Default_Ignorable_Code_Point})\p{M}$/u
/** What a person reads there, in plain characters: nothing, a letter with something on it, or a blank. */
export const readAs = (c: string) => (ZERO_WIDTH.test(c) ? "" : ACCENT.test(c) ? "\u0436" : " ")

/** A text with each of its letters and digits from another row of characters, where the row has it. */
const fromRow = (upper: number, lower: number, digit: number) => (v: string) =>
  [...v].map((c) => {
    const [row, first] = /[A-Z]/.test(c) ? [upper, "A"] : /[a-z]/.test(c) ? [lower, "a"] : /\d/.test(c) ? [digit, "0"] : [0, ""]
    return row ? String.fromCodePoint(row + c.charCodeAt(0) - first.charCodeAt(0)) : c
  }).join("")
const withSeparators = (dot: string, colon: string, dash = "-") => (v: string) => v.replaceAll(".", dot).replaceAll(":", colon).replaceAll("-", dash)
/** Ways to write a value with characters that look like those of ASCII. */
export const ALIKE: Record<string, (v: string) => string> = {
  "full-width": (v) => [...v].map((c) => String.fromCodePoint(c.charCodeAt(0) + 0xfee0)).join(""),
  "full-width letters and digits": fromRow(0xff21, 0xff41, 0xff10),
  "mathematical, bold": fromRow(0x1d400, 0x1d41a, 0x1d7ce),
  "mathematical, monospace": fromRow(0x1d670, 0x1d68a, 0x1d7f6),
  "mathematical, sans-serif": fromRow(0x1d5a0, 0x1d5ba, 0x1d7e2),
  "in circles": (v) => v.replace(/[a-z]/g, (c) => String.fromCodePoint(0x24d0 + c.charCodeAt(0) - 97)).replace(/[1-9]/g, (c) => String.fromCodePoint(0x245f + Number(c))).replaceAll("0", "\u24ea"),
  "raised digits": (v) => v.replace(/\d/g, (c) => "\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079"[Number(c)]),
  "ideographic full stop": withSeparators("\u3002", "\uff1a"),
  "half-width full stop": withSeparators("\uff61", "\ufe55"),
  "middle dot and ratio": withSeparators("\u00b7", "\u2236", "\u2011"),
  "one dot leader": withSeparators("\u2024", "\ufe13", "\u2013"),
}

const cut = (v: string) => Math.floor(v.length / 2)
/** Where the characters are. */
export const PLACES: Record<string, (v: string, c: string) => string> = {
  inside: (v, c) => v.slice(0, cut(v)) + c + v.slice(cut(v)),
  "after the first and before the last": (v, c) => v[0] + c + v.slice(1, -1) + c + v.at(-1),
  "beside a separator": (v, c) => (/[.:]/.test(v) ? v.replace(/[.:]/g, (s) => c + s + c) : v.slice(0, 5) + c + v.slice(5)),
  "in every gap": (v, c) => [...v].join(c),
  "many in one gap": (v, c) => v.slice(0, 3) + c.repeat(40) + v.slice(3),
  around: (v, c) => c + v + c,
}

const HIDDEN = /(?:\x1b|\\+x1b|\\+u001b)(?:\[[\d;]*[a-z]|\(B)|[\p{Default_Ignorable_Code_Point}\p{M}\ufff9-\ufffb\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\ufffd\u{13430}-\u{1343f}·]|\\+u\\*\{?[0-9a-f]{4,5}\\*\}?|\\+x[0-9a-f]{2}|\\+0/gu
/** The text without them, also where a page, JSON or Markdown writes them as escapes. */
export const visible = (text: string) => text.replace(HIDDEN, "").replace(/\\+([.:-])/g, "$1")
/** The listed values that can be read in a text. */
export const readable = (text: string) => Object.values(VALUES).filter((v) => visible(text).toLowerCase().includes(v))
