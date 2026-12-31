import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { hasRef, linkForm, plainMasks, refParts, withRef } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"
import { ALL_CHARS, CHARS, FILLERS, HOST, LISTS, PLACES, readable, readAs, USER, V4, V6, VALUES, visible } from "./hidden-values"

// Listed values with characters in or beside them that show as nothing, and references that
// did not come from here. In every answer and page: mask-hidden-outputs.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

let own: Own
let lib: typeof import("@/lib/server/always-mask")
const list = (lists: object) => fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(lists))
beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  list(LISTS)
  lib = await import("@/lib/server/always-mask")
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
const seen = (text: string) => plainMasks(lib.maskOut(text))
const b64 = (s: string | Buffer) => Buffer.from(s as string).toString("base64")
/** Everything that is still readable, and what doesn't come back as it was. */
function problems(texts: Record<string, string>) {
  return Object.entries(texts).flatMap(([name, text]) => {
    const out = lib.maskOut(text)
    return [...readable(plainMasks(out)).map((v) => `${name}: ${v}`), ...(lib.resolveText(out) === text && lib.resolveText(linkForm(out)) === text ? [] : [`${name}: comes back changed`])]
  })
}

describe("characters that show as nothing", () => {
  it.each(Object.entries(CHARS))("%s", (_, c) => {
    const texts: Record<string, string> = {}
    for (const [kind, v] of Object.entries(VALUES)) for (const [where, put] of Object.entries(PLACES)) texts[`${kind}, ${where}`] = `see ${put(v, c)} there`
    expect(problems(texts)).toEqual([])
  })

  it("all of the value is in the mask, with what is in it, and nothing else is", () => {
    for (const c of Object.values(CHARS)) {
      expect(seen(`a ${V4.replace(".2.", `.${c}2.`)} b`)).toBe("a ***.***.***.10 b")
      expect(seen(`a ${USER.replace("s", `s${c}`)} b ${HOST.replace(".com", `.${c}com`)}`)).toBe("a …yops b ****.com")
    }
  })

  it("one that can show as a blank keeps a value apart from what is behind or before it", () => {
    const texts: Record<string, string> = {}
    const { inside } = PLACES
    for (const c of [...FILLERS, "\u115f", "\u1160", "\x01", "\u2028", "\ufffd"]) {
      for (const [kind, v] of Object.entries(VALUES)) {
        for (const [n, text] of [`${v}${c}x`, `x${c}${v}`, `${v}${c}5`, `5${c}${v}`, `x${c}${v}${c}x`, `${inside(v, "\u200b")}${c}5`, `5${c}${inside(v, "\u200b")}`, `x${c}${inside(v, "\u{e0101}")}${c}x`, `a ${inside(v, c)} b`, `${c}${inside(v, c)}${c}`].entries()) {
          texts[`${kind} ${n} U+${c.charCodeAt(0).toString(16)}`] = text
        }
      }
      expect(seen(`${V4}${c}5 ${inside(V4, "\u200b")}${c}5`)).toBe(`***.***.***.10${c}5 ***.***.***.10${c}5`)
      expect(seen(`x${c}${HOST}`)).toBe(`x${c}****.com`)
    }
    expect(problems(texts)).toEqual([])
  })

  describe("one beside a value and another one in it", () => {
    const { inside } = PLACES
    const BLANKS = ALL_CHARS.filter((c) => readAs(c) === " ")
    /** Each value with `beside` at one of its ends or both, between letters or digits, and `within` in it. */
    const texts = (beside: string, within: string) =>
      Object.values(VALUES).flatMap((v) => ["x", "5"].flatMap((n) => [`${n}${beside}${inside(v, within)}`, `${inside(v, within)}${beside}${n}`, `${n}${beside}${inside(v, within)}${beside}${n}`]))
    const left = (beside: string, within: string) => {
      const text = texts(beside, within).join(" ")
      const out = lib.maskOut(text)
      return readable(plainMasks(out)).length || lib.resolveText(out) !== text ? [`${beside.codePointAt(0)!.toString(16)} ${within.codePointAt(0)!.toString(16)}`] : []
    }

    it("each kind with each other", () => {
      const kinds = Object.values(CHARS)
      expect(kinds.filter((c) => BLANKS.includes(c)).flatMap((beside) => kinds.flatMap((within) => left(beside, within)))).toEqual([])
    }, 60_000)
    it("every one that can be a blank, beside", () => {
      expect(BLANKS.length).toBeGreaterThan(50)
      expect(BLANKS.flatMap((c) => ["\u00ad", "\u200b", "\x01"].flatMap((within) => left(c, within)))).toEqual([])
    }, 180_000)
    it("every one, within", () => {
      expect(ALL_CHARS.flatMap((c) => left("\u3164", c))).toEqual([])
    }, 180_000)

    it("in data in UTF-16", () => {
      for (const v of [HOST, USER]) for (const [before, after] of [["\x01", " "], [" ", "\x02"], ["\x01", "\x02"]]) {
        const text = Buffer.from(`id${before}${v}${after}id`, "utf16le").toString("latin1")
        expect(readable(seen(text)), JSON.stringify(text)).toEqual([])
      }
    })
    it("in encoded text", () => {
      for (const v of Object.values(VALUES)) {
        const text = `5\u3164${inside(v, "\u00ad")}\u31645`
        for (const coded of [encodeURIComponent(text), b64(`echo ${text} and more`), `5\u3164%${v.charCodeAt(0).toString(16)}${inside(v.slice(1), "\u00ad")}\u31645`]) expect(seen(coded), coded).toMatch(/\*{3}|…/)
      }
    })
    it("only the value is in the mask", () => {
      expect(seen("5\u3164192.0\u00ad.2.10\u31645 x\u3164case\u00adyops\u3164x")).toBe("5\u3164***.***.***.10\u31645 x\u3164…yops\u3164x")
    })
    it("addresses as numbers", () => {
      for (const v of ["3221225994", "0xc000020a", "0xc0.0.2.10", "::ffff:c000:20a"]) {
        for (const text of [`5\u3164${inside(v, "\u00ad")}`, `${inside(v, "\u00ad")}\u31645`, `5\u3164${inside(v, "\u00ad")}\u31645`]) expect(visible(seen(text)), text).not.toContain(v)
      }
    })
    it("two values with only such a character between them", () => {
      list({ ips: ["198.51.100.0/24", "2001:db8:5::/48", V4] })
      const values = ["198.51.100.1", "198.51.100.20", "2001:db8:5::1", "3221225994", "0xc6.0x33.0x64.7", V4]
      const left = values.flatMap((a) => values.flatMap((b) => ["\u3164", "\x01"].flatMap((c) => ["\u00ad", "\x02", c].flatMap((d) => {
        const out = visible(seen(`${a}${c}${inside(b, d)} and ${inside(a, d)}${c}${b}`))
        // Of each value at most what a mask shows of it, and never the start of the second one.
        return /\d\.\d|[\da-f]:[\da-f]|\d{4}|0x/.test(out) ? [`${a} ${b} ${JSON.stringify(c + d)}: ${out}`] : []
      }))))
      expect(left).toEqual([])
    })
    it("two values of any kind with only something between them that doesn't show", () => {
      list({ ips: ["198.51.100.0/24", "2001:db8:5::/48", V4], hostnames: ["face.example.com"], usernames: [USER, "abe"] })
      const values = ["198.51.100.7", "2001:db8:5::1", "::c000:20a", V4, "face.example.com", USER, "abe"]
      // What is left of one that isn't masked as a whole.
      const parts = /\d\.\d|[\da-f]:|example|cas|ops|be/
      const left = values.flatMap((a) => values.flatMap((b) => ["\u3164", "\x01", "\u200b", "\u00ad", "\u0335"].flatMap((c) => {
        // Letters with nothing but such a character between them are one word, and another name.
        if (/[a-z]$/.test(a) && /^[a-z\d]/.test(b) && !"\u3164\x01".includes(c)) return []
        const text = `see ${a}${c}${b} there`
        const out = lib.maskOut(text)
        const shown = visible(plainMasks(out)).slice(4, -6)
        return parts.test(shown.replaceAll("…yops", "…")) || lib.resolveText(out) !== text || lib.resolveText(linkForm(out)) !== text ? [`${a} ${b} ${JSON.stringify(c)}: ${shown}`] : []
      })))
      expect(left).toEqual([])
    })
    it("addresses with nothing between them", () => {
      list({ ips: ["198.51.100.0/24", V4] })
      for (const c of ["", "\x01", "\u3164", "\u200b"]) expect(visible(seen(`a 198.51.100.7${c}198.51.100.7192.0.2.10 b`)), JSON.stringify(c)).not.toMatch(/\d\.\d/)
      expect(seen("a 198.51.100.7192.0.2.10 b")).toBe("a ***.***.***.10 b")
    })
    it("two addresses with only punctuation between them, and such a character before the last digit of one", () => {
      list({ ips: ["198.51.100.0/24", V4] })
      for (const between of ["--", "::"]) for (const c of ["\u200b", "\u00ad", "\x01", "\u3164"]) {
        const text = `a 192.0.2.1${c}0${between}198.51.100.7 b`
        const out = lib.maskOut(text)
        expect(visible(plainMasks(out)), JSON.stringify(text)).not.toMatch(/\d\.\d/)
        expect(lib.resolveText(out)).toBe(text)
      }
    })
    it("another value stays", () => {
      for (const text of ["192.0\u00ad.2.105", "x\u3164case\u00adyopz", "192.0\u3164.2.100", Buffer.from("192.0.2.100 caseyopz", "utf16le").toString("latin1"), "x\u3164my-host\u00ad.example.org", "5\u3164192.0\u00ad.2.11\u31645", "2001:db8\u3164:1234:5678::101"]) expect(lib.maskOut(text), JSON.stringify(text)).toBe(text)
    })
    it("another value that starts with a listed one, up to a character that doesn't show, is masked up to there", () => {
      // The listed value may just as well be followed by another one: too much is masked, never too little.
      for (const [text, shown] of [["192.0\u00ad.2.10\u200b5", "***.***.***.105"], ["2001:db8\u3164:1234:5678::10\u00ad1", "****:…:101"]]) {
        expect(visible(seen(text)), JSON.stringify(text)).toBe(shown)
        expect(lib.resolveText(lib.maskOut(text))).toBe(text)
      }
    })
  })

  it("text without a listed value stays as it is", () => {
    for (const text of [
      "👨‍👩‍👧 ❤️ 1️⃣", "نص عربي\u200f", "क्षत्रिय किताब", "葛\u{e0100}城", "Žluťoučký kůň", "Žluťoučký kůň".normalize("NFD"), "한국어".normalize("NFD"), "co\u00adoperate", "\ufeffid", "192.0.2.\u200b100", "x\u200bcaseyopz", "a\u{e0110}b\u{e0101}c", "\x16\x03\x01\0\ufffd\x01\0\x9f\x03", "192.0.\x012.100", "case\u3164yop", "\x1b[31mred\x1b[0m",
    ]) expect(lib.maskOut(text)).toBe(text)
  })

  it("names with accents, composed or not", () => {
    for (const form of ["NFC", "NFD"] as const) {
      list({ usernames: ["josé.müller".normalize(form), "김철수".normalize(form), "राजेश"], hostnames: ["büro.example.com".normalize(form)] })
      for (const text of ["josé.müller", "김철수", "büro.example.com", "www.büro.example.com"].flatMap((t) => [t.normalize("NFC"), t.normalize("NFD")])) {
        for (const t of [text, text.replace(".", ".\u200b"), text.slice(0, 1) + "\u200d" + text.slice(1)]) {
          expect(seen(`a ${t} b`), JSON.stringify([form, t])).toMatch(/^a (?:…\S+|\*{4}\.com) b$/)
          expect(lib.resolveText(lib.maskOut(`a ${t} b`))).toBe(`a ${t} b`)
        }
      }
      expect(seen("a राजे\u200bश b")).toMatch(/^a …\S+ b$/)
      for (const other of ["jose.muller", "josè.müller", "राजश", "buro.example.com"]) expect(lib.maskOut(`a ${other} b`)).toBe(`a ${other} b`)
    }
  })

  it("names with a blank in them, also when it is another one", () => {
    list({ usernames: ["my name", "élan vital"] })
    for (const text of ["my name", "my\u3164name", "m\x01y na\u200bme", "élan\u3164vital", "e\u0301lan \x01vital"]) expect(seen(`a ${text} b`), JSON.stringify(text)).toMatch(/^a …\S+ b$/)
  })

  it("in keys, in pairs and in the ID of a canary", () => {
    const z = "\u200b"
    const out = lib.maskOut({ [`192.0.${z}2.10`]: 1, pair: JSON.stringify([`casey${z}ops`, `host.${z}example.com`]), id: `prompt-bait-ssh-host-${z}example-com-22-0123456789` })
    expect(readable(plainMasks(JSON.stringify(out)))).toEqual([])
    expect(visible(plainMasks(out.id))).not.toContain("host-example")
  })
})

describe("the same in encoded text", () => {
  const hex = (n: number) => n.toString(16).padStart(2, "0")
  const bytes = (s: string, before: string) => [...Buffer.from(s)].map((n) => before + hex(n)).join("")
  const FORMS: Record<string, (s: string) => string> = {
    percent: (s) => bytes(s, "%"), "percent, twice": (s) => bytes(s, "%25"), "\\x": (s) => bytes(s, "\\x"),
    "\\u": (s) => Array.from({ length: s.length }, (_, i) => `\\u${s.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""),
    "\\u{}": (s) => [...s].map((c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).join(""),
    "\\U": (s) => [...s].map((c) => `\\U${c.codePointAt(0)!.toString(16).padStart(8, "0")}`).join(""),
    "&#;": (s) => [...s].map((c) => `&#${c.codePointAt(0)};`).join(""), "&#x;": (s) => [...s].map((c) => `&#x${c.codePointAt(0)!.toString(16)};`).join(""),
  }
  const SOME = ["zero-width space", "soft hyphen", "override", "variation selector 16", "variation selector 18", "variation selector 33", "tag letter", "overlay", "Hangul filler", "NUL", "start of heading", "unit separator", "delete", "next line", "line separator", "replacement character", "hieroglyph control"]

  it.each(Object.entries(FORMS))("only the character: %s", (_, encode) => {
    const left = SOME.flatMap((name) => Object.values(VALUES).flatMap((v) => {
      const out = seen(`x=${PLACES.inside(v, encode(CHARS[name]))}`)
      return out.includes("***") || out.includes("…") ? [] : [`${name} in ${v}: ${out}`]
    }))
    expect(left).toEqual([])
  })
  it.each(Object.entries(FORMS))("all of it: %s", (_, encode) => {
    const left = SOME.flatMap((name) => Object.values(VALUES).flatMap((v) => {
      const out = seen(`x=${encode(PLACES.inside(v, CHARS[name]))}`)
      return out.includes("***") || out.includes("…") ? [] : [`${name} in ${v}`]
    }))
    expect(left).toEqual([])
  })

  it("base64", () => {
    const left = Object.entries(CHARS).flatMap(([name, c]) => Object.values(VALUES).flatMap((v) => {
      const value = PLACES.inside(v, c)
      const coded = b64(`IP=${v}\nEND`)
      const texts = {
        "of the value": b64(`export IP=${value} # and more`), "of base64": b64(`echo ${b64(`IP=${value} `)}`), "UTF-16": b64(Buffer.from(`$ip = "${value}"; Write-Host`, "utf16le")),
        "with it between the letters": coded.slice(0, 7) + c + coded.slice(7), "in every gap": [...coded].join(c), "in lines": coded.replace(/.{8}/g, `$&${c}\n`),
      }
      return Object.entries(texts).flatMap(([how, text]) => (seen(`echo ${text} | base64 -d`).includes("***") ? [] : [`${name} in ${v}, ${how}`]))
    }))
    expect(left).toEqual([])
  })

  it("an escape with one in it", () => {
    for (const text of ["192%2\u200bE0.2.10", "%31%3\u200b9%32.0.2.10", "%31%25E2%2580%258B%39%32.0.2.10", "%25%E2%80%8B31%2539%2532.0.2.10", "\\x3\u200b1\\x392.0.2.10"]) expect(seen(text), text).toContain("***.***.***.10")
  })
})

describe("a text that starts like a time", () => {
  it("is masked, and a time is not", () => {
    list({ ...LISTS, usernames: [USER, "2026"] })
    for (const text of [`2026-01-01T${V4}Z`, `2026-01-01T${V4}+01:00`, `2026-01-01T10:${V4}Z`, `2026-01-01T10:20:30.${V4}Z`]) {
      expect(seen(text), text).toContain("***.***.***.10")
      expect(lib.resolveText(lib.maskOut(text))).toBe(text)
    }
    for (const time of ["2026-01-01T10:20:30Z", "2026-01-01T10:20:30.123Z", "2026-01-01T10:20:30.123456789+01:00"]) expect(lib.maskOut(time)).toBe(time)
  })
})

describe("references that did not come from here", () => {
  const START = "\u{e0110}"
  const forged = (text: string, n = 28) => START + text + "\u{e0105}".repeat(n)

  it("protect nothing", () => {
    const [real] = [lib.maskOut("192.0.2.10")]
    const [, run] = /^\u{e0110}[^\u{e0100}-\u{e010f}]*([\u{e0100}-\u{e010f}]+)$/u.exec(real)!
    const texts: Record<string, string> = {}
    for (const [kind, v] of Object.entries(VALUES)) {
      Object.assign(texts, {
        [`${kind} in one`]: `a ${forged(v)} b`, [`${kind} in a short one`]: `a ${forged(v, 1)} b`, [`${kind} in a long one`]: `a ${forged(v, 50_000)} b`,
        [`${kind} over two`]: `${forged(v.slice(0, 5))}${forged(v.slice(5))}`, [`${kind} with other text`]: forged(`login ${v} from`), [`${kind} without an end`]: START + v,
        [`${kind} in a real one`]: `a ${START}${v}${run} b`, [`${kind} in a real one with a mask`]: `a ${START}***.***.***.10 ${v}${run} b`,
        [`${kind} after a real one`]: `${real}${v}`, [`${kind} before a real one`]: `${v}${real}`, [`${kind} between two`]: `${real}${v}${real}`,
        [`${kind} between two halves`]: real.slice(0, 20) + v + real.slice(20), [`${kind} after one that is cut`]: `${real.slice(0, -4)}${v}`,
      })
    }
    for (const [name, text] of Object.entries(texts)) expect(readable(plainMasks(lib.maskOut(text))), name).toEqual([])
  })

  it("but one from here stays as it is, when it is masked again too", () => {
    list({ ...LISTS, usernames: [USER, "a bc", "bc"] })
    for (const text of [V4, V6, HOST, USER, `${USER}@${HOST} ${V4}:80`, b64(`export IP=${V4} # and`), "a bc"]) {
      const once = lib.maskOut(text)
      expect(lib.maskOut(once)).toBe(once)
      expect(lib.resolveText(once)).toBe(text)
      expect(lib.maskOut(`${once} ${V4}`)).toBe(`${once} ${lib.maskOut(V4)}`)
    }
  })

  it("characters of one behind a value don't damage its mask", () => {
    for (const v of Object.values(VALUES)) {
      const text = `${v}\u{e0105}\u{e0106} x`
      const link = linkForm(lib.maskOut(text))
      expect(link).toMatch(/^m:[\w-]+ x$/)
      expect(lib.resolveText(link)).toBe(text)
    }
  })

  it("text in one is cut like any other", () => {
    const text = `${forged("x".repeat(500))} ${V4}`
    expect(lib.cutText(text, 100)).toBe(START + "x".repeat(99))
    for (let max = 1; max < 25; max++) expect(visible(seen(lib.cutText(`see 192.0.\u{e0101}2.10 and more text`, max)!))).not.toContain("192")
  })
})

describe("a mask with something beside it", () => {
  const query = (v: string) => lib.queryOf({ url: `http://localhost/?${new URLSearchParams({ ip: v })}` }).get("ip")!

  it("doesn't become a readable value", () => {
    list({ ips: ["203.0.113.9", V6], hostnames: ["example.com"], usernames: [USER] })
    for (const v of ["203.0.113.9", V6, "example.com", USER]) {
      const mask = lib.maskOut(v)
      const link = linkForm(mask)
      for (const [before, after] of [["", "0"], ["1", ""], ["x", ""], ["", "x"], ["", "0:80"]]) {
        for (const text of [`${before}${link};${after}`, `${before}${mask}${after}`]) {
          for (const out of [query(text), lib.resolveText(text)]) expect(plainMasks(lib.maskOut(out)), text).not.toContain(v)
        }
      }
      for (const text of [`${link};`, link, mask]) expect(query(text)).toBe(v)
      for (const [before, after] of [["root@", ":22"], ["a ", " b"], ["http://", "/a?b=c"]]) expect(query(`${before}${link}${after}`)).toBe(`${before}${v}${after}`)
    }
  })

  it("one that is refused doesn't take the others with it", () => {
    list({ ips: ["203.0.113.9"], usernames: [USER] })
    const [ip, user] = ["203.0.113.9", USER].map((v) => linkForm(lib.maskOut(v)))
    expect(query(`${user} ${ip};0`)).toBe(`${USER} ${ip};0`)
  })

  describe("when its value is masked only where it was", () => {
    const SHORT = { ips: [V4], maskOnlyIps: ["172.16.0.0/12"], hostnames: ["a-rather-long-name.example.com"], usernames: ["al", USER] }
    const lines = b64(`export IP=${V4} HOST=${HOST} # and more`).match(/.{8}/g)!
    /** The text it was in, and the part that is masked there. */
    const CASES: [string, string, string][] = [
      ["a reversed address of a large range", "77.0.16.172.in-addr.arpa", "77.0.16.172"],
      ["a cut name in the ID of a canary", "prompt-bait-ssh-a-rather-long-name-examp-0123456789", "a-rather-long-name-examp"],
      ["a name that can be cut before its listed part", "prompt-bait-ssh-www-a-rather-long-name-e-0123456789", "www-a-rather-long-name-e"],
      ["a short username", "al", "al"],
      ...lines.slice(1, 4).map((line, i): [string, string, string] => [`line ${i + 2} of base64`, lines.join("\n"), line]),
    ]
    const maskOf = (text: string, value: string) => {
      const mask = refParts(lib.maskOut(text)).find((p) => p.id && lib.resolveText(p.text) === value)?.text
      expect(mask, text).toBeDefined()
      return mask!
    }
    const send = (url: string, body: object) => own.post<{ id: string }>(url, body)
    beforeEach(() => list(SHORT))

    it.each(CASES)("%s", async (_, text, value) => {
      const mask = maskOf(text, value)
      // As it was, all of it comes back, and the value by itself too.
      expect(lib.resolveText(lib.maskOut(text))).toBe(text)
      for (const own of [mask, linkForm(mask)]) {
        expect(query(own)).toBe(value)
        for (const [before, after] of [["", " "], [" ", ""], ["user ", " / example"], ["x ", ""], ["", "\n"], ["a:", ""], [`${lib.maskOut(V4)} · `, " · ssh"]]) {
          const mixed = `${before}${own}${after}`
          for (const out of [query(mixed), lib.resolveText(mixed)]) {
            expect(plainMasks(lib.maskOut(out)), mixed).not.toContain(value)
            // It can still be told by itself.
            expect(lib.resolveAll(out)).toBe(`${lib.resolveAll(before)}${value}${after}`)
          }
          expect(JSON.stringify((await send("/api/mask", { text: mixed })).body)).not.toContain(value)
        }
      }
    })

    it("not when it is no longer on the list", () => {
      const masks = CASES.filter(([name]) => !name.includes("base64")).map(([, text, value]) => [maskOf(text, value), value])
      list({})
      for (const [mask, value] of masks) for (const m of [mask, linkForm(mask)]) expect(query(`x ${m} y`)).toBe(`x ${value} y`)
    })

    it("stays in a text of the notebook, and nowhere else in it", async () => {
      const user = lib.maskOut("al")
      const session = { type: "session", value: "s-1", snapshot: { title: `203.0.113.5 · ${user} · ssh` } }
      const { status, body } = await send("/api/notebook", { op: "addItem", title: `Case of ${user}`, item: session, note: `See ${user} there` })
      expect(status).toBe(200)
      // A pair has each of its texts by itself, so the file has the real one.
      expect((await send("/api/notebook", { op: "addItem", investigation: body.id, item: { type: "credential", value: JSON.stringify([user, "example"]) } })).status).toBe(200)
      expect(own.read("ir-notebook.json")).toContain(JSON.stringify(JSON.stringify(["al", "example"])).slice(1, -1))
      for (const url of ["/api/notebook", `/api/notebook/investigations/${body.id}`, "/api/notebook/export?format=md&raw=1"]) {
        const text = await (await own.call(url)).text()
        expect(plainMasks(text)).toContain("Case of …l")
        expect(text).not.toMatch(/\bal\b/)
      }
      const other = withRef("…l", Buffer.from("example-of-an-id-00000"))
      for (const bad of [{ op: "create", title: `Case ${other}` }, { op: "addItem", investigation: body.id, item: { type: "command", value: `id ${user}` } }, { op: "removeItem", investigation: body.id, key: `command:id ${user}` }]) {
        expect((await send("/api/notebook", bad)).status, JSON.stringify(bad)).toBe(400)
      }
    })

    it("can be marked in the notebook", async () => {
      const { segmentsOf } = await import("@/lib/server/notebook/marks")
      const saved = lib.resolveText(`see ${lib.maskOut("al")} and ${lib.maskOut(V4)}`)
      const segments = segmentsOf(saved, lib.maskOut(saved))!
      expect(segments.map((s) => s.mask)).toEqual([false, true, false, true])
      expect(segments.at(-1)!.end).toBe(saved.length)
    })

    it("is resolved in YAML where it is all of a value", async () => {
      const { unmaskYaml, StaleMask } = await import("@/lib/server/mask")
      const [user, ip] = [lib.maskOut("al"), lib.maskOut(V4)]
      expect(unmaskYaml(`user: ${user}\nhost: "${user}"\n# of ${ip}\nlist:\n  - ${user}\n  - x\n`)).toBe(`user: al\nhost: "al"\n# of ${V4}\nlist:\n  - al\n  - x\n`)
      for (const text of [`user: x ${user}\n`, `# ${user}\nuser: x\n`]) expect(() => unmaskYaml(text)).toThrow(StaleMask)
    })

    it("is resolved exactly or refused in YAML that another tool broke within it", async () => {
      const { unmaskYaml, StaleMask } = await import("@/lib/server/mask")
      const refused: string[] = []
      for (const value of ["al", V4, "caseyops"]) {
        const chars = [...lib.maskOut(value)]
        for (let i = 1; i < chars.length; i++) {
          const [a, b] = [chars.slice(0, i).join(""), chars.slice(i).join("")]
          for (const text of [`user: "${a}\\\n  ${b}"\n`, `user: ${a}\n  ${b}\n`, `user: "${a}\r\n  ${b}"\r\n`, `user: "${a}\n\n  \\${b}"\n`, `user: >-\n  ${a}\n  ${b}\n`]) {
            let out: string
            try {
              out = unmaskYaml(text)
            } catch (e) {
              expect(e).toBeInstanceOf(StaleMask)
              refused.push(text)
              continue
            }
            expect(out, JSON.stringify(text)).not.toMatch(/[\u{e0100}-\u{e01ef}]/u)
            expect((YAML.parse(out) as { user: string }).user, JSON.stringify(text)).toBe(value)
          }
        }
      }
      expect(refused.length).toBeGreaterThan(0)
    })

    it("is sent to the analyst as it is seen", async () => {
      const asked: string[] = []
      vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
        asked.push((JSON.parse(String(init.body)) as { question: string }).question)
        return Response.json({ answer: "x", provider: "p", model: "m" })
      })
      await send("/api/analyst/ask", { question: `What did ${lib.maskOut("al")} do at ${lib.maskOut(V4)}?` })
      expect(asked).toEqual([`What did …l do at ${V4}?`])
    })

    it("in a damaged file, a purge finds it", async () => {
      const { readDamaged } = await import("@/lib/server/notebook/store")
      const name = "ir-notebook.damaged-example.json"
      fs.writeFileSync(path.join(own.dir, name), `{"title":"${lib.maskOut("al")}`)
      expect(await readDamaged(name)).toBe('{"title":"al')
    })
  })
})

describe("a text that was cut when it was saved", () => {
  it("has all of a value that is before the last line break or slash, or nothing of it", () => {
    const left: string[] = []
    for (const v of [...Object.values(VALUES), "192.0.2.100", "2001:db8:1234:5678::abcd"]) {
      list({ ...LISTS, ips: [V4, V6, "192.0.2.100", "2001:db8:1234:5678::abcd"] })
      for (const before of ["see\n", "see ", "", "a\nb\n", "/home/", "http://", "x=", "one two\n192.0.2.77\n"]) {
        for (const after of ["\n", "\n\n", "\r\n", "\\n", "%0A", "/", "/a", "/abcdefgh/", "\nfoo\n", "\nabcdefgh", "\nTWFu\n", "\nabcd/efgh\n", "\nIGFi\nIGFi\n", ":80/x", "+"]) {
          const saved = `${before}${v}${after}`
          const kept = lib.wholeWords(saved, saved.length)
          const rest = kept.slice(before.length)
          if (rest && !rest.startsWith(v)) left.push(`${JSON.stringify(saved)}: ${JSON.stringify(kept)}`)
          if (readable(seen(kept)).length) left.push(`${JSON.stringify(saved)}: readable`)
        }
      }
    }
    expect(left).toEqual([])
  })

  it("in the notebook, where a title was cut right after a line break", async () => {
    const { shownItem } = await import("@/lib/server/notebook/marks")
    for (const v of Object.values(VALUES)) {
      const title = `${"some words ".repeat(40).slice(0, 299 - v.length - 4)}see\n${v}\n`
      expect(title).toHaveLength(300)
      const shown = plainMasks(lib.maskOut(shownItem({ key: "session:s-1", type: "session", value: "s-1", snapshot: { title }, addedAt: "", comments: [] })).snapshot.title!)
      expect(shown.split("see\n")[1], shown).toMatch(/^(?:\*{3}|\*{4}|…).*\n$/)
      expect(shown).not.toContain(v.slice(0, 5))
    }
  })

  it("keeps the words that are whole", () => {
    for (const text of ["see\n192.0.2.10\n", "cat /etc/passwd\nuname -a\n", "GET /etc/app/conf.d/"]) expect(lib.wholeWords(text, text.length)).toBe(text)
    // Four letters can look like the end of base64 by chance. Then a few more are left out.
    const path = "GET /a/long/path/to/some/file/of/theirs/"
    expect(path.length - lib.wholeWords(path, path.length).length).toBeLessThan(10)
  })

  it("doesn't end in a part of a value", () => {
    for (const c of ["\u200b", "\u00ad", "\u{e0101}", "\u{e0041}", "\ufe0f", "\u0335", "\x01", "\0", "\ufffd", "\u3164"]) {
      for (const v of Object.values(VALUES)) {
        const text = PLACES["in every gap"](v, c)
        for (let n = 4 * (1 + c.length); n < text.length; n += 1 + c.length) {
          const saved = `connected to ${text.slice(0, n)}`
          expect(visible(lib.wholeWords(saved, [...saved].length)), JSON.stringify(saved)).not.toContain(v.slice(0, 4))
        }
      }
    }
  })
})

describe("time", () => {
  const ms = (text: string) => {
    const started = performance.now()
    lib.maskOut(text)
    return performance.now() - started
  }
  it("numbers and groups with such a character everywhere take no longer than other text with it", () => {
    const of = (part: string, c: string) => [...part.repeat(Math.ceil(50_000 / part.length))].join(c)
    const best = (text: string) => Math.min(...Array.from({ length: 4 }, () => ms(text)))
    for (const c of ["\u3164", "\x01"]) {
      const usual = best(of("GET /index.html 192.0.2.1 ", c))
      for (const part of ["0x0000000000000001.", "000000000001.000000000001.000000000001.000000000001 ", "2001:db8:1:2:3:4:5:6:", "2002:1:2:3:4:5:6:7:", "0x64.0x40.0x0.0x1 ", "100.64.0.1", "1::2:3:4:5 "]) expect(best(of(part, c)), `${JSON.stringify(c)} ${part}`).toBeLessThan(3 * usual + 5)
    }
  }, 60_000)
  it("grows with the length of the text and no faster", () => {
    const parts: Record<string, string> = {
      "hidden characters": "\u200b\u{e0101}\u{e0110}", "control characters": "\x01\0\ufffd", "bytes of a protocol": "\x16\x03\x01\0\ufffd\x01\0\x9f\x03 a.example 1.2 ", "other bytes": Buffer.from(Array.from({ length: 6000 }, () => Math.floor(Math.random() * 256))).toString("utf8"), "escapes in escapes": "%3\u200b1%01%25%E2%80%8B31\x01\u3164 ", fillers: "\u3164a", "values between fillers": `${V4}\u3164`,"in every gap": [..."192.0.2.1 example "].join("\u200b"), starts: "\u{e0110}", "forged references": "\u{e0110}192.0.2.1\u{e0105}\u{e0106}", "a run of them": "\u{e0105}",
      "digits between fillers": "1\u3164", "octets between fillers": "192.\u3164", "groups between fillers": "2001:\u3164", "groups and gaps": "a::\u3164b:\u3164", "hex numbers between fillers": "0xc0\u3164.0", "names between fillers": "caseyops\u3164x",
      accents: "a\u0301\u0316\u0335", "accents only": "\u0301\u0316", values: `${V4.replace(".", ".\u200b")} `, "in base64": b64("192.0.\u200b2.1 "), "base64 of other bytes": b64(Buffer.from(Array.from({ length: 6000 }, (_, i) => (i * i * 31 + (i >> 3) * 7) & 255))), percent: "%E2%80%8B1", words: "casey\u200bop ",
    }
    for (const [name, part] of Object.entries(parts)) {
      const of = (length: number) => part.repeat(Math.ceil(length / part.length))
      ms(of(20_000))
      const short = Math.max(ms(of(25_000)), 5)
      // Eight times the text: 64 times as long if it were quadratic.
      expect(ms(of(200_000)), name).toBeLessThan(short * 30)
    }
  }, 120_000)
})

it("a reference with an ID that was made up is none", () => {
  const made = withRef("***.***.***.10", Buffer.from("example-of-an-id-00000"))
  expect(hasRef(made)).toBe(true)
  expect(lib.resolveText(made)).toBe(made)
})
