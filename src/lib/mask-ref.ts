// Shared by server and browser: masks that can stand in a link or a filter.
//
// The server replaces some values everywhere, in all it sends (src/lib/server/always-mask.ts).
// What takes their place is the plain mask, such as "***.***.***.42", with a reference to
// the value in characters that no browser draws. So a view shows it like any other text
// and needs no code for it, two values with the same mask stay two values, and what is sent
// back can be resolved, by the server only. In a URL the reference is written "m:<id>".

/** Before the mask. The reference follows it, one character per half byte. */
const START = "\u{e0110}"
const FIRST = 0xe0100
const REF = /\u{e0110}([^\u{e0110}]*?)([\u{e0100}-\u{e010f}]+)/gu
/** ";" ends an ID when what follows could be taken for a part of it. */
const LINK = /m:([A-Za-z0-9_-]{19,});?/g

/** Whether a text can hold a reference (all of these characters start with this unit). */
export const hasRef = (text: string): boolean => text.includes("\udb40") && text.search(REF) !== -1

export function withRef(mask: string, id: Uint8Array): string {
  let out = START + mask
  for (const byte of id) out += String.fromCodePoint(FIRST + (byte >> 4), FIRST + (byte & 15))
  return out
}

function bytesOf(run: string): Uint8Array {
  const half = [...run].map((c) => c.codePointAt(0)! - FIRST)
  return Uint8Array.from({ length: half.length >> 1 }, (_, i) => (half[2 * i] << 4) | half[2 * i + 1])
}

/** The text for a URL: each mask as "m:<id>". */
export function linkForm(text: string): string {
  if (!hasRef(text)) return text
  return text.replace(REF, (all: string, _mask: string, run: string, at: number) => {
    const id = btoa(String.fromCharCode(...bytesOf(run))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    return `m:${id}${/^[\w;-]/.test(text.slice(at + all.length)) ? ";" : ""}`
  })
}

/** Whether a text from a URL has a reference, so that it is not what a person should read. */
export const isLinkForm = (text: string): boolean => text.search(LINK) !== -1

/** The text without the references: for files and messages that leave the dashboard. */
export const plainMasks = (text: string): string => (hasRef(text) ? text.replace(REF, "$1") : text)

/** The text with `find` in place of the masks it knows, in both forms. The others stay. */
export function replaceRefs(text: string, find: (id: Uint8Array) => string | null): string {
  let out = hasRef(text) ? text.replace(REF, (all: string, _mask: string, run: string) => find(bytesOf(run)) ?? all) : text
  if (out.includes("m:")) {
    out = out.replace(LINK, (all: string, id: string) => {
      const bin = id.length % 4 === 1 ? "" : atob(id.replace(/-/g, "+").replace(/_/g, "/"))
      return find(Uint8Array.from(bin, (c) => c.charCodeAt(0))) ?? all
    })
  }
  return out
}

/** The text in parts: the masks, each with its reference, and what is around them. */
export function refParts(text: string): { text: string; id?: Uint8Array }[] {
  if (!hasRef(text)) return [{ text }]
  const out: { text: string; id?: Uint8Array }[] = []
  let done = 0
  for (const m of text.matchAll(REF)) {
    out.push({ text: text.slice(done, m.index) }, { text: m[0], id: bytesOf(m[2]) })
    done = m.index + m[0].length
  }
  return [...out, { text: text.slice(done) }]
}

/** Applies `fn` to the text around the masks. */
export const aroundRefs = (text: string, fn: (part: string) => string): string =>
  hasRef(text) ? refParts(text).map((p) => (p.id ? p.text : fn(p.text))).join("") : fn(text)

/** At most `max` characters; "" when it isn't text. A mask counts as one, so its reference is never cut in two. */
export function clipText(v: unknown, max: number): string {
  if (typeof v !== "string") return ""
  let out = ""
  let room = max
  for (const part of refParts(v)) {
    if (room <= 0) break
    const chars = [...part.text.slice(0, 2 * max)]
    out += part.id ? part.text : chars.slice(0, room).join("")
    room -= part.id ? 1 : chars.length
  }
  return out
}

/** What a text that is one mask and nothing else stands for, by the look of the mask. */
export function refShape(text: string): "ip" | "host" | "text" | null {
  if (!hasRef(text)) return null
  const [m, ...more] = text.matchAll(REF)
  if (more.length || m[0] !== text) return null
  if (/^(?:\*{3}\.\*{3}\.\*{3}\.\d{1,3}|\*{4}:…:\w{1,4})$/.test(m[1])) return "ip"
  return m[1].startsWith("****") ? "host" : "text"
}

/** Applies `fn` to every string in a JSON value, keys included. */
export function mapStrings<T>(value: T, fn: (text: string) => string): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return fn(v)
    if (Array.isArray(v)) return v.map(walk)
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [fn(k), walk(x)])) : v
  }
  return walk(value) as T
}

/** A URL with the references in its query written as "m:<id>". */
export function linkUrl(url: string): string {
  const cut = url.indexOf("?")
  // The UTF-8 bytes that all of these characters start with.
  if (cut < 0 || !/%F3%A0%84|\udb40/i.test(url)) return url
  const sp = new URLSearchParams(url.slice(cut + 1))
  return `${url.slice(0, cut)}?${new URLSearchParams([...sp].map(([k, v]) => [k, linkForm(v)]))}`
}
