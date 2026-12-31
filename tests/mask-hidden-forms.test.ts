import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm, plainMasks } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"
import { ALIKE, CHARS, HOST, LISTS, PLACES, USER, V4, VALUES } from "./hidden-values"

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
  it("a name that is not in ASCII, or only in part", () => {
    for (const v of ["例子用户", "žofie", "éß字", "a例b"]) {
      list({ usernames: [v] })
      expect(unmasked({ alone: `x=${b64(v)}`, beside: `x=${b64(`例 ${v} 例`)}`, between: `x=${b64(`${v}\u200b`)}` }), v).toEqual([])
    }
  })
  it("of two lines", () => {
    const text = b64([..."caseyops"].join("\u200b"))
    expect(unmasked({ lines: `${text.slice(0, 16)}\n${text.slice(16)}` })).toEqual([])
  })
  it("of two lines, wherever the first one ends", () => {
    const texts: Record<string, string> = {}
    for (const v of [V4, "caseyops"]) for (const c of ["\u{e0101}", "\x01"]) for (let n = 0; n < 6; n++) {
      const text = b64(raw(...Array<number>(n).fill(0xff), [...v].join(c), 0xff, 0xff))
      for (let end = 1; end < text.length; end++) texts[`${v} ${escape(c)} ${n} ${end}`] = `${text.slice(0, end)}\n${text.slice(end)}`
    }
    expect(unmasked(texts)).toEqual([])
  })
  it("the letter of an escaped line break stays", () => {
    expect(seen(`x=cZ\\n${b64([..."caseyops"].join("\u200b"))}`)).toBe("x=cZ\\n***")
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
  it("in a Chinese text", () => {
    const texts: Record<string, string> = {}
    for (const v of [...Object.values(VALUES), "::1"]) {
      // Directly beside a letter, a name is another one.
      const isName = v === HOST || v === USER
      const forms = [v, `${v[0]}\u200b${v.slice(1)}`, `${v}\u3164`, ALIKE["full-width"](v), ALIKE["middle dot and ratio"](v), `x=${b64(`录：${v}`)}`, `x=${b64(inside(v, "\u200b"))}`]
      for (const [i, form] of forms.entries()) for (const before of ["录：", "か：", "录 ", "录\u200b：", ...(isName ? [] : ["录"])]) for (const after of ["：80", "。か", "，", ...(isName ? [] : ["录"])]) texts[`${v} ${i} ${before} ${after}`] = `系统${before}${form}${after}登录 12`
    }
    list({ ...LISTS, ips: [...LISTS.ips, "::1"] })
    expect(unmasked(texts)).toEqual([])
    for (const text of ["系统：12 登录：80。", "用户：root 来自：198.51.100.7：22", "密码１２３，时间：１２：３０"]) same(text)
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

describe("names with accents", () => {
  const NAMES = ["josé.müller", "김철수", "राजेश", "nguyễn", "caseyops"]
  const HOSTS = ["büro.example.com", "host.example.com"]
  const NOISE = ["\u0316", "\u0335", "\u0302", "\u20e3"]
  beforeEach(() => list({ usernames: NAMES, hostnames: HOSTS }))
  const all = [...NAMES, ...HOSTS].flatMap((n) => [n.normalize("NFC"), n.normalize("NFD")])
  /** With `marks` behind the character at `i`, or behind the marks that it has. */
  const put = (name: string, i: number, marks: string) => [...name].map((c, n) => (n === i ? c + marks : c)).join("")

  it("with any number of others on one letter", () => {
    const texts: Record<string, string> = {}
    for (const n of all) for (const count of [1, 31, 500]) for (const mark of [...NOISE, NOISE.join("")]) for (let i = 0; i < [...n].length; i++) {
      // Between the letters of a Korean syllable there is no place for one.
      if (/[\u1100-\u11ff]/.test(n)) continue
      texts[`${n} ${count} ${escape(mark)} ${i}`] = `a ${put(n, i, mark.repeat(count))} b`
    }
    expect(unmasked(texts)).toEqual([])
  })
  it("with some on every letter, and something else that is hidden", () => {
    const texts: Record<string, string> = {}
    for (const n of all.filter((n) => !/[\u1100-\u11ff]/.test(n))) for (const mark of NOISE) for (const c of ["", "\u200b", "\u3164", "\x1b[1m"]) texts[`${n} ${escape(mark + c)}`] = `a ${[...n].map((l) => l + mark).join("")} ${inside(n, c + mark)} b`
    expect(unmasked(texts)).toEqual([])
  })
  it("with its marks in another order, or some of them in the letter", () => {
    for (const e of ["\u1ec5", "e\u0302\u0303", "\u00ea\u0303", "\u1ebd\u0302", "e\u0303\u0302", `e${"\u0335".repeat(40)}\u0303\u0302`]) expect(seen(`a nguy${e}n b`), escape(e)).toMatch(/^a …\S+ b$/)
    for (const s of ["\uae40", "\uae30\u11b7", "\u1100\u1175\u11b7"]) expect(seen(`a ${s}\u0301철수 b`), escape(s)).toMatch(/^a …\S+ b$/)
  })
  it("the mask itself has none of them, and links with it work", () => {
    for (const n of all) for (const mark of [...NOISE, "\u{e0105}", "\ufe0f"]) {
      const text = `${n}${mark} x`
      const out = lib.maskOut(text)
      expect(plainMasks(out), JSON.stringify(text)).toMatch(/^(?:…|\*{4}\.com)[^\u0300-\u036f\u{e0100}-\u{e01ef}\ufe0f]* x$/u)
      expect(lib.resolveText(linkForm(out))).toBe(text)
    }
  })
  it("with a letter behind the marks at its end, as before", () => {
    for (const n of ["josé.müller", "caseyops", ...HOSTS]) for (const mark of [...NOISE, "\u{e0110}", "\u{e0105}\u0301"]) expect(seen(`a ${n}${mark}x b`), escape(n + mark)).toMatch(/^a (?:…|\*{4}\.com)/)
  })
  it("other names stay", () => {
    for (const n of ["jose.muller", "josè.müller", "jose\u0300.müller", "josé.muller\u0301", "राजश", "राजि\u0301श", "nguyen", "nguye\u0302n", "기철수", "buro.example.com", "caseyópsy", "caseyo\u0301psy"]) same(`a ${n} b`)
  })
  it("long runs of marks take time in proportion", () => {
    const ms = (text: string) => {
      const started = performance.now()
      lib.maskOut(text)
      return performance.now() - started
    }
    for (const part of ["\u0301", "\u0301\u0308", "u\u0308", `josu${"\u0308\u0301".repeat(100)}`, `jose\u0301.mu${"\u0308".repeat(300)}`, "josé.mu\u0308\u0308lle ", "e\u0302"]) {
      const of = (n: number) => `josé.müller caseyops ${part.repeat(Math.ceil(n / part.length))}`
      ms(of(20_000))
      expect(ms(of(200_000)), escape(part)).toBeLessThan(Math.max(ms(of(25_000)), 5) * 30)
    }
  }, 60_000)
})

describe("a name with many marks that doesn't go on", () => {
  const NAMES = ["йод", "ёлка", "άννα", "ΐσος", "ᾴδης", "ιωνας", "김\u0301철수", "élan"]
  /** The least of a few runs, or the first below `enough`. */
  const ms = (text: string, enough = 0) => {
    let least = Infinity
    for (let i = 0; i < 3 && least > enough; i++) {
      const started = performance.now()
      // Another text each time, for what is known of the last one is kept.
      lib.maskOut(`${text} ${i}`)
      least = Math.min(least, performance.now() - started)
    }
    return least
  }
  /** Eight times the text: 64 times as long if it were quadratic, which is seconds. */
  const inProportion = (texts: (n: number) => string[], name: (text: string) => string) => {
    const long = texts(96_000)
    for (const [i, text] of texts(12_000).entries()) {
      const limit = 24 * Math.max(ms(text, 10), 10)
      expect(ms(long[i], limit), name(text)).toBeLessThan(limit)
    }
  }
  it.each(["usernames", "hostnames"])("%s", (kind) => {
    // A host name has no mark by itself.
    const listed = kind === "usernames" ? NAMES : NAMES.filter((n) => !/\p{M}/u.test(n)).map((n) => `${n}.example.com`)
    list({ [kind]: listed })
    for (const name of listed) expect(seen(`a ${name} b`), name).toMatch(/^a (?:…|\*{4}\.com)/)
    // The names are in the text as well: one that has nothing of them isn't searched.
    const all = NAMES.join(" ") + NAMES.map((n) => ` ${n}.example.com`).join("")
    const texts = (n: number) => NAMES.flatMap((name) => {
      const [, base, own] = /^(\P{M}+?)(\p{M}*)/u.exec(name.normalize("NFD"))!
      return [own || "\u0302", "\u0301\u0316", "\u0308\u0345\u0316", "\u0345"].flatMap((marks) => ["x", `${name.slice(1)}x`].map((end) => `${all} ${base}${marks.repeat(n / marks.length)}${end}`))
    })
    // In steps, so that the first that is too slow ends the test.
    for (const n of [24, 28, 60, 1200]) for (const text of texts(n)) expect(ms(text, 500), `${n} ${escape(text.slice(all.length, all.length + 10))}`).toBeLessThan(500)
    inProportion(texts, (text) => escape(text.slice(all.length, all.length + 10)))
  }, 60_000)
  it("runs of colours, of parts of them, and of what is a mark and hidden as well", () => {
    list({ usernames: ["йод", USER], ips: [V4] })
    const parts = ["\x1b", "\x1b[", "\x1b[31m", "\x1b[31", `\x1b[${"1;".repeat(20)}`, `\x1b[${"1".repeat(41)}m`, "\x1b[ ", "\x1b(", "\x1b(B", "\x1b\u200b", "\x1b[0m\u0306", "\x1b2026-01-01", "\x1b[1m2026-01-01", "\ufe0f", "\u034f", "\ufe0f\u0306", "\u200b\x01"]
    const texts = (n: number) => parts.flatMap((part) => ["", "x"].map((end) => `йод ${USER} и${part.repeat(n / part.length)}${end}`))
    inProportion(texts, (text) => JSON.stringify(text.slice(0, 60)))
  }, 60_000)
})

describe("with characters that look like others", () => {
  it.each(Object.entries(ALIKE))("%s", (_, put) => {
    const texts: Record<string, string> = {}
    for (const [kind, v] of Object.entries(VALUES)) {
      const alike = put(v)
      if (alike === v) continue
      for (const [before, after] of [["", ""], ["see ", " there"], ["a=", "&b=1"], ["这是 ", "，"], ["http://", "/x"]]) texts[`${kind} ${before}`] = before + alike + after
      texts[`${kind} in part`] = `see ${v.slice(0, 2)}${put(v.slice(2))} there`
      for (const c of ["\u200b", "\x01", "\u0335", "\u3164", "\x1b[1m"]) texts[`${kind} with ${JSON.stringify(c)}`] = `see ${[...alike].join(c)} there`
      texts[`${kind} percent`] = `see ${encodeURIComponent(alike)} there`
      texts[`${kind} in JSON`] = `see ${[...alike].map((c) => (c > "~" ? [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join("") : c)).join("")} there`
      texts[`${kind} in HTML`] = `see ${[...alike].map((c) => (c > "~" ? `&#${c.codePointAt(0)};` : c)).join("")} there`
      texts[`${kind} in base64`] = `x=${b64(`see ${alike} there`)}`
    }
    expect(unmasked(texts)).toEqual([])
  })
  it("only the value is in the mask", () => {
    for (const put of [ALIKE["full-width"], ALIKE["mathematical, bold"]]) expect(seen(`用户 ${put(USER)}，${put(V4)}。${put("abc")} ${put(HOST)}。`)).toMatch(/^用户 …\S+，\*{3}\.\*{3}\.\*{3}\.10。\S+ \*{4}\.com。$/)
  })
  it("never hides less than before", () => {
    // What is directly behind the value makes another one of it only when it is read as ASCII.
    for (const [text, out] of [[`${V4}\u00b2`, "***.***.***.10\u00b2"], [`${V4}０ x`, "***.***.***.10０ x"], [`１${V4}`, "１***.***.***.10"], [`${HOST}。x`, "****.com。x"]]) expect(seen(text)).toBe(out)
  })
  it("a listed name with such characters", () => {
    list({ usernames: ["ｃａｓｅｙ", "m²user"], hostnames: ["büro.example.com"] })
    expect(unmasked({ same: "a ｃａｓｅｙ b", hidden: "a ｃａ\u200bｓｅｙ b", raised: "a m²user b", host: "a büro。example。com b", decomposed: "a bu\u0308ｒo.example.com b" })).toEqual([])
  })
  it("another value stays", () => {
    for (const put of Object.values(ALIKE)) for (const v of ["192.0.2.100", "caseyopsy", "host.example.org", "2001:db8:1234:5678::11"]) same(`a ${put(v)} b`)
  })
  it("ordinary text stays", () => {
    for (const text of ["这是一个句子，１２３。攻击者使用（wget）：下载。", "12–15 passwords — none", "x² + y³ ≤ ½ №5 ™", "⑴ first ⒉ second"]) same(text)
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
  it("a value in a colour, whatever is before and behind it", () => {
    const texts: Record<string, string> = {}
    const BESIDE = ["", " ", "\n", "x", "Z", "7", ".", ":", "-", "_", "/", "=", "%", "&", "\\", "(", ")", "\"", "'", ",", ";", "?", "!", "<", "|", "é", "字"]
    for (const [kind, v] of Object.entries(VALUES)) for (const c of ["\x1b[31m", "\x1b(B", "\x1b[C"]) for (const before of BESIDE) for (const after of BESIDE) {
      texts[`${kind} ${JSON.stringify([c, before, after])}`] = `see ${before}${c}${v}${c}${after} there`
      if (after === " ") texts[`${kind} ${JSON.stringify([c, before])}, and in it`] = `see ${before}${c}${inside(v, c)}${after} there`
    }
    expect(unmasked(texts)).toEqual([])
  })
  it("a value beside a date in a colour, which is not looked at again", () => {
    const texts: Record<string, string> = {}
    for (const c of COLOURS) for (const date of ["2026-01-01", "2026-01-01T10:20:30.012Z", "2026-01-01T10:20:30+01:00"]) for (const [kind, v] of Object.entries(VALUES)) {
      for (const [where, text] of Object.entries({
        behind: `${c}${date} ${c}${v}`, "within, behind": `${c}${date}${c} ${inside(v, c)}${c}`, before: `x${c}${v}\n${c}${date}${c} -`, "within, before": `${inside(v, "\u200b")}\n${c}${date}`, glued: `${c}${date}${c}${v}`,
      })) texts[`${kind} ${where} ${date} ${JSON.stringify(c)}`] = text
      same(`${c}${date}${c}\n${c}${date} ok`)
    }
    expect(unmasked(texts)).toEqual([])
  })
  it("an escape character before a bracket that is no colour", () => {
    expect(seen(`\x1b[${inside(USER, "\u200b")}] (\x1b${USER})`)).toBe("\x1b[…yops] (\x1b…yops)")
  })
  it("other text stays", () => {
    for (const text of ["\x1b[31mred\x1b[0m", "\x1b[1m192.0.2.\x1b[0m100", "\x1b[32mcasey\x1b[0mopsy", "\x1b]0;title\x07$ ls \x1b[01;34mbin\x1b[0m"]) same(text)
  })
})
