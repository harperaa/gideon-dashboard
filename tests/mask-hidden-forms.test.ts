import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"
import { CHARS, HOST, LISTS, PLACES, USER, V4, VALUES } from "./hidden-values"

// More ways in which a listed value can have something in it that doesn't show: see mask-hidden.

let own: Own
let lib: typeof import("@/lib/server/always-mask")
const list = (lists: object) => fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(lists))
beforeEach(async () => {
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  list(LISTS)
  lib = await import("@/lib/server/always-mask")
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
/** The text as it is seen. What it stands for is still the same. */
function seen(text: string): string {
  const out = lib.maskOut(text)
  expect(lib.resolveText(out)).toBe(text)
  return plainMasks(out)
}
const b64 = (s: string | Buffer) => Buffer.from(s as string).toString("base64")
/** The names of the texts that have no mask. */
const unmasked = (texts: Record<string, string>) => Object.entries(texts).flatMap(([name, text]) => (/\*{3}|…/.test(seen(text)) ? [] : [name]))
const { inside } = PLACES
const same = (text: string) => expect(lib.maskOut(text), JSON.stringify(text)).toBe(text)

describe("in base64", () => {
  const raw = (...parts: (string | number)[]) => Buffer.concat(parts.map((p) => (typeof p === "number" ? Buffer.from([p]) : Buffer.from(p))))

  it("a value directly after a byte that starts another character", () => {
    const texts: Record<string, string> = {}
    for (const [kind, v] of Object.entries(VALUES)) for (const lead of [0xc3, 0xe2, 0xf0]) for (const c of ["\x01", "\x1b", "\x7f"]) for (const before of ["", "ab", "some text "]) {
      texts[`${kind} ${lead} ${JSON.stringify(c)} ${before}`] = `x=${b64(raw(before, lead, inside(v, c), " and more"))}`
      // C3 82 is a letter, which makes it another name.
      if (lead !== 0xc3) texts[`${kind} ${lead} 0x82 ${JSON.stringify(c)} ${before}`] = `x=${b64(raw(before, lead, 0x82, inside(v, c), " and more"))}`
    }
    expect(unmasked(texts)).toEqual([])
  })
  it("a name directly after a colour", () => {
    const texts: Record<string, string> = {}
    for (const v of [HOST, USER, "caseyops"]) for (const c of Object.values(CHARS)) texts[`${v} ${JSON.stringify(c)}`] = `x=${b64(`user \x1b[1;31m${inside(v, c)}\x1b[0m logged in`)}`
    expect(unmasked(texts)).toEqual([])
  })
  it("a short text with something after every letter", () => {
    list({ ips: ["10.0.0.7"], usernames: ["bob", "casey", USER] })
    const texts: Record<string, string> = {}
    for (const v of ["bob", "casey", USER, "10.0.0.7"]) for (const c of ["\u200b", "\u00ad", "\u{e0101}", "\u3164"]) {
      texts[`${v} ${escape(c)}`] = `x=${b64([...v].join(c))}`
      texts[`${v} ${escape(c)} once`] = `x=${b64(inside(v, c))}`
      texts[`${v} ${escape(c)} between words`] = `x=${b64(`${c}${[...v].join(c)}${c}`)}`
    }
    expect(unmasked(texts)).toEqual([])
  })
  it("of two lines", () => {
    const text = b64([..."caseyops"].join("\u200b"))
    expect(unmasked({ lines: `${text.slice(0, 16)}\n${text.slice(16)}` })).toEqual([])
  })
  it("a value with a control character in it, behind another one", () => {
    expect(unmasked({ v4: `x=${b64(`5\x01${inside(V4, "\x02")}\x015 and`)}`, user: `x=${b64(`x\x01${inside(USER, "\x02")}\x01x and`)}` })).toEqual([])
  })
  it("another value stays", () => {
    for (const v of ["192.0.2.100", "caseyopsy", "host.example.org"]) for (const c of ["\x01", "\x1b", "\x1b[31m", "\u200b"]) same(`x=${b64(raw(0xc3, inside(v, c), " and more"))}`)
  })
})

describe("other ways to write a character that shows as nothing", () => {
  const utf8 = (c: string, write: (n: number) => string) => [...Buffer.from(c)].map(write).join("")
  const octal = (n: number) => n.toString(8).padStart(3, "0")
  const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, "0")
  const FORMS: Record<string, string[]> = {
    "a name in HTML": ["&shy;", "&shy", "&zwj;", "&zwnj;", "&lrm;", "&rlm;", "&ZeroWidthSpace;", "&NoBreak;", "&NegativeThinSpace;", "&InvisibleTimes;", "&ic;", "&amp;zwj;", "%26zwj%3B", "%26shy;"],
    "a number in HTML without its end": ["&#8203", "&#x200b", "&#X200B", "&#173", "&amp;#8203", "%26%238203", "&#1"],
    "%u": ["%u200B", "%u00ad", "%25u200b", "%u001b"],
    octal: ["\\342\\200\\213", "\\0342\\0200\\0213", "\\\\342\\\\200\\\\213", "\\302\\255", "\\001", "\\033", "\\033[31m", "\\0", "\\000", "\\200", "%5C342%5C200%5C213"],
    "\\x{}": ["\\x{200b}", "\\x{AD}", "\\x{0000200b}", "\\\\x{200b}", "\\x{1b}[0m"],
    "a byte that is no text": ["%AD", "%80", "%FF", "%25AD", "%AD%AD", "%E2%80"],
    "quoted-printable": [utf8("\u200b", (n) => `=${hex(n)}`), utf8("\u00ad", (n) => `=${hex(n)}`), utf8("\u200b", (n) => `=${hex(n).toLowerCase()}`), "=AD", "=01", "=1B", "=1B[31m", "=\n", "=\r\n", "=\\r\\n"],
    colours: ["\\x1b[31m", "\\u001b[0m", "\\e[1;31m", "%1B%5B31m", "%1B[0m", "&#27;[31m"],
  }
  it.each(Object.entries(FORMS))("%s", (_, forms) => {
    const texts: Record<string, string> = {}
    // Not in front of a digit, which would belong to the number of a character that has no end.
    const inside = (v: string, c: string) => (v === VALUES.IPv6 ? `${v.slice(0, 4)}${c}${v.slice(4)}` : PLACES.inside(v, c))
    for (const c of forms) for (const [kind, v] of Object.entries(VALUES)) for (const [before, after] of [["", ""], ["see ", " there"], ["a=", "&b=1"], ["x%3D", "%26"]]) texts[`${JSON.stringify(before + c)} ${kind}`] = `${before}${inside(v, c)}${after}`
    expect(unmasked(texts)).toEqual([])
  })
  it("octal that was written byte by byte", () => {
    for (const c of ["\u200b", "\u00ad", "\u{e0101}", "\u3164", "\u2028", "\x02", "\x7f"]) for (const v of Object.values(VALUES)) expect(unmasked({ [`${c} ${v}`]: `x ${inside(v, utf8(c, (n) => `\\${octal(n)}`))} y` })).toEqual([])
  })
  it("only the value is in the mask", () => {
    expect(seen(`a=${inside(V4, "&shy;")}&b=${inside(USER, "%u200B")};c`)).toBe("a=***.***.***.10&b=…yops;c")
    // With one behind it that has no width.
    expect(seen(`a ${inside(V4, "\\342\\200\\213")}\\342\\200\\213 b=${inside(HOST, "=E2=80=8B")}=E2=80=8B;c`)).toBe("a ***.***.***.10 b=****.com;c")
  })
  it("never hides less than before", () => {
    for (const [text, out] of [
      ["\\\\192.0.2.10\\a&shy;b", "\\\\***.***.***.10\\a&shy;b"], ["ip=192.0.2.10&x=\\001", "ip=***.***.***.10&x=\\001"], ["ip=%3192.0.2.10&y=%AD", "ip=***.***.***.10&y=%AD"], ["u=%63aseyops\\0", "u=…yops\\0"], ["&#192.0.2.10 &#8203", "&#***.***.***.10 &#8203"],
    ]) expect(seen(text), text).toBe(out)
  })
  it("other text stays", () => {
    for (const text of [
      "a=1&b=2&it=3&ic=4", "month=01&page=12&id=1A", "C:\\100\\200\\file.txt", "x=ADDED", "192.0.2.&shy;100", "casey&#8203opsy", "host=\\342\\200\\213example.org", "YWJjZGVm==\nabc", "caf%E9", "%FF%FE%31", "\\1 \\2 $1", "=E2=80=8B", "&shyness; &itself; &shy", "%u4f60%u597d",
    ]) same(text)
  })
})

describe("in what a terminal shows", () => {
  const COLOURS = ["\x1b[31m", "\x1b[0m", "\x1b[m", "\x1b[1;4;38;5;120m", "\x1b[K", "\x1b(B\x1b[m"]

  it("a value with colours in it", () => {
    const texts: Record<string, string> = {}
    for (const [kind, v] of Object.entries(VALUES)) for (const c of [...COLOURS, "\x1b"]) for (const [where, put] of Object.entries(PLACES)) texts[`${kind} ${where} ${JSON.stringify(c)}`] = `see ${put(v, c)} there`
    expect(unmasked(texts)).toEqual([])
  })
  it("only the value is in the mask, and the colours around it stay", () => {
    for (const c of COLOURS) {
      expect(seen(`${c}${V4}${c} x${c}${USER}${c}x ${c}${HOST}${c}`)).toBe(`${c}***.***.***.10${c} x${c}…yops${c}x ${c}****.com${c}`)
      expect(seen(`${c}${inside(V4, "\x1b[1m")}${c} x${c}${inside(USER, "\u200b")}${c}x`)).toBe(`${c}***.***.***.10${c} x${c}…yops${c}x`)
    }
  })
  it("an escape character before a bracket that is no colour", () => {
    expect(seen(`\x1b[${inside(USER, "\u200b")}] (\x1b${USER})`)).toBe("\x1b[…yops] (\x1b…yops)")
  })
  it("other text stays", () => {
    for (const text of ["\x1b[31mred\x1b[0m", "\x1b[1m192.0.2.\x1b[0m100", "\x1b[32mcasey\x1b[0mopsy", "\x1b]0;title\x07$ ls \x1b[01;34mbin\x1b[0m"]) same(text)
  })
})
