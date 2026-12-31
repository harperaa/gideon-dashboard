import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"
import { mixes, oddTexts, PIECES, repeated } from "./mixed-texts"

// A text with many parts that can each be read in more than one way is only searched up to a
// limit. What wasn't searched is masked then, and the mask still stands for what was there.

const LISTS = { ips: ["203.0.113.9", "192.0.2.10", "198.51.100.0/24", "2001:db8::10", "2001:db8:5::/48"], hostnames: ["host.example.com", "face.example.com", "nasbox"], usernames: ["caseyops", "casey", "bob"] }

let own: Own
let lib: typeof import("@/lib/server/always-mask")
const list = (lists: object) => fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(lists))
beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  list(LISTS)
  lib = await import("@/lib/server/always-mask")
})
afterAll(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
/** The text as it is seen. What it stands for is still the same. */
function seen(text: string): string {
  const out = lib.maskOut(text)
  expect(lib.resolveText(out)).toBe(text)
  expect(lib.maskOut(text)).toBe(out)
  return plainMasks(out)
}
/** Whether not all of it is searched: then the last word has another mask than its own. */
const isAbove = (text: string) => seen(`${text} caseyop%73`).endsWith(" ***")

describe("a text above the limit", () => {
  it("has a mask for every word with a code, and no other", () => {
    let count = 0
    for (const length of [250, 1000, 8000]) for (const text of mixes(length, 24, length)) {
      const out = seen(`plain words first ${text} caseyop%73 203.0.113.%39 ${String.raw`\x63aseyops`} plain words last`)
      expect(out).toMatch(/^plain words first /)
      // The first of them can go on from the text.
      expect(out).toMatch(/(?:…yops \*{3}\.\*{3}\.\*{3}\.9 …yops|\*{3} \*{3} \*{3}) plain words last$/)
      if (out.endsWith("*** *** *** plain words last")) count++
    }
    expect(count).toBeGreaterThan(5)
    expect(count).toBeLessThan(72)
  }, 60_000)
  it("the same within base64, of which nothing is shown then", () => {
    const text = mixes(8000, 24, 6000).find(isAbove)!
    expect(seen(`run ${Buffer.from(text).toString("base64")} now`)).toBe("run *** now")
  }, 60_000)
  it("is masked from there on when a value on the list has a blank in it", () => {
    const text = mixes(8000, 24, 6000).find(isAbove)!
    const file = path.join(own.dir, "own.purge.yaml")
    const before = fs.readFileSync(file)
    try {
      fs.writeFileSync(file, "strings:\n  - made up words\n")
      expect(seen(`x ${text} made u%70 words`)).toMatch(/\*{3}$/)
      expect(seen(`x ${text} made u%70 words`)).not.toMatch(/made|u%70|words/)
      expect(seen("x made u%70 words y")).toBe("x …ords y")
    } finally {
      fs.writeFileSync(file, before)
    }
  }, 60_000)
})

it("odd texts stay below the limit", () => {
  for (const text of [...oddTexts(1, 4000), ...PIECES.flatMap((p) => [p, repeated(p, 500), repeated(p, 8000)])]) expect(isAbove(text), text).toBe(false)
}, 120_000)

it("a word that ends in a character which can't be in a reference", () => {
  for (const text of ["caseyop%73\0", "203.0.113.9\0 x", "\0caseyops\0\0"]) expect(seen(text)).toMatch(/\*|…/)
})

describe("two listed values with only an encoded character between them that doesn't show", () => {
  it.each([
    ["100.64.0.1\\0203.0.113.9", "9"], ["100.64.0.1\\2001:db8:5::1", "1"], ["2001:db8:5::1\\00caseyops", "ps"], ["2001:db8:5::1=\ncaseyops", "ps"], ["2001:db8:5::7\\02bob192.0.2.10", "10"],
  ])("%j", (text, end) => {
    for (const [before, after] of [["", ""], ["a ", " b"], ["ip=", "&c=1"]]) {
      const out = seen(before + text + after)
      expect(out.startsWith(before) && out.endsWith(end + after), out).toBe(true)
      expect(out.slice(before.length)).not.toMatch(/100\.64|203\.0|2001|db8|case|bob|192\.0/)
    }
  })
})

it("a value in parts, with a colour in one encoded character and something else in another", () => {
  for (const text of ["%2\u001b[31mcaseyop%7\u200b3", "%2\u001b[0mhost.exampl%6\u200b5.com", "x\u001b[1mcaseyop%7\u200b3"]) expect(seen(text), text).not.toMatch(/case|host/)
})

describe("a value where one character is nothing, and an encoded one keeps it apart from what is before it", () => {
  // Also with so much else in the text that a search which reads only the first forms in full would be over.
  const more = String.raw`%31\x32&#51;%2534 `.repeat(40)
  it.each([
    ["9\\002001:=\nd\u0001b8::10\\x1100", /2001|b8::/], ["\\0202\\0001:db8::10%0caseyop", /db8/], ["2\\x30200=\n1%00:db8::10&#8203case", /db8/], ["%2\\142ob%2", /142ob/],
    ["2\\33203.0.1\\013.9", /203\.0/], ["1\u001b[31m\\x119&#8203;8.51.10\\x000.2", /8;8\.51/], ["100\u3164.64.0.1%5Cx0192.0.2.\\0610", /0192\.0\.2/],
    ["\u001b[31m\u00012001:db8:5::7\\x00x20&shy;01:db=\n8::10%31%5C01%300\\x2e64.0.1\u3164=012001:db8::10/", /01:db/],
  ])("%j", (text, left) => {
    for (const before of ["", more, `\u200b${more}`]) expect(seen(before + text), before).not.toMatch(left)
  })
})

it("base64 of a name with a character in it that doesn't show, as the last word of a line", () => {
  const name = Buffer.from("bo\u200bb").toString("base64")
  for (const before of ["", "x", "xx", "xxx"]) for (const next of ["plainwords", "////////"]) expect(seen(`${before}${name}\n${next}`)).toBe(`***\n${next}`)
})

describe("a value with only a character beside it that doesn't show", () => {
  const between = ["\u001b[31m", "\u200b", "\u3164", "\u0001", "\u00ad"]
  const values = ["face.example.com", "203.0.113.9", "2001:db8::10", "caseyops", "face.exa\u200bmple.com", "203.0.\u3164113.9", "2001:db8:\u00015::7", "case\u200byops", "face.ex%61mple.com", "case%79ops", "casey&#8203;ops", "203.0.%3113.9"]
  const readable = /face|exa|mple|203|113|2001|db8|::|case|MTAw/
  it("and base64 of another one behind that", () => {
    for (const char of between) for (const value of values) for (const pad of ["", "=="]) {
      const text = `x ${value}${char}MTAwLjY0LjAuMQ${pad} y`
      const out = seen(text)
      expect(out, JSON.stringify(text)).toMatch(/^x .* y$/)
      expect(out, JSON.stringify(text)).not.toMatch(readable)
    }
  })
  it("and base64 of a longer text with one behind that", () => {
    for (const char of between) for (const value of values) for (const said of ["x=1 100.64.0.1 y", "hello bob, bye", "id: 2001:db8:5::1"]) {
      const text = `x ${value}${char}${Buffer.from(said).toString("base64")} y`
      expect(seen(text), JSON.stringify(text)).not.toMatch(/face|exa|mple|203|113|2001|db8|::|case|eD0x|aGVs|aWQ6/)
    }
  })
  it("and base64 of another one in front of that", () => {
    for (const char of between) for (const value of values) for (const pad of ["", "=="]) {
      const text = `x MTAwLjY0LjAuMQ${pad}${char}${value} y`
      expect(seen(text), JSON.stringify(text)).not.toMatch(/face|exa|mple|203|2001|db8::|case|MTAw/)
    }
  })
  it("and nothing between it and the base64, but such a character in it", () => {
    for (const text of ["ca\u0001seyMTAwLjY0LjAuMQ==", "n\u200basboxMTAwLjY0LjAuMQ=="]) expect(seen(`x ${text} y`), text).toBe("x *** y")
  })
  it("and another one behind that, with such a character in it", () => {
    for (const char of between) for (const a of values) for (const b of values) {
      const text = `x ${a}${char}${b} y`
      expect(seen(text), JSON.stringify(text)).not.toMatch(/face|exa|mple|203|2001|db8|case/)
    }
  })
})

it("an address behind what only looks like the start of a zone", () => {
  for (const before of ["b%0x", "a%x", "%0x", "x%s"]) expect(seen(`${before}2001:db8::10 x`)).toBe(`${before}****:…:10 x`)
  expect(seen("2001:db8:5::7%eth0 x")).toBe("****:…:7 x")
})

it("an address with another one directly behind it", () => {
  expect(seen("192.0.2.1002001:db8::10")).toBe("***.***.***.100****:…:10")
  expect(seen("192.0.2.100 2001:db8::10")).toBe("192.0.2.100 ****:…:10")
})
