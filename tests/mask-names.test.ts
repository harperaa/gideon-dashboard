import { describe, expect, it } from "vitest"
import { buildMatcher, buildTextMatcher, type Identifiers } from "@/lib/purge/core"
import { addressList, findMaskedV4, findMaskedV6 } from "@/lib/server/mask-addresses"
import { nameFinder, textFinder, userFinder } from "@/lib/server/mask-names"

// Where a listed host name ends and another name begins, and what an escape or a separator
// beside a value changes about that.

/** The text with [what was found] in brackets. */
function seen(text: string, name: string) {
  let out = text
  for (const { from, to } of nameFinder(name)(text).reverse()) out = `${out.slice(0, from)}[${out.slice(from, to)}]${out.slice(to)}`
  return out
}

const TWO = "example.com"
const THREE = "host.example.com"
/** Percent signs of any depth, and escapes of text and of a terminal. */
const ESCAPES = [
  "%2F", "%2f", "%3D", "%3d", "%40", "%3A", "%20", "%0a", "%252F", "%252f", "%2520", "%25252F", "\\n", "\\t", "\\r", "\\\\n", "\\x0a", "\\x2F", "\\x31", "\\u000a", "\\u0031", "\\012", "\\0",
  "\n", "\x00", "\x1b[31m", "\\x1b[0;31m", "\\u001b[1m",
]

describe.each([TWO, THREE, "nasbox"])("the host name %s", (name) => {
  it("is found whatever separates it from the text", () => {
    for (const before of [...ESCAPES, "", " ", "/", "@", "=", "\"", "_", "word_", " -", "--", " --", "_-", "%20-", "\\n-", "="]) {
      for (const after of ["", " ", "/", ":443", "_", "_443", "-", "-443", "%2F", "%20x", "\\n", "\\x31", "."]) {
        const text = `${before}${name}${after}`
        expect(seen(text, name), JSON.stringify(text)).toBe(`${before}[${name}]${after}`)
      }
    }
  })

  it("is not found within a longer one", () => {
    for (const text of [`not${name}`, `1${name}`, `é${name}`, `2F${name}`, `x0a${name}`, `\\not${name}`, `%2Fx${name}`, `${name}munity`, `${name}2`, `${name}é`]) expect(seen(text, name), text).toBe(text)
  })

  it("is found with the names below it", () => {
    for (const sub of ["www.", "a.b.", "my-www.", "_dmarc.", "foo_www."]) expect(seen(`x ${sub}${name}/`, name)).toBe(`x [${sub}${name}]/`)
    expect(seen(`%2Fwww.${name}`, name)).toBe(`%2F[www.${name}]`)
    expect(seen(`\\x0awww%2E${name}`, name)).toBe(`\\x0a[www%2E${name}]`)
    expect(seen(`a%2Eb%2E${name}`, name)).toBe(`[a%2Eb%2E${name}]`)
  })
})

describe("a hyphen before a host name", () => {
  it("joins it to somebody else's name when it has one or two labels", () => {
    for (const text of ["my-example.com", "a--example.com", "x my-example.com/", "%2Fmy-example.com"]) expect(seen(text, TWO), text).toBe(text)
    expect(seen("my-nasbox", "nasbox")).toBe("my-nasbox")
  })
  it("doesn't when it has three or more", () => {
    expect(seen("my-host.example.com", THREE)).toBe("my-[host.example.com]")
    expect(seen("%2Fmy-host.example.com-443", THREE)).toBe("%2Fmy-[host.example.com]-443")
  })
})

it("finds a host name with escaped dots", () => {
  for (const dot of ["%2E", "%2e", "%252E", "\\.", "\\\\.", "[.]", "\\x2e", "\\u002E"]) {
    const text = THREE.replaceAll(".", dot)
    for (const before of ["", "%2F", "\\n"]) expect(seen(`${before}${text} `, THREE), text).toBe(`${before}[${text}] `)
    expect(seen(`not${TWO.replace(".", dot)}`, TWO)).toBe(`not${TWO.replace(".", dot)}`)
  }
})

it("leaves other names beside the listed one, and finds each of several", () => {
  // As before: what follows a dot does not make it another name.
  expect(seen("example.com.other.test", TWO)).toBe("[example.com].other.test")
  expect(seen("example.community notexample.com example.com", TWO)).toBe("example.community notexample.com [example.com]")
  expect(seen("example.com.example.com,example.com", TWO)).toBe("[example.com.example.com],[example.com]")
})

describe("an address beside an escape or a separator", () => {
  const list = addressList(["192.0.2.10", "2001:db8::10"])
  const found = (text: string) => [...findMaskedV6(text, list), ...findMaskedV4(text, list)].map((s) => text.slice(s.from, s.to))

  it.each(["192.0.2.10", "192-0-2-10", "10.2.0.192", "192%2E0%2E2%2E10", "192%2e0%2e2%2e10", "192%252E0%252E2%252E10", "10%2E2%2E0%2E192", "192%2D0%2D2%2D10", "2001:db8::10", "2001%3Adb8%3A%3A10", "2001%3adb8%3a%3a10", "2001%253Adb8%253A%253A10"])("%s", (form) => {
    // "\0" before "10" also reads as 010, see mask-addresses.test.ts.
    for (const before of [...ESCAPES.filter((e) => e !== "\\0"), "%31", "%2531", "", "-", "_", "a-", "a_", "x%2F", "a%2F", "ref%20", "ip%3D"]) {
      for (const after of ["", "-", "_", "-443", "_443", "%2F", "%20x", "%3A443", "\\n"]) {
        const text = `${before}${form}${after}`
        expect(found(text), JSON.stringify(text)).toEqual([form])
      }
    }
  })

  it("finds two with an escape between them", () => {
    expect(found("2001:db8::10%202001:db8::10")).toEqual(["2001:db8::10", "2001:db8::10"])
    expect(found("192.0.2.10%20192.0.2.10%2C192.0.2.10")).toHaveLength(3)
  })

  it("leaves another address", () => {
    for (const text of ["%20192.0.2.100", "%2F192.0.2.1", "192%2E0%2E2%2E100", "-192.0.2.101-", "2001%3Adb8%3A%3A100", "%202001:db8::1"]) expect(found(text), text).toEqual([])
  })
})

it("changes nothing about what a purge selects", () => {
  const ids: Identifiers = { ips: ["192.0.2.10", "2001:db8::10"], usernames: [], userAgents: [], strings: [] }
  for (const t of ["%20192.0.2.10", "%2520192.0.2.10", "192%2E0%2E2%2E10", "2001%3Adb8%3A%3A10", THREE, `%2F${THREE}`]) {
    expect(buildTextMatcher(ids).match(t), t).toBe(false)
    expect(buildMatcher(ids).match({ SourceIp: "203.0.113.5", Command: t, Body: t }), t).toEqual([])
  }
  expect(buildTextMatcher(ids).match("%2F192.0.2.10-443")).toBe(true) // as it always did
})

describe("a letter with many marks where the name doesn't go on", () => {
  const BREVE = "\u0306", DIAERESIS = "\u0308", ACUTE = "\u0301", IOTA = "\u0345"
  /** Listed names, with a letter of each that is no ASCII, its own marks, and what follows it in the name. */
  const NAMES: [string, { name: string; base: string; own: string[]; rest: string }][] = [
    ["Cyrillic й", { name: "йод", base: "и", own: [BREVE], rest: "од" }],
    ["Cyrillic ё", { name: "ёлка", base: "е", own: [DIAERESIS], rest: "лка" }],
    ["Greek ά", { name: "άννα", base: "α", own: [ACUTE], rest: "ννα" }],
    ["Greek ΐ, with two", { name: "ΐσος", base: "ι", own: [DIAERESIS, ACUTE], rest: "σος" }],
    ["Greek ᾴ, with two", { name: "ᾴδης", base: "α", own: [ACUTE, IOTA], rest: "δης" }],
    ["Cyrillic ё with another one", { name: "ё\u0301лка", base: "е", own: [DIAERESIS, ACUTE], rest: "лка" }],
    ["Greek ι without any", { name: "ιωνας", base: "ι", own: [], rest: "ωνας" }],
    ["Korean", { name: "김철수", base: "김", own: [], rest: "철수" }],
    ["Korean with one", { name: "김\u0301철수", base: "\u1100\u1175\u11b7", own: [ACUTE], rest: "철수" }],
    ["ASCII", { name: "élan", base: "e", own: [ACUTE], rest: "lan" }],
  ]
  const finders = (name: string) => ({ username: userFinder(name), "host name": nameFinder(`${name}.example.com`), text: textFinder(name), "whole text": textFinder(name, true) })
  /** Runs of about `n` marks, each on the letter and with a near miss behind it. */
  const texts = ({ base, own, rest }: (typeof NAMES)[number][1], n: number) => {
    const runs = [...own, own.join(""), `${own.join("")}\u0302`, "\u0302", IOTA].filter(Boolean).map((marks) => marks.repeat(Math.ceil(n / marks.length)))
    const near = ["x", "", `${rest.slice(0, -1)}x`, `${rest}x`, `${rest}.example.cox`]
    return [
      ...runs.flatMap((run) => near.map((end) => `${base}${run}${end}`)),
      // The marks alone, the letter with one mark each time, and the letter that U+0345 is in upper case.
      ...runs, ...[...own, "\u0302"].map((mark) => `${base}${mark}`.repeat(n / 2)), `${"ι".repeat(n)}\u0302x`, `${base}\u0302${"Ι".repeat(n)}x`,
    ]
  }
  /** The least of a few runs, or the first below `enough`. */
  const ms = (run: () => void, enough = 0) => {
    let least = Infinity
    for (let i = 0; i < 3 && least > enough; i++) {
      const started = performance.now()
      run()
      least = Math.min(least, performance.now() - started)
    }
    return least
  }

  it.each(NAMES)("%s: is given up at once, and long runs take time in proportion", (_, letter) => {
    // Each step would take four times as long as the one before if every mark could be read in two ways. The first that is too slow ends the test, for a long run would never end.
    for (const n of [20, 22, 24, 26, 28, 40, 400]) for (const [kind, find] of Object.entries(finders(letter.name))) for (const text of texts(letter, n)) {
      expect(ms(() => find(text), 250), `${n} marks, ${kind}, ${escape(text.slice(0, 8))}…${escape(text.slice(-5))}`).toBeLessThan(250)
    }
    // Eight times the text: 64 times as long if it were quadratic, which is seconds.
    const long = texts(letter, 100_000)
    for (const [kind, find] of Object.entries(finders(letter.name))) for (const [i, short] of texts(letter, 12_500).entries()) {
      const limit = 24 * Math.max(ms(() => find(short), 10), 10)
      expect(ms(() => find(long[i]), limit), `${kind}, ${escape(short.slice(0, 8))}…${escape(short.slice(-5))}`).toBeLessThan(limit)
    }
  }, 60_000)

  it("only the iota is a mark and a letter where case doesn't count", () => {
    const both: string[] = []
    for (let n = 0; n < 0x110000; n++) {
      const c = String.fromCodePoint(n)
      if (/^\p{M}$/iu.test(c) && !/^\p{M}$/u.test(c)) both.push(c)
    }
    expect(both).toEqual(["\u0399", "\u03b9", "\u1fbe"])
    // So it isn't left out as one.
    expect(userFinder("anna")("a\u03b9nna anna\u200b")).toMatchObject([{ from: 6 }])
  })

  it("is still found with all of them", () => {
    for (const [, { name, base, own, rest }] of NAMES) for (const n of [1, 30, 5000]) for (const other of ["", "\u0302", IOTA]) {
      const text = `${base}${own.join("")}${other.repeat(n)}${own.join("").repeat(n)}${rest}`
      expect(userFinder(name)(`a ${text} b`), `${name} ${n} ${escape(other)}`).toMatchObject([{ from: 2, to: 2 + text.length }])
      expect(nameFinder(`${name}.example.com`)(`a ${text}.example.com b`), `${name} ${n} ${escape(other)}`).toMatchObject([{ from: 2, to: 14 + text.length }])
    }
  })
})

describe("a long hostile text", () => {
  const list = addressList(["192.0.2.10", "2001:db8::10"])
  const PARTS = ["%", "-", ".", "%25", "%2E", "%3A", "%-.", "a.", "a-", "-example.com", "example.com.", "my-example.com", "%2Eexample.com", "example.", "1%2E", "\\x2e", "\\", "_", "\x1b["]
  const run = (length: number) => {
    const started = performance.now()
    for (const part of PARTS) {
      const text = part.repeat(Math.ceil(length / part.length)) + "x"
      for (const name of [TWO, THREE]) nameFinder(name)(text)
      findMaskedV4(text, list)
      findMaskedV6(text, list)
    }
    return performance.now() - started
  }

  it("takes time in proportion to its length", () => {
    run(20_000) // warm up
    const short = Math.min(run(50_000), run(50_000))
    // Eight times the text: 64 times as long if it were quadratic. The rest is for a busy machine.
    expect(Math.min(run(400_000), run(400_000))).toBeLessThan(24 * short + 500)
  }, 60_000)
})
