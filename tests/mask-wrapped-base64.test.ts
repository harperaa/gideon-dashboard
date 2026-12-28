import { createHash } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { hasRef, plainMasks } from "@/lib/mask-ref"
import { buildTextMatcher } from "@/lib/purge/core"
import type { Own } from "./always-mask-fixture"
import { GLUED } from "./encoded-values"
import { LISTS, startMasked, USER, V4, V6 } from "./mask-checks"
import { b64, BREAKS, readable, script, VALUES, wrap } from "./wrapped-base64"

// Base64 in lines: of any length, with the break written in any way, and a listed value on one
// line or on several.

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
/** The text as a person sees it. What it stands for is still the same text, and masking it again changes nothing. */
function shown(text: string): string {
  const out = lib.maskOut(text)
  expect(lib.resolveText(out)).toBe(text)
  expect(lib.maskOut(out)).toBe(out)
  return plainMasks(out)
}

const WIDTHS = [76, 64, 60, 59, 57, 20, 4]
const kinds = Object.entries(VALUES)
/** Every place that a value can have in a line. */
const shifts = (width: number) => Array.from({ length: Math.max(width, 12) }, (_, i) => i)

describe.each(Object.entries(BREAKS))("lines that end with %s", (_, br) => {
  it.each(WIDTHS)("of %i characters: nothing of the value can be read, at any place of a line", (width) => {
    const leaks: string[] = []
    const all: [v: string, command: string, out: string][] = []
    for (const [kind, v] of kinds) {
      for (const shift of shifts(width)) {
        const text = wrap(b64(script(v, shift)), width, br)
        // In turn, but so that each has the value at every place in a group of three bytes.
        const command = [`echo '${text}' | base64 -d`, `cat <<EOF > /tmp/x.b64${br}${text}${br}EOF`, `data=${text}&x=1`][(shift + Math.floor(shift / 3)) % 3]
        const out = shown(command)
        const part = readable(out, v)
        if (part) leaks.push(`${kind}, moved by ${shift}: ${part}`)
        all.push([v, command, out])
      }
    }
    expect(leaks).toEqual([])
    // The breaks stay, and so do the lines that have nothing of it.
    for (const [v, command, out] of all) {
      const [lines, before] = [out.split(br), command.split(br)]
      expect(lines).toHaveLength(before.length)
      const masked = lines.filter((l, i) => l !== before[i])
      expect(masked.length).toBeGreaterThan(0)
      expect(masked.length).toBeLessThanOrEqual(Math.ceil((v.length * 4) / 3 / width) + 2)
    }
  }, 120_000)
})

it("the check itself finds the value in each of these", () => {
  for (const br of Object.values(BREAKS)) for (const width of WIDTHS) for (const [, v] of kinds) expect(readable(wrap(b64(script(v, 5)), width, br), v)).toBe(v)
})

describe("what stands around breaks", () => {
  const AROUND: Record<string, string> = {
    "spaces before": "  \n", "spaces after": "\n    ", tabs: "\t\n\t", "the prompt of a shell": "\n> ", "a prompt without a space": "\r\n>", "empty lines": "\n\n\n", "\\x0a": "\\x0a", "\\u000a": "\\u000a", "%250A": "%250A", "%5Cn": "%5Cn", "&#10;": "&#10;",
    "&#x0A;": "&#x0A;", "a backslash and a break": " \\\n", "\\n and a break": "\\n\n", "four backslashes and n": "\\\\\\\\n",
  }
  it.each(Object.entries(AROUND))("%s", (_, br) => {
    for (const [, v] of kinds) for (const width of [76, 20]) for (const shift of shifts(20)) expect(readable(shown(`echo '${wrap(b64(script(v, shift)), width, br)}'`), v)).toBe("")
  }, 60_000)

  it.each(GLUED.filter(Boolean))("%s directly before it", (before) => {
    for (const [, v] of kinds) for (const br of ["\n", "\\n"]) for (const shift of shifts(20)) expect(readable(shown(`a=${before}${wrap(b64(script(v, shift)), 20, br)}`), v)).toBe("")
  }, 60_000)

  it("words on the lines before and after it, with the value at its very start or end", () => {
    for (const [, v] of kinds) {
      for (const shift of shifts(12)) {
        for (const text of [`${"#".repeat(shift)} ${v}`, `${v} ${"#".repeat(shift)}`]) {
          for (const encoded of [b64(text), b64(text).replace(/=+$/, "")]) {
            for (const word of ["EOF", "eof", "done", "x", "script", "/tmp/a/b"]) {
              const command = `cat <<${word}\n${word}\n${wrap(encoded, 8, "\n")}\n${word}\n`
              expect(readable(shown(command), v), command).toBe("")
            }
          }
        }
      }
    }
  }, 60_000)
})

describe("other forms in lines", () => {
  const url = (s: string) => s.replaceAll("+", "-").replaceAll("/", "_")
  const FORMS: Record<string, (v: string, shift: number, br: string) => string> = {
    "URL-safe": (v, n, br) => wrap(url(b64(`>>>???${script(v, n)}`)), 20, br),
    "with %2B and %2F": (v, n, br) => wrap(b64(`>>>???${script(v, n)}`), 20, "|").replaceAll("+", "%2B").replaceAll("/", "%2F").replaceAll("|", br),
    "UTF-16LE": (v, n, br) => wrap(Buffer.from(`${"#".repeat(n)} ping ${v} `, "utf16le").toString("base64"), 20, br),
    "letters beyond ASCII beside it": (v, n, br) => wrap(b64(`${"é你".repeat(n)} ${v} où`), 20, br),
    "other bytes around it": (v, n, br) => wrap(b64(Buffer.concat([Buffer.from([1, 255, 254, 200, ...Array<number>(n).fill(255)]), Buffer.from(` ${v} `), Buffer.from([255, 0, 1, 2])])), 20, br),
    "encoded in it": (v, n, br) => wrap(b64(`${"#".repeat(n)} a=${[...v].map((c) => `%${c.charCodeAt(0).toString(16)}`).join("")} `), 20, br),
    "lines within lines": (v, n, br) => wrap(b64(`echo '${wrap(b64(script(v, n)), 20, "\n")}'\n`), 76, br),
  }
  it.each(Object.entries(FORMS))("%s", (name, write) => {
    for (const [, v] of kinds) {
      for (const br of ["\n", "\\r\\n"]) {
        for (const shift of shifts(12)) {
          const out = shown(`echo '${write(v, shift, br)}'`)
          expect(out).toContain("***")
          const joined = out.replaceAll(br, "").replaceAll("%2B", "+").replaceAll("%2F", "/")
          const said = [...joined.matchAll(/[\w+/-]{4,}/g)].flatMap(([run]) => [0, 1, 2, 3].map((n) => Buffer.from(run.slice(n), "base64").toString("latin1").replaceAll("\0", ""))).join("\0")
          expect(readable(said, v), name).toBe("")
          expect(readable(decodeURIComponent(said.replace(/%(?![2-7][\da-f])/g, "")), v), name).toBe("")
        }
      }
    }
  }, 60_000)

  it("two values, each on its own lines", () => {
    const out = shown(wrap(b64(`${script(V4, 1)}${script(V6, 2)}`), 20, "\n"))
    expect(out.match(/\*{3}/g)!.length).toBeGreaterThan(3)
    for (const v of [V4, V6]) expect(readable(out, v)).toBe("")
  })

  it("a single line after an escaped break stays masked as before", () => {
    for (const [, v] of kinds) for (const br of ["\\n", "\\r\\n", "%0A"]) expect(shown(`a${br}${b64(`x=${v}`)}`)).toBe(`a${br}***`)
  })
})

describe("stays as it is", () => {
  const hash = (i: number) => createHash("sha256").update(String(i)).digest()
  const list = (n: number, of: (i: number) => string) => Array.from({ length: n }, (_, i) => of(i))
  const WORDS = "admin password root example letmein dragon monkey service backup oracle postgres ubuntu welcome hunter test guest qwerty master shadow login".split(" ")
  const LISTS_OF: Record<string, string[]> = {
    words: list(400, (i) => WORDS[(i * 7) % WORDS.length] + (i % 3 ? "" : i)),
    paths: list(300, (i) => `/usr/lib/${WORDS[i % 20]}/${WORDS[(i * 3) % 20]}-${i}`),
    "file names": list(300, (i) => `${WORDS[i % 20]}_${i}.tar.gz`),
    hashes: list(300, (i) => hash(i).toString("hex")),
    "base64 hashes": list(300, (i) => hash(i).toString("base64")),
    IDs: list(300, (i) => hash(i).toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, "$1-$2-$3-$4-$5")),
    "session IDs": list(300, (i) => hash(i).toString("base64url").slice(0, 20)),
    "output of ls": list(200, (i) => `-rw-r--r-- 1 root root ${i * 37} Jan  1 00:00 ${WORDS[i % 20]}`),
    "output of ps": list(200, (i) => `root ${i} 0.0 0.1 ${i * 11} ? Ss 00:00 /usr/sbin/${WORDS[i % 20]} -D`),
    "base64 of other texts": wrap(b64(script("203.0.113.99", 3)), 76, "\n").split("\n"),
  }
  it.each(Object.entries(LISTS_OF))("%s, one on each line, with a listed value elsewhere", (_, lines) => {
    for (const br of ["\n", "\r\n", "\\n", "%0A"]) {
      const text = lines.join(br)
      expect(lib.maskOut(text)).toBe(text)
      for (const at of [0, 7, lines.length]) {
        const mixed = [...lines.slice(0, at), `ping ${V4}`, b64(`ping ${V4}`), ...lines.slice(at)].join(br)
        const out = lib.maskOut(mixed)
        expect(lib.resolveText(out)).toBe(mixed)
        expect(plainMasks(out).split(br)).toEqual([...lines.slice(0, at), "ping ***.***.***.10", "***", ...lines.slice(at)])
      }
    }
  })
  it("another value in lines", () => {
    for (const v of ["203.0.113.10", "192.0.2.77", "host.example.org", "somebody"]) {
      for (const shift of shifts(20)) {
        const text = wrap(b64(`${"#".repeat(shift)} IP=${v}\n`), 20, "\n")
        expect(lib.maskOut(text), text).toBe(text)
      }
    }
  })
})

describe("shortened within the lines", () => {
  it.each([["LF", 20], ["\\n", 20], ["%0A", 76], ["CRLF", 76]] as const)("%s after %i characters: no part of the value is kept, wherever it is cut", (br, width) => {
    for (const [, v] of kinds) {
      const text = `echo '${wrap(b64(script(v, 4)), width, BREAKS[br])}'`
      const at = Math.floor(text.length / 2)
      for (let max = at - 140; max < at + 140; max++) {
        const kept = lib.cutText(text, max)!
        expect(text.startsWith(kept)).toBe(true)
        expect(readable(shown(kept), v), `cutText ${max}`).toBe("")
        // As an older version saved it.
        expect(readable(lib.maskOut(lib.wholeWords(text.slice(0, max), max)), v), `wholeWords ${max}`).toBe("")
      }
    }
  }, 60_000)
})

it("a credential, a pair in the notebook, and the segments of a highlight", async () => {
  const { segmentsOf } = await import("@/lib/server/notebook/marks")
  for (const [, v] of kinds) {
    for (const br of ["\n", "\r\n", "\\n"]) {
      const password = wrap(b64(script(v, 3)), 20, br)
      const pair = `credential:${JSON.stringify(["root", password])}`
      const out = shown(pair)
      expect(out).toContain("***")
      const [, second] = JSON.parse(out.slice("credential:".length)) as string[]
      expect(readable(second, v)).toBe("")
      const segments = segmentsOf(password, lib.maskOut(password))!
      expect(segments.filter((s) => s.mask).length).toBeGreaterThan(1)
      for (const s of segments.filter((s) => s.mask)) expect(password.slice(s.start, s.end)).toMatch(/^[\w+/]+=*$/)
    }
  }
})

it("changes nothing about what a purge selects", () => {
  const matcher = buildTextMatcher({ ips: [V4, V6], usernames: [USER], userAgents: [], strings: [] })
  for (const [, v] of kinds) for (const br of Object.values(BREAKS)) expect(matcher.match(wrap(b64(script(v, 1)), 20, br))).toBe(false)
})

describe("a long hostile text", () => {
  const SECRET = b64(`${V4} `)
  const PARTS = [
    `${SECRET}\n${SECRET}\nYWFh\n${SECRET.slice(4)}YWFhYWFh\n${SECRET.slice(4)}YWFhYWFh\nYW\n`,
    "a\n", "abcd\n", "YWFh\n", "YWFh\\n", "YWFh%0A", "YWFh\r\n> ", "YWFh\n\\n%0A", "\n", "\\n", "\\", "\\\\\\\\\\\\\\\\\\", "%25252525", "%0A", " \n", ">\n", " ", "\n ", "&#", "&#10;", "n\\", "%2B\n", "a b\n", `${"YWFh".repeat(19)}\n`,
    `${SECRET}\n`, `${SECRET}\\n`, `${SECRET.slice(0, 7)}\n${SECRET.slice(7)}\n`, `${SECRET}/\n`, `${wrap(b64(wrap(SECRET.repeat(4), 5, "\n")), 7, "\n")}\n`, `${"YWFh".repeat(5)}\nYWFh\n`,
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
  }, 240_000)

  it("a million short lines, and one very long line among them", () => {
    const started = performance.now()
    for (const text of ["YWFh\n".repeat(1_000_000), `${"YWFh\n".repeat(1000)}${"YWFh".repeat(500_000)}\n${"YWFh\n".repeat(1000)}`]) {
      const out = lib.maskOut(`${text}${wrap(b64(script(V4, 2)), 20, "\n")}`)
      expect(hasRef(out)).toBe(true)
      expect(readable(plainMasks(out).slice(-1500), V4)).toBe("")
    }
    expect(performance.now() - started).toBeLessThan(60_000)
  }, 240_000)
})
