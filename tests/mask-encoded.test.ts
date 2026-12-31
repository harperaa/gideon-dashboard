import { createHash } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { buildMatcher, buildTextMatcher, type Identifiers } from "@/lib/purge/core"
import { userFinder } from "@/lib/server/mask-names"
import type { Own } from "./always-mask-fixture"
import { BASE64, CODED, ESCAPED_IN_BASE64, GLUED, headers, PLAIN, USER } from "./encoded-values"
import { LISTS, startMasked } from "./mask-checks"

// Listed values whose own letters and digits are encoded, one by one or in base64, and all
// the text that looks alike and has none.

let own: Own
let lib: typeof import("@/lib/server/always-mask")
beforeAll(async () => {
  own = await startMasked([], LISTS.ips)
  lib = await import("@/lib/server/always-mask")
})
afterAll(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
/** The text as a person sees it. What it stands for is still the same text. */
function shown(text: string): string {
  const out = lib.maskOut(text)
  expect(lib.resolveText(out)).toBe(text)
  return plainMasks(out)
}
const kinds = Object.entries(PLAIN)
const MASK = "(?:\\*{3}\\.\\*{3}\\.\\*{3}\\.\\d+|\\*{4}:…:\\w+|\\*{4}\\.com|…\\w+)"

describe.each(kinds)("%s", (_, value) => {
  it.each(Object.entries(CODED))("with its characters as %s", (_, write) => {
    const v = write(value)
    for (const [before, after] of [["", ""], ["a=", "&b=1"], ["http%3A%2F%2F", "%2Fa"], ["[Key: X-From, values: ", "],"], ['{"a":"', '"}'], ["%5Cn", "%20x"]]) {
      expect(shown(before + v + after), before + v + after).toMatch(new RegExp(`^${before.replace(/[[\]{}?^$.*+()|\\]/g, "\\$&")}${MASK}${after.replace(/[[\]{}?^$.*+()|\\]/g, "\\$&")}$`))
    }
  })

  it.each(Object.entries(BASE64))("in base64: %s", (name, write) => {
    const v = write(value)
    // Of other data, a part before or after a "/" that says nothing can stay.
    // Of several lines, those without a part of the value stay.
    const whole = name === "binary around it" ? "[\\w/]*\\*\\*\\*[\\w/=]*" : name === "in lines" ? "\\*{3}\\n\\*{3}\\n(?:eX|l5)[\\w=]+" : "\\*\\*\\*"
    for (const [after, end] of [["", ""], ["&b=1", "&b=1"], [" x", " x"], ['"}', '"\\}'], ["],", "\\],"]]) expect(shown(`a=${v}${after}`), v).toMatch(new RegExp(`^a=${whole}${end}$`))
    // For lines, see mask-wrapped-base64.test.ts.
    if (v.length < 20 || name === "binary around it" || name === "in lines") return
    for (const before of GLUED) {
      const text = shown(`a=${before}${v}&b=1`)
      expect(text, before + v).toMatch(/\*\*\*&b=1$/)
      expect(text, before + v).not.toContain(v.slice(-12))
    }
  })

  it("in what browsers and tools send", () => {
    for (const h of headers(value)) {
      expect(shown(h), h).toMatch(/^(?:Basic \*\*\*|Bearer \w+\.\*\*\*\.|powershell -EncodedCommand \*\*\*)$/)
      expect(shown(`[Key: Authorization, values: ${h}],[Key: Accept, values: text/html],`)).toMatch(/\*\*\*\.?\],\[Key: Accept, values: text\/html\],$/)
    }
  })
})

it("in an escaped form within base64", () => {
  for (const v of ESCAPED_IN_BASE64) expect(shown(`a=${v}&b=1`), Buffer.from(v, "base64").toString()).toBe("a=***&b=1")
})

it("base64 of only letters and digits, as the name of a field", () => {
  for (const v of Object.values(PLAIN)) {
    // Padded with letters until it needs no "=".
    const key = Buffer.from(`${v}:${"x".repeat(3 - ((v.length + 1) % 3))}`).toString("base64")
    expect(key).not.toContain("=")
    const [shownKey] = Object.keys(lib.maskOut({ [key]: "1" }))
    expect(plainMasks(shownKey), v).toBe("***")
  }
  expect(lib.maskOut({ [USER]: "1", SessionIdentifier: "2" })).toEqual({ [USER]: "1", SessionIdentifier: "2" })
})

it("a username directly after an escape", () => {
  for (const before of ["%2F", "%3D", "%20", "%252F", "\\n", "\\x0a", "%5Cn", "&#47;"]) expect(shown(`a=${before}${USER}&b=1`), before).toBe(`a=${before}…yops&b=1`)
  // Within a longer word only one of eight or more characters counts.
  for (const [before, after] of [["2F", ""], ["not", ""], ["", "2"], ["%2Fx", ""]]) {
    expect(shown(before + USER + after)).toBe(`${before}…yops${after}`)
    expect(userFinder("casey")(`${before}casey${after}`), before + after).toEqual([])
  }
  for (const before of ["%2F", "\\n", "\\x0a", "&#47;"]) expect(userFinder("casey")(`${before}casey`), before).toHaveLength(1)
})

describe("stays as it is", () => {
  const b64 = (v: string) => Buffer.from(v).toString("base64")
  const same = (text: string) => expect(lib.maskOut(text), text).toBe(text)

  it("another value, encoded in the same ways", () => {
    for (const v of ["192.0.2.100", "192.0.2.1", "198.51.100.63", "203.0.113.10", "2001:db8:1234:5678::11", "nothost.example.com", "host.example.org", "example.com", "caseyop", "caseyopz", "aseyops", "somebody"]) {
      for (const [name, write] of Object.entries({ ...CODED, ...BASE64 })) expect(lib.maskOut(`a=${write(v)}&b=1`), `${name}: ${v}`).toBe(`a=${write(v)}&b=1`)
      for (const h of headers(v)) same(h)
    }
  })
  it("hashes, IDs, keys and other data", () => {
    for (let i = 0; i < 3000; i++) {
      const hash = createHash("sha512").update(String(i)).digest()
      const hex = hash.toString("hex")
      for (const text of [
        hex.slice(0, 32), `sha256:${hex.slice(0, 64)}`, `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`, hash.toString("base64"), hash.toString("base64url"),
        `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${hash.subarray(0, 32).toString("base64")}`, `bait-aws-backup-${hex.slice(0, 10)}`, encodeURIComponent(hash.toString("latin1")),
      ]) same(text)
    }
  })
  it("ordinary text", () => {
    for (const text of [
      "/wp-content/plugins/example-plugin/readme.txt", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)", "internationalization_and_localization", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "////////////////",
      b64("the quick brown fox jumps over the lazy dog"), `Basic ${b64("admin:example")}`, "id%3D%31%32%33", "\\x31\\x32\\x33", "&#49;&#50;", "%E4%BD%A0%E5%A5%BD", "caf%C3%A9", "%FF%FE%31", "\\u4f60\\u597d", "100%", "%zz%3", "&#99999999;", "&#0;",
    ]) same(text)
  })
})

it("masks a value with letters beyond ASCII", async () => {
  const { codedFinder, findBase64 } = await import("@/lib/server/mask-encoded")
  const { findForMasking } = await import("@/lib/purge/hidden-chars")
  const find = (text: string) => [...text.matchAll(/josé/g)].map((m) => ({ from: m.index, to: m.index + 4, ip: "x" }))
  for (const v of ["jos%C3%A9", "%6Aos%c3%a9", "jos%25C3%25A9", "jos\\u00e9", "jos\\xe9", "jos&#233;"]) expect(codedFinder([{ find, inForms: findForMasking }], 20)(`你=${v}&`), v).toEqual([{ from: 2, to: 2 + v.length, ip: "x" }])
  expect(findBase64(b64Of("an josé: 1"), find, "x")).toHaveLength(1)
})
const b64Of = (v: string) => Buffer.from(v).toString("base64")

it("changes nothing about what a purge selects", () => {
  const ids: Identifiers = { ips: [PLAIN.IPv4, PLAIN.IPv6], usernames: [USER], userAgents: [], strings: [] }
  for (const [, value] of kinds) for (const write of [...Object.values(CODED).slice(0, 4), ...Object.values(BASE64)]) {
    const text = `a=${write(value)}`
    expect(buildTextMatcher(ids).match(text), text).toBe(false)
    expect(buildMatcher(ids).match({ SourceIp: "203.0.113.5", Body: text, RequestURI: text }), text).toEqual([])
  }
})

describe("a long hostile text", () => {
  const b64 = (v: string) => Buffer.from(v).toString("base64")
  const PARTS = [
    "%31", "%", "%25", "%2531", "\\x31", "\\", "\\\\\\\\x", "&#49;", "&#", "&amp;#", "%C3", "%C3%A9", "%5C%78%33%31", "A", "AAAA/", "/", "%2F", "%2Fa", "%25252f", "YWFh", "YWFh/", "YWFh\n", `${"YWFh".repeat(19)}\n`, b64(b64("aaaaaaaaaaaa")), b64(b64(b64("aaaaaaaaaaaaaaaaaa"))),
    b64("192.0.2.10 \x01"), `${b64("192.0.2.10 \x01")}/`, b64(PLAIN["host name"]), CODED["%31"]("192.0.2.10 "), "%31%39%32", b64("%31%39%32"), "caseyops ", `${"a".repeat(59)}\n`,
  ]
  const run = (length: number) => {
    const started = performance.now()
    for (const part of PARTS) lib.maskOut(part.repeat(Math.ceil(length / part.length)))
    return performance.now() - started
  }
  it("takes time in proportion to its length", () => {
    run(10_000) // warm up
    const short = Math.min(run(20_000), run(20_000))
    // Eight times the text, as in mask-names.test.ts.
    expect(Math.min(run(160_000), run(160_000))).toBeLessThan(24 * short + 500)
  }, 120_000)
})
