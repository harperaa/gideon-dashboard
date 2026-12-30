import { describe, expect, it } from "vitest"
import { findForMasking, formForPurge, formsForMasking, hasHidden } from "@/lib/purge/hidden-chars"
import { ALL_CHARS, CHARS, FILLERS, PLACES, readAs } from "./hidden-values"

// Text without the characters that show as nothing, and the way back to where it came from: in
// every form for the masking, and in the one that a person reads for the purge.

const find = (value: string) => (text: string) => [...text.matchAll(new RegExp(value, "g"))].map((m) => ({ from: m.index, to: m.index + m[0].length }))
const found = (text: string, value: string) => findForMasking(text, find(value)).map((s) => text.slice(s.from, s.to))

describe("text without hidden characters", () => {
  it("is not looked at", () => {
    for (const text of ["", "192.0.2.10", "josé", "日本語", "a\nb\tc\r\n\x1b[31mred\x1b[0m"]) {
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
  it("of a script stay in every form", () => {
    for (const form of [...formsForMasking("क्षत्रिय\u200b"), formForPurge("क्षत्रिय\u200b")!]) expect(form.text).toBe("क्षत्रिय")
  })
})
