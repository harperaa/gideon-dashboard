import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { buildMatcher, buildTextMatcher, type Identifiers } from "@/lib/purge/core"
import { setup, type Own } from "./always-mask-fixture"

// Digits behind an escape can be its own or the start of what follows. Then a listed value is
// masked in either reading, also when the other one has found something as well.

const LISTS = { ips: ["203.0.113.9", "192.0.2.10", "198.51.100.0/24", "2001:db8::10", "2001:db8:5::/48"], hostnames: ["host.example.com", "face.example.com", "nasbox"], usernames: ["caseyops", "casey", "bob"] }
const BESIDE = ["100.64.0.1", "198.51.100.2", "192.0.2.10", "2001:db8:5::1", "2001:db8::10", "host.example.com", "caseyops", "x", ""]
const VALUES = ["203.0.113.9", "192.0.2.10", "100.64.0.1", "2001:db8::10", "2001:db8:5::7", "host.example.com", "face.example.com", "nasbox", "caseyops", "casey", "bob"]
const ESCAPES = [
  "\\0", "\\1", "\\02", "\\00", "\\012", "\\020", "\\001", "\\33", "\\033", "\\\\0", "\\x", "\\x0", "\\x1", "\\x00", "\\x0a", "\\x30", "\\\\x0", "\\u", "\\u0", "\\u00", "\\u000", "\\u0000", "\\u000a", "\\u0031",
  "%20", "%0a", "%00", "%0", "%2", "%30", "%2520", "%5C0", "%5Cx0", "%5C020", "&#1", "&#8203", "&#x200b", "=01", "\\e", "\\n", "\\t",
]

let own: Own
let lib: typeof import("@/lib/server/always-mask")
beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
  lib = await import("@/lib/server/always-mask")
})
afterAll(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
/** The text as it is seen. What it stands for is still the same. */
function seen(text: string): string {
  const out = lib.maskOut(text)
  expect(lib.resolveText(out), text).toBe(text)
  return plainMasks(out)
}
/** Whether a part of the value can be read that its mask doesn't show. */
const shows = (text: string, value: string) => (value.length < 6 ? text.includes(value) : [value.slice(0, -2), value.slice(2), value.slice(3)].some((part) => text.includes(part)))

describe("a value directly behind a short escape", () => {
  it.each(ESCAPES)("%s, with another one before it", (escape) => {
    const left: string[] = []
    for (const a of BESIDE) for (const b of VALUES) for (const [before, after] of [["", ""], ["a ", " b"], ["ip=", "&c=1"]]) {
      const out = seen(`${before}${a}${escape}${b}${after}`)
      if (shows(out, b) || (a.length > 1 && shows(out, a))) left.push(`${a}${escape}${b}: ${out}`)
    }
    expect(left).toEqual([])
  })
  it("three in a row", () => {
    for (const escape of ["\\0", "\\02", "\\x0", "%2", "\\u00"]) for (const v of ["203.0.113.9", "192.0.2.10", "2001:db8::10"]) {
      const out = seen([v, "100.64.0.1", v].join(escape))
      expect(shows(out, v) || shows(out, "100.64.0.1"), `${escape} ${v}: ${out}`).toBe(false)
    }
  })
  it("and another one with digits between them", () => {
    for (const [a, b] of [["203.0.113.9", "1203.0.113.9"], ["203.0.113.9", "0203.0.113.9"], ["2001:db8::10", "7203.0.113.9"], ["2001:db8::10", "a203.0.113.9"]]) for (const escape of ["\\33", "\\1", "\\0", "\\x0"]) {
      const out = seen(`${escape}${a}${b}`)
      expect(shows(out, a) || shows(out, "203.0.113.9"), `${escape}${a}${b}: ${out}`).toBe(false)
    }
  })
  it("only the value is in the mask when there is one", () => {
    for (const [text, out] of [
      ["a\\0203.0.113.9 b", "a\\0***.***.***.9 b"], ["a\\x0203.0.113.9 b", "a\\x0***.***.***.9 b"], ["a\\u00203.0.113.9 b", "a\\u00***.***.***.9 b"], ["\\x02001:db8::10", "\\x0****:…:10"], ["\\x0face.example.com", "\\x0****.com"], ["\\x0casey", "\\x0…ey"], ["%2casey", "%2…ey"],
    ]) expect(seen(text)).toBe(out)
  })
})

it("a value with an encoded part, directly behind a short escape", () => {
  const bad: string[] = []
  for (const [text, value] of [
    [String.raw`%5Cx0100.64.\060.1`, "100.64."], [String.raw`\x0100.64.\060.1`, "100.64."], ["%2203.0.11&#51;.9", "203.0.11"], ["%2203\uff0e0.11&#51;.9", "203\uff0e0"], ["%5Cx01%5Cx398.51.%253100.2", "98.51"], ["%0192.0.2.%310", "192.0.2"], ["%0face%2eexample.com", "face"], ["%0bo%62", "bo"],
  ]) for (const before of ["", "a ", "192.0.2.10", "2001:db8:5::7", "Y2FzZXlvcHM=", "Y2FzZXlvcHM=100.64.0.1"]) for (const after of ["", " b", "&c=1"]) {
    const out = seen(before + text + after)
    if (out.includes(value)) bad.push(`${before}${text}${after}: ${out}`)
  }
  expect(bad).toEqual([])
  for (const text of ["%0192.0.2.%311", "%2203.0.11&#51;.8", "%0bo%63", "/a%2Fb%3A1", "%2Fface%2Fexample"]) expect(seen(text), text).toBe(text)
})

it("whichever character of the value is encoded, and however", () => {
  const hex = (c: string) => c.charCodeAt(0).toString(16)
  const WAYS: ((c: string) => string)[] = [
    (c) => `%${hex(c)}`, (c) => `%25${hex(c)}`, (c) => `\\x${hex(c)}`, (c) => `\\u00${hex(c)}`, (c) => `&#${c.charCodeAt(0)};`, (c) => `&#x${hex(c)};`, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, "0")}`,
    (c) => `%E2%80%8B${c}`, (c) => `\\u200b${c}`, (c) => `&shy;${c}`,
    // A character that looks like it.
    (c) => `${String.fromCharCode(c.charCodeAt(0) + 0xfee0)}`,
  ]
  const bad: string[] = []
  for (const [escape, values] of [["%0", ["192.0.2.10", "203.0.113.9", "face.example.com", "casey", "bob", "2001:db8::10"]], ["%2", ["192.0.2.10", "casey", "bob", "2001:db8:5::7"]], ["\\x0", ["198.51.100.2", "caseyops", "bob", "face.example.com"]]] as const) for (const value of values) {
    for (const way of WAYS) for (let at = 1; at < value.length; at++) {
      const text = `a=${escape}${value.slice(0, at)}${way(value[at])}${value.slice(at + 1)} x`
      // The first characters are plain when a later one is encoded, and else those behind it.
      const out = seen(text)
      if (value.length < 6 ? out === text : out.replace("…yops", "").includes(at > 3 ? value.slice(0, 4) : value.slice(at + 1, -2))) bad.push(`${text}: ${out}`)
    }
    // Several of them, and all.
    for (const way of WAYS.slice(0, 7)) for (const from of [1, 2]) {
      const text = `a=${escape}${value.slice(0, from)}${[...value.slice(from)].map(way).join("")} x`
      if (seen(text) === text) bad.push(text)
    }
  }
  for (const text of ["%0192[.]0[.]2[.]%31%30", "%01%392[.]0[.]2[.]10", "%01%392(.)0(.)2(.)10", "%01%392\\.0\\.2\\.10", "%0192-0-2-%310"]) if (seen(text) === text) bad.push(text)
  expect(bad).toEqual([])
})

it("with an encoded separator or a colour in the value, or a name that starts with both digits", () => {
  const LONG = ["1aroot", "0a-host.example.com"]
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ ...LISTS, hostnames: [...LISTS.hostnames, LONG[1]], usernames: [...LISTS.usernames, LONG[0]] }))
  const bad: string[] = []
  for (const [text, part] of [
    ["%0192%5B.%5D0%5B.%5D2%5B.%5D10", "192"], ["%0192&period;0&period;2&period;10", "192"], ["%02001&colon;db8&colon;&colon;10", "2001"], ["%0192%5C.0%5C.2%5C.10", "192"],
    ["%0face[.]example[.]co%6d", "face"], ["%0face%5B.%5Dexample%5B.%5Dcom", "face"], ["\\x0face&period;example&period;com", "face"],
    ["%0192.0\\x1b[31m.2.10", "192"], ["%0face\\x1b[1m.example.com", "face"],
    ["%1aroo%74", "1aroo"], ["\\x1aroo\\x74", "1aroo"], ["%0a-host%2eexample.com", "0a-host"],
    ["%%30192.0.2.%310", "192"],
  ]) for (const [before, after] of [["", ""], ["a ", " b"], ["v:", "&c=1"]]) {
    const out = seen(before + text + after)
    if (out.includes(part)) bad.push(`${before}${text}${after}: ${out}`)
  }
  expect(bad).toEqual([])
  for (const text of ["%0192%5B.%5D0%5B.%5D2%5B.%5D11", "%0192&period;0&period;2&period;11", "%0face[.]example[.]ne%74", "%1aroo%73"]) expect(seen(text), text).toBe(text)
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
})

it("three texts of values and codes in a row, of which one value stayed readable", () => {
  for (const [text, values] of [
    [String.raw`Y2FzZXlvcHM=100.64.0.1aG9zdC5leGFtcGxlLmNvbQ10%30.6\u0034.0.1%5Cx0100.64.\060.1`, ["100.64", "10%30"]],
    ["%2MTAwLjY0LjAuMQ==casey%6f&#112;s\\012\\x312001\\u200b:db8:5&#8203;::7\u00ad%5Cx01%5Cx398.51.%253100.2&shy\\ucaseyops", ["casey", "98.51", ":db8"]],
    ["Y2FzZXlvcHM=bob\\n%2203\uff0e0.11&#51;.9dbac%61seyo&#112;s x", ["bob", "203\uff0e0", "c%61sey"]],
  ] as const) for (const value of values) expect(seen(text), value).not.toContain(value)
})

it("a value with \\0 in it, and digits behind that", () => {
  for (const [text, end] of [["203.0.\\0113.9", "9"], ["192.0.2.\\010", "10"], ["203.0.\\\\0113.9", "9"], ["203.0.%5C0113.9", "9"], ["%3203.0.\\0113.9", "9"]]) expect(seen(`a ${text} b`), text).toBe(`a ***.***.***.${end} b`)
  expect(seen("a 2001:db8::\\010 b")).toBe("a ****:…:10 b")
})

it("other values stay", () => {
  for (const text of [
    "\\x31192.0.2.100", "\\0203.0.113.90", "\\x0203.0.113.8", "%20203.0.113.99", "a\\0192.0.2.1", "\\x02001:db8::11", "\\x0nothost.example.com", "\\x0xcasey", "%2xbob", "x0casey", "u0bob", "20casey", "1host.example.com", "C:\\temp\\001\\x", "\\033[1mok\\033[0m", "\\x16\\x03\\x01\\x00\\xa5", "\\0\\0\\0113 a", "100%", "&#1234567",
  ]) expect(lib.maskOut(text), text).toBe(text)
})

it("a purge selects nothing by the shorter reading", () => {
  const ids: Identifiers = { ips: ["203.0.113.9"], usernames: ["casey"], userAgents: [], strings: [] }
  for (const text of ["\\x0203.0.113.9", "\\0203.0.113.9", "\\u00203.0.113.9", "203.0.\\0113.9", "\\x0casey"]) {
    expect(buildTextMatcher(ids).match(text), text).toBe(false)
    expect(buildMatcher(ids).match({ SourceIp: "198.51.100.5", Command: text }), text).toEqual([])
  }
})

it("long texts of these take time in proportion", () => {
  const ms = (text: string) => {
    const started = performance.now()
    lib.maskOut(text)
    return performance.now() - started
  }
  for (const part of ["\\0", "\\0113", "\\x0", "\\x02", "\\u00", "%2", "&#1", "100.64.0.1\\0", "100.64.0.1\\0203.0.113.9", "casey\\x0", "\\x0casey", "2001:db8::10%0", "192.0.2.1\\x30"]) {
    const of = (n: number) => `${part.repeat(Math.ceil(n / part.length))}g`
    ms(of(10_000))
    expect(ms(of(100_000)), part).toBeLessThan(Math.max(ms(of(12_500)), 5) * 30)
  }
}, 60_000)
