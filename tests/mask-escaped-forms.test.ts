import { describe, expect, it } from "vitest"
import { buildMatcher, buildTextMatcher, type Identifiers } from "@/lib/purge/core"
import { addressList, findMaskedV4, findMaskedV6 } from "@/lib/server/mask-addresses"
import { nameFinder } from "@/lib/server/mask-names"
import { BEFORE, HOST, ORDINARY, RANGE, V4, V4_IN_RANGE, V6, VALUES, WAYS } from "./escaped-forms"

// Listed addresses and host names in percent-encoded text, where an escaped separator is
// escaped once more, and in HTML.

const list = addressList([V4, V6, RANGE])
/** What is found in the text, with the finder's own idea of where it ends. */
const found = (text: string, name = HOST) => [...findMaskedV6(text, list), ...findMaskedV4(text, list), ...nameFinder(name)(text)].map((s) => text.slice(s.from, s.to))

const kinds = Object.entries(VALUES)

describe.each(Object.entries(WAYS))("a separator written as %s", (_, way) => {
  it.each(kinds)("%s", (_, write) => {
    const value = write(way)
    // As in a form, a path, a header, and beside other escapes.
    for (const [before, after] of [["", ""], ["a=", "&b=1"], ["/x?u=http%3A%2F%2F", "%2Fa"], ["[Key: X-From, values: ", "],"], ["%5Cn", "%5Cn"], ["%22", "%22%7D"], ["%5B", "%5D"]]) {
      expect(found(before + value + after), before + value + after).toEqual([value])
    }
  })
  it("finds two, and the names below a host name", () => {
    const [a, b] = [VALUES.IPv4(way), VALUES["host name"](way)]
    expect(found(`a=${a}%2C${a}`)).toEqual([a, a])
    expect(found(`a=www${way(".")}${b}`)).toEqual([`www${way(".")}${b}`])
    expect(found(`a=%5Ca${way(".")}www${way(".")}${b}`)).toEqual([`a${way(".")}www${way(".")}${b}`])
  })
  it("leaves the values beside it", () => {
    const dots = (v: string) => v.replaceAll(".", way("."))
    const colons = (v: string) => v.replaceAll(":", way(":"))
    for (const v of ["192.0.2.100", "192.0.2.1", "192.0.2.11", "192.0.3.10", "198.51.100.63", "198.51.100.128", "10.0.2.192", "nothost.example.com", "host.example.community", "host.example.org", "example.com"].map(dots).concat(["2001:db8:1234:5678::100", "2001:db8:1234:5679::10", "2001:db8::10"].map(colons))) {
      expect(found(`a=${v}&b=1`), v).toEqual([])
    }
  })
})

it("finds a value directly after an escape", () => {
  for (const before of BEFORE) for (const v of [V4, V4_IN_RANGE, V6, HOST]) expect(found(`a=${before}${v}&b=1`), before + v).toEqual([v])
  // One or two labels: a letter or digit would make it another name.
  for (const before of BEFORE) expect(found(`a=${before}example.com`, "example.com"), before).toEqual(["example.com"])
})

it("leaves a longer name after an escape", () => {
  for (const before of BEFORE.concat("")) for (const more of ["not", "my-", "a"]) {
    // "\n" and "ot" could be read so, but "\not" ends in no escape.
    // Behind a backslash, "xa" is an escape with one digit, or with the "e" of the name as its second: see mask-short-escapes.test.ts.
    const isEscape = more === "a" && /(?:\\|5c)$/i.test(before)
    expect(found(`a=${before}x${more}example.com`, "example.com"), before + more).toEqual(isEscape ? ["example.com"] : [])
  }
  for (const text of ["5Cnexample.com", "%5Cnotexample.com", "x1bexample.com", "%5Bmexample.com"]) expect(found(text, "example.com"), text).toEqual([])
})

it.each(ORDINARY)("finds what ordinary clients send: %s", (text) => {
  expect(found(text)).toHaveLength(1)
})

it("leaves text with the same characters", () => {
  for (const text of ["a[1]=2&b[2]=3", "a%5B1%5D=2&b%5B192%5D=0", "C:\\Users\\10\\2", "C%3A%5CUsers%5C10", "&#10;&#46;&#58;", "x &period; y", "1&#46;2&#46;3", "%5B%3A%3A1%5D", "\\:\\:1", "192&0&2&10", "192#0#2#10", "192%5C0%5C2%5C10", "192%5B0%5D2%5B10%5D"]) expect(found(text), text).toEqual([])
})

it("changes nothing about what a purge selects", () => {
  const ids: Identifiers = { ips: [V4, V6], usernames: [], userAgents: [], strings: [] }
  for (const [name, way] of Object.entries(WAYS)) {
    // These a purge has always known.
    if (["\\.", "[.]"].includes(name)) continue
    for (const kind of ["IPv4", "IPv6", "host name"]) {
      const text = `a=${VALUES[kind](way)}&b=1`
      expect(buildTextMatcher(ids).match(text), text).toBe(false)
      expect(buildMatcher(ids).match({ SourceIp: "203.0.113.5", Body: text, RequestURI: text }), text).toEqual([])
    }
  }
})

describe("a long hostile text", () => {
  const PARTS = ["%5C", "%255C", "%5B", "%5D", "%5B.%5D", "%5C.", "1%5C%5C", "1%5B.%5D", "1&#46;", "&#", "&#x0000", "%26%23", "&", "[:]", "\\:", "%5B%3A%5D", "a%5B.%5D", "host%5C.example%5C.com", "%5Cnhost.example.com", "%1B%5B", "%1B%5B0%3B", "0%3B", "1%5C.1%5C.1%5C."]
  const run = (length: number) => {
    const started = performance.now()
    for (const part of PARTS) found(part.repeat(Math.ceil(length / part.length)) + "x")
    return performance.now() - started
  }
  it("takes time in proportion to its length", () => {
    run(20_000) // warm up
    const short = Math.min(run(50_000), run(50_000))
    // Eight times the text, as in mask-names.test.ts.
    expect(Math.min(run(400_000), run(400_000))).toBeLessThan(24 * short + 500)
  }, 60_000)
})
