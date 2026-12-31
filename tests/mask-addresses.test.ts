import { describe, expect, it } from "vitest"
import { buildMatcher, buildTextMatcher, findV4, findV6, type Identifiers } from "@/lib/purge/core"
import { addressList, findMaskedV4, findMaskedV6 } from "@/lib/server/mask-addresses"

// The forms in which a listed address is found for masking, and that a purge knows none of the
// new ones.

const IP = "192.0.2.10"
const IP6 = "2001:db8::10"
const list = addressList([IP, IP6, "198.51.100.0/24", "2001:db8:5::/48"])
/** The text with [the address meant] in place of each that was found. */
function seen(text: string, of = list) {
  let out = text
  for (const find of [findMaskedV6, findMaskedV4]) {
    for (const { from, to, ip } of find(out, of).reverse()) out = `${out.slice(0, from)}[${ip.replaceAll(".", "_").replaceAll(":", "~")}]${out.slice(to)}`
  }
  return out.replace(/\[[\w~]+\]/g, (m) => m.replaceAll("_", ".").replaceAll("~", ":"))
}

const DASHED = "192-0-2-10"
const REVERSED = "10.2.0.192"
const REVERSED_DASHED = "10-2-0-192"

describe("an IPv4 address on the list", () => {
  const FORMS = [IP, DASHED, REVERSED, REVERSED_DASHED, "192\\.0\\.2\\.10", "192[.]0[.]2[.]10"]

  it.each(FORMS)("%s, whatever is directly around it", (form) => {
    const X = `[${IP}]`
    // Real control characters, the escapes of them as text, letters, digits and underscores.
    for (const before of ["", " ", "\n", "\x00", "\x1b[31m", "\\x0a", "\\x00", "\\x31", "\\\\x0a", "\\n", "\\u0031", "\\u000a", "\\012", "%20", "%0A", "a", "Z", "_", "word_", "é", "1.", "v=", "http://", "ip-", "x1-"]) {
      for (const after of ["", " ", "\n", "\\x31", "\\n", "%20", "a", "_", "_8080", ":8080", "/a", ".", ".5", "."]) {
        expect(seen(`${before}${form}${after}`), JSON.stringify(before + form + after)).toBe(`${before}${X}${after}`)
      }
    }
  })

  it.each([
    [`1${IP}`, `1[${IP}]`],
    [`77${IP}`, `77[${IP}]`],
    [`${IP}80`, `[${IP}]80`],
    [`${IP}443`, `[${IP}]443`],
    [`1${DASHED}`, `1[${IP}]`],
    [`\\x311${IP}`, `\\x311[${IP}]`],
    [`\\0${IP}`, `\\0[${IP}]`],
    [`\\0${REVERSED}`, `\\[${IP}]`], // "010" is a way to write 10
    [`${IP}${IP}`, `[${IP}][${IP}]`],
    [`198.51.100.7${IP}`, `198.51.100.7[${IP}]`],
    [`word_${IP}_8080 word_${DASHED}_22`, `word_[${IP}]_8080 word_[${IP}]_22`],
    [`${REVERSED}.in-addr.arpa`, `[${IP}].in-addr.arpa`],
    [`host-${REVERSED_DASHED}.example.net`, `host-[${IP}].example.net`],
  ])("glued to digits, or twice: %s", (text, out) => {
    expect(seen(text, addressList([IP]))).toBe(out)
  })

  it.each([
    "192.0.2.100", "192.0.2.101", "192.0.2.1", "192.0.2.11", "192-0-2-100", "100.2.0.192", "1.2.0.192", "10.2.0.19", "10.0.2.192", "2.10.192.0", "192.0.210", "19.2.0.2.10",
    "192.0.20.10", "\\x0a192.0.2.100", "word_192.0.2.100_80", "110.2.0.192", "192 0 2 10",
  ])("leaves %s, which is another one", (text) => expect(seen(text)).toBe(text))

  it("as one number, directly beside another address and a dot", () => {
    for (const number of ["0xc000020a", "3221225994"]) {
      expect(seen(`x ${number}.198.51.100.7 y`)).toBe(`x [${IP}].[198.51.100.7] y`)
      expect(seen(`x 198.51.100.7.${number} y`)).toBe(`x [198.51.100.7].[${IP}] y`)
    }
    for (const text of ["0xc000020b.203.0.113.9", "3221225995.203.0.113.9"]) expect(seen(text), text).toBe(text)
  })

  it("is not taken for the end of another one, also behind an escape", () => {
    const short = addressList(["92.0.2.10", "2.0.2.10"])
    for (const text of [IP, `\\x31${IP}`, `%20${IP}`, `\\u0031${IP}`, `a${IP}`, `\\\\${IP}\\share`]) expect(seen(text, short), text).toBe(text)
    // Here the escape takes the digit: what follows is the listed one.
    expect(seen("\\xa192.0.2.10", addressList(["92.0.2.10"]))).toBe("\\xa1[92.0.2.10]")
  })
})

describe("a range on the list", () => {
  it.each([
    ["198.51.100.7", "[198.51.100.7]"],
    ["\\x31198.51.100.7", "\\x31[198.51.100.7]"],
    ["word_198-51-100-7_80", "word_[198.51.100.7]_80"],
    ["7.100.51.198.in-addr.arpa", "[198.51.100.7].in-addr.arpa"],
    ["\\x0a7.100.51.198.IN-ADDR.ARPA.", "\\x0a[198.51.100.7].IN-ADDR.ARPA."],
    ["7-100-51-198.in-addr.arpa", "[198.51.100.7].in-addr.arpa"],
    ["7\\.100\\.51\\.198\\.in-addr\\.arpa", "[198.51.100.7]\\.in-addr\\.arpa"],
  ])("%s", (text, out) => expect(seen(text)).toBe(out))

  it("reversed, up to 65,536 addresses", () => {
    for (const range of ["198.51.100.0/24", "198.51.0.0/16"]) for (const [text, out] of [["7.100.51.198", "[198.51.100.7]"], ["host-7-100-51-198.example.net", "host-[198.51.100.7].example.net"], ["7.100.51.198.in-addr.arpanet", "[198.51.100.7].in-addr.arpanet"]]) {
      expect(seen(text, addressList([range])), range).toBe(out)
    }
    for (const text of ["7.101.51.198", "7.101.51.198.in-addr.arpa", "7.100.51.1980"]) expect(seen(text), text).toBe(text)
  })
  it("reversed, of a larger one only before in-addr.arpa", () => {
    const wide = addressList(["198.50.0.0/15"])
    for (const text of ["7.100.51.198", "7-100-51-198.example.net", "7.100.51.198 in-addr.arpa", "7.100.51.198.in-addr.arpanet"]) expect(seen(text, wide), text).toBe(text)
    expect(seen("7.100.51.198.in-addr.arpa", wide)).toBe("[198.51.100.7].in-addr.arpa")
  })

  it("a time in the name of a file is no address with underscores", () => {
    const wide = addressList(["10.0.0.0/8", "100.64.0.0/10"])
    for (const text of ["log_2022-10-07_09-14-10.txt", "2026-10-07_09-14-10", "2026_10_07-09_14_10", "10_07-09_14"]) expect(seen(text, wide), text).toBe(text)
    for (const [text, out] of [["10_0_0_1", "[10.0.0.1]"], ["10-0-0-1", "[10.0.0.1]"], ["a_10-0-0-1_b", "a_[10.0.0.1]_b"], ["5_100-64-0-1", "5_[100.64.0.1]"], ["100-64.0-1", "[100.64.0.1]"]]) expect(seen(text, wide), text).toBe(out)
  })

  it("of one address counts as that address", () => {
    expect(seen(REVERSED, addressList([`${IP}/32`]))).toBe(`[${IP}]`)
  })
})

describe("an IPv6 address on the list", () => {
  it.each([
    [IP6, `[${IP6}]`],
    [`\\x0a${IP6}`, `\\x0a[${IP6}]`],
    [`\\x31${IP6}`, `\\x31[${IP6}]`],
    [`\n${IP6}`, `\n[${IP6}]`],
    [`word${IP6}`, `word[${IP6}]`],
    [`word_${IP6}_8080`, `word_[${IP6}]_8080`],
    [`1${IP6}`, `1[${IP6}]`],
    [`[${IP6}]:8080`, `[[${IP6}]]:8080`],
    [`${IP6}:8080`, `[${IP6}]:8080`],
    [`${IP6}.443 >`, `[${IP6}].443 >`],
    [`${IP6}\\x31`, `[${IP6}]\\x31`],
    ["2001:db8::10abcd", `[${IP6}]abcd`],
    ["dead2001:db8:5::7", "dead[2001:db8:5::7]"],
    // No address has a second "::".
    [`${IP6}::8080`, `[${IP6}]::8080`],
    [`${IP6}::face.example.com`, `[${IP6}]::face.example.com`],
    [`x ${IP6}::a::b y`, `x [${IP6}]::a::b y`],
    ["2001:db8:5::7::1", "[2001:db8:5::7]::1"],
  ])("%s", (text, out) => expect(seen(text)).toBe(out))

  it.each(["2001:db8::100", "2001:db8::1", "2001:db8::10a", "2001:db9::10", "2001:db8::11::10", "2001:db8::1::10", "12:30:45", "aa:bb:cc:dd:ee:ff", "std::vector", "::", ":::"])("leaves %s", (text) => {
    expect(seen(text)).toBe(text)
  })
})

describe("a listed range that starts with one group, directly before a listed address", () => {
  const RANGES = ["fe80::/64", "fe80::/10", "fd00::/8"]
  const VALUES = [IP6, "2001:db8:5:1::7", "2001:db8:5::7", "2001:db8:5:1:2:3:4:7", "2001:db8:5::192.0.2.10"]

  it("both have one mask, which stands for the address behind", () => {
    const of = addressList([IP6, "2001:db8:5::/48", "fe80::/64"])
    expect(seen("fe80::2001:db8::10", of)).toBe(`[${IP6}]`)
    expect(seen("fe80::2001:db8:5:1::7", of)).toBe("[2001:db8:5:1::7]")
    expect(seen("x fe80::1::2001:db8::10::8080 y", of)).toMatch(/^x \[fe80::1\]::\[2001:db8::10\]::8080 y$/)
  })

  it.each(RANGES)("%s: nothing of the address stays, with one and several ::", (range) => {
    const of = addressList([IP6, "2001:db8:5::/48", IP, range])
    const first = range.slice(0, 4)
    const left: string[] = []
    for (const value of VALUES) for (const middle of ["::", ":", "::1::", "::1:", "::a::b::", "::1:2:3::", ":1::2:3:", "::1::2::3::"]) for (const [before, after] of [["", ""], ["x ", " y"], ["[", "]:80"], ["v=", "::80"], ["", "::face"], ["word_", "_8080"]]) {
      const text = `${before}${first}${middle}${value}${after}`
      const at = before.length + first.length + middle.length
      // Both ways to find them: by the whole run, and by the edges that decoded text has.
      for (const edge of [undefined, (i: number) => i === 0 || i === before.length || i === at || i === at + value.length || i === text.length]) {
        const found = findMaskedV6(text, of, edge)
        const open = [...value].filter((c, i) => c !== ":" && !found.some(({ from, to }) => from <= at + i && at + i < to))
        if (open.length) left.push(`${text}${edge ? " (edges)" : ""}: ${open.join("")}`)
        for (const [i, { from }] of found.entries()) if (i && from < found[i - 1].to) left.push(`${text}: overlap`)
      }
    }
    expect(left).toEqual([])
  })
})

it("takes no longer for a long text, also with a listed range in it over and over", () => {
  const of = addressList([IP6, "fe80::/64"])
  const started = performance.now()
  // Only the search: to put each of what it finds into the text, as seen() does, takes much longer.
  for (const part of ["1", "a", ":", ".", "1.", "1-1", "a:", "::1", "a::", "\\x31", "fe80::", "fe80::1::", "fe80:1:"]) {
    const text = part.repeat(Math.ceil(200_000 / part.length)) + "x"
    for (const find of [findMaskedV6, findMaskedV4]) find(text, of)
  }
  expect(performance.now() - started).toBeLessThan(5_000)
})

it("nor where one can start and end at every place, and with many ranges on the list", () => {
  const of = addressList([IP6, "fe80::/64", ...Array.from({ length: 300 }, (_, i) => `2001:db8:${(i + 16).toString(16)}::/48`)])
  const time = (text: string) => {
    let least = Infinity
    for (let i = 0; i < 3; i++) {
      const from = performance.now()
      findMaskedV6(text, of, () => true)
      least = Math.min(least, performance.now() - from)
    }
    return least
  }
  for (const part of ["a", ":", "a:", "::1", "a::", "1:2:3:", "fe80::", "fe80::1::", "fe80:1:", "2001:db8:", "2001:db8:20:", "2001:db8:20::", "2001:db8:20:1:2:3:4:7:"]) {
    const text = (n: number) => `${part.repeat(Math.ceil(n / part.length))}x`
    time(text(12_500))
    // Eight times the length. A search that takes the square of it needs 64 times as long.
    expect(time(text(100_000)), part).toBeLessThan(Math.max(time(text(12_500)), 2) * 24)
  }
}, 60_000)

describe("a purge", () => {
  const ids: Identifiers = { ips: [IP, IP6, "198.51.100.0/24"], usernames: [], userAgents: [], strings: [] }
  const text = buildTextMatcher(ids)
  const events = buildMatcher(ids)

  it("finds the forms it always did", () => {
    for (const t of [IP, DASHED, "192\\.0\\.2\\.10", "192[.]0[.]2[.]10", `a${IP}_80`, "\\x0a192.0.2.10", IP6, `[${IP6}]:80`, "198-51-100-7"]) expect(text.match(t), t).toBe(true)
    expect(findV4(`x ${IP} y ${DASHED}`, (ip) => ip === IP)).toEqual([{ from: 2, to: 12, ip: IP }, { from: 15, to: 25, ip: IP }])
    expect(findV6(`x [${IP6}]:80`, (ip) => ip === IP6)).toEqual([{ from: 3, to: 15, ip: IP6 }])
  })

  it("selects nothing by the forms that are only masked", () => {
    for (const t of [REVERSED, REVERSED_DASHED, `${REVERSED}.in-addr.arpa`, "7.100.51.198.in-addr.arpa", `1${IP}`, `\\x31${IP}`, `${IP}80`, `\\x0a${IP6}`, "2001:db8::10abcd"]) {
      expect(seen(t), t).not.toBe(t)
      expect(text.match(t), t).toBe(false)
      expect(text.replace(t), t).toBe(t)
      expect(events.match({ SourceIp: "203.0.113.5", RemoteAddr: t, Command: t }), t).toEqual([])
    }
  })
})
