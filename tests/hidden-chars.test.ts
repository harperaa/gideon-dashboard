import { describe, expect, it } from "vitest"
import { findForMasking, formForPurge, formsForMasking, hasForms, hasHidden, lettersOf } from "@/lib/purge/hidden-chars"
import { ALIKE, ALL_CHARS, CHARS, FILLERS, PLACES, readAs } from "./hidden-values"

// Text without the characters that show as nothing, and the way back to where it came from: in
// every form for the masking, and in the one that a person reads for the purge.

const find = (value: string) => (text: string) => [...text.matchAll(new RegExp(value, "g"))].map((m) => ({ from: m.index, to: m.index + m[0].length }))
const found = (text: string, value: string) => findForMasking(text, find(value)).map((s) => text.slice(s.from, s.to))

describe("text without hidden characters", () => {
  it("is not looked at", () => {
    for (const text of ["", "192.0.2.10", "josé", "日本語", "a\nb\tc\r\n"]) {
      expect(hasHidden(text)).toBe(false)
      expect(formsForMasking(text)).toEqual([])
      expect(formForPurge(text)).toBeNull()
    }
  })
  it("every one of them is known", () => {
    expect(ALL_CHARS.length).toBeGreaterThan(6000)
    expect(ALL_CHARS.filter((c) => !hasHidden(`a${c}b`))).toEqual([])
  })
})

describe("for masking, a value with hidden characters in it", () => {
  it.each(Object.entries(CHARS))("%s", (_, c) => {
    for (const [where, put] of Object.entries(PLACES)) {
      const value = put("value-1", c)
      // What is in front of it is no part of it; what is behind it can be.
      const whole = value.startsWith(c) ? value.slice(c.length) : value
      const spans = found(`a ${value} b ${value}`, "value-1")
      expect(spans.map((s) => (whole.endsWith(c) && !s.endsWith(c) ? s + c : s)), where).toEqual([whole, whole])
    }
  })

  it("is found once, also when it can be read in more than one way", () => {
    expect(found("value-1 val\u200bue-1 va\u0301lue-1 val\u0335ue-1", "value-1")).toEqual(["value-1", "val\u200bue-1", "va\u0301lue-1", "val\u0335ue-1"])
    // One of the ways reads more of it.
    expect(found("ab\u200bab", "abab|ab")).toEqual(["ab\u200bab"])
  })

  it("what can show as a blank is read as nothing and as a blank", () => {
    for (const c of [...FILLERS, "\x01", "\u2028"]) {
      expect(found(`x${c}va${c}lue`, "value")).toEqual([`va${c}lue`])
      expect(found(`x${c}va\u200blue${c}y`, "\\bvalue\\b")).toEqual(["va\u200blue"])
    }
  })
})

describe("what looks like characters of ASCII", () => {
  it("is read as those for masking, with the way back", () => {
    for (const [name, put] of Object.entries(ALIKE)) for (const value of ["value-1", "10.2:3"]) {
      const alike = put(value)
      if (alike === value) continue
      expect(hasForms(alike), name).toBe(true)
      expect(formsForMasking(`日 ${alike} b`).map((f) => f.text), name).toContain(`日 ${value} b`)
      expect(found(`日 ${alike} b ${alike}`, value), name).toEqual([alike, alike])
      expect(found(`a ${alike.slice(0, 2)}\u200b${alike.slice(2)} b`, value).length, name).toBe(1)
    }
  })
  it("can stand for more than one, which are then taken together", () => {
    expect(found("a 1\u2469.\u2170 b", "110.i")).toEqual(["1\u2469.\u2170"])
    expect(found("a \u2488\u2475 b", "1.2")).toEqual(["\u2488\u2475"])
    expect(found("a \u2469 b", "1")).toEqual(["\u2469"])
  })
  it("every one that Unicode calls another form of a letter or digit", () => {
    const missing: string[] = []
    for (let n = 0x80; n < 0x20000; n++) {
      if (n >= 0xd800 && n < 0xe000) continue
      const c = String.fromCodePoint(n)
      // An ellipsis is no dot of an address.
      if (/^(?!\.\.)[A-Za-z0-9.:_-]+$/.test(c.normalize("NFKC")) && !hasForms(`a${c}b`)) missing.push(n.toString(16))
    }
    expect(missing).toEqual([])
  })
  it("says nothing in an ordinary sentence", () => {
    for (const text of ["这是一个句子，包含一些文字。攻击者使用（wget）下载：恶意软件。", "日本語の文。\n次の文。", "It’s “quiet” now…", "one – two — three", "a • b"]) expect(formsForMasking(text), text).toEqual([])
  })
  it("is something else for the purge", () => {
    for (const put of Object.values(ALIKE)) for (const value of ["value-1", "192.0.2.10"]) expect(formForPurge(put(value))).toBeNull()
    expect(formForPurge("１９２.0\u200b")!.text).toBe("１９２.0")
  })
})

describe("for the purge", () => {
  it("nothing is left out but what takes up no width", () => {
    for (const c of ALL_CHARS) {
      const text = formForPurge(`a1${c}2`)?.text ?? `a1${c}2`
      if (readAs(c) === "") expect(text).toBe("a12")
      else expect(text.normalize("NFD"), c.codePointAt(0)!.toString(16)).toBe(`a1${c}2`.normalize("NFD"))
    }
  })
})

describe("accents", () => {
  it("are composed, and part of the word", () => {
    const form = formForPurge("x jose\u0301\u200b y")!
    expect(form.text).toBe("x josé y")
    const at = form.text.indexOf("josé")
    // With what is behind it that doesn't show.
    expect([form.start(at), form.end(at + 4)]).toEqual([2, 8])
    expect(found("x jose\u0301 y", "josé")).toEqual(["jose\u0301"])
  })
  it("say nothing about the letters, composed or not, whatever the character", () => {
    const other: string[] = []
    for (let n = 0x80; n < 0x30000; n++) {
      if (n >= 0xd800 && n < 0xe000) continue
      const text = `a${String.fromCodePoint(n).toLowerCase()}\u0301\u0316b`
      if (lettersOf(text, true) !== lettersOf(text.normalize("NFD"), true)) other.push(n.toString(16))
    }
    // These two look like nothing in ASCII, but what they are made of does.
    expect(other).toEqual(["387", "1e9b"])
    expect(lettersOf("Jose\u0316\u0301 É \u1ec5", true)).toBe("joseee")
  })
  it("of a script stay in every form", () => {
    for (const form of [...formsForMasking("क्षत्रिय\u200b"), formForPurge("क्षत्रिय\u200b")!]) expect(form.text).toBe("क्षत्रिय")
  })
})
