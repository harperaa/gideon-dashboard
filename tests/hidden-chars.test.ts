import { describe, expect, it } from "vitest"
import { findPlain, hasHidden, plainForms, sameText } from "@/lib/purge/hidden-chars"
import { CHARS, PLACES } from "./hidden-values"

// Text without the characters that show as nothing, and the way back to where it came from.

const find = (value: string) => (text: string) => [...text.matchAll(new RegExp(value, "g"))].map((m) => ({ from: m.index, to: m.index + m[0].length }))
const found = (text: string, value: string) => findPlain(text, find(value)).map((s) => text.slice(s.from, s.to))

describe("text without hidden characters", () => {
  it("is not looked at", () => {
    for (const text of ["", "192.0.2.10", "josé", "日本語", "a\nb\tc"]) {
      expect(hasHidden(text)).toBe(false)
      expect(sameText(text)).toBeNull()
      expect(plainForms(text)).toEqual([])
    }
  })
})

describe("a value with hidden characters in it", () => {
  it.each(Object.entries(CHARS))("%s", (_, c) => {
    for (const [where, put] of Object.entries(PLACES)) {
      const value = put("value-1", c)
      // What is in front of it is no part of it; what is behind it is.
      const whole = value.startsWith(c) ? value.slice(c.length) : value
      expect(found(`a ${value} b ${value}`, "value-1"), where).toEqual([whole, whole])
    }
  })

  it("is found once, also when it can be read in more than one way", () => {
    expect(found("value-1 val\u200bue-1 va\u0301lue-1 val\u0335ue-1", "value-1")).toEqual(["value-1", "val\u200bue-1", "va\u0301lue-1", "val\u0335ue-1"])
    // One of the ways reads more of it.
    expect(found("ab\u200bab", "abab|ab")).toEqual(["ab\u200bab"])
  })
})

describe("accents", () => {
  it("are composed, and part of the word", () => {
    const form = sameText("x jose\u0301\u200b y")!
    expect(form.text).toBe("x josé y")
    const at = form.text.indexOf("josé")
    // With what is behind it that doesn't show.
    expect([form.start(at), form.end(at + 4)]).toEqual([2, 8])
    expect(found("x jose\u0301 y", "josé")).toEqual(["jose\u0301"])
    expect(sameText("jose\u0301")!.text).not.toBe("jose")
  })
  it("of a script stay in every form", () => {
    for (const form of plainForms("क्षत्रिय\u200b")) expect(form.text).toBe("क्षत्रिय")
  })
})
