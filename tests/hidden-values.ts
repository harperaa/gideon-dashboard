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

const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{M}\ufff9-\ufffb]|\\+u\\*\{?[0-9a-f]{4,5}\\*\}?|\\+xad/gu
/** The text without them, also where a page, JSON or Markdown writes them as escapes. */
export const visible = (text: string) => text.replace(HIDDEN, "").replace(/\\+([.:-])/g, "$1")
/** The listed values that can be read in a text. */
export const readable = (text: string) => Object.values(VALUES).filter((v) => visible(text).toLowerCase().includes(v))
