import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { hasRef, linkForm, plainMasks, withRef } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"
import { CHARS, FILLERS, HOST, LISTS, PLACES, readable, USER, V4, V6, VALUES, visible } from "./hidden-values"

// Listed values with characters in or beside them that show as nothing, and references that
// did not come from here. In every answer and page: mask-hidden-outputs.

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

  it("text without a listed value stays as it is", () => {
    for (const text of [
      "👨‍👩‍👧 ❤️ 1️⃣", "نص عربي\u200f", "क्षत्रिय किताब", "葛\u{e0100}城", "Žluťoučký kůň", "Žluťoučký kůň".normalize("NFD"), "한국어".normalize("NFD"), "co\u00adoperate", "\ufeffid", "192.0.2.\u200b100", "x\u200bcaseyopsy", "a\u{e0110}b\u{e0101}c", "\x16\x03\x01\0\ufffd\x01\0\x9f\x03", "192.0.\x012.100", "case\u3164yop", "\x1b[31mred\x1b[0m",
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

  it("a short username is still put together with other text, as an entry of the notebook is", () => {
    list({ usernames: ["al"] })
    const user = lib.maskOut("al")
    expect(lib.resolveText(`${user} / example`)).toBe("al / example")
    list({})
    expect(lib.resolveText(`x ${user}`)).toBe("x al")
  })
})

describe("a text that was cut when it was saved", () => {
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
  it("grows with the length of the text and no faster", () => {
    const parts: Record<string, string> = {
      "hidden characters": "\u200b\u{e0101}\u{e0110}", "control characters": "\x01\0\ufffd", "bytes of a protocol": "\x16\x03\x01\0\ufffd\x01\0\x9f\x03 a.example 1.2 ", "other bytes": Buffer.from(Array.from({ length: 6000 }, () => Math.floor(Math.random() * 256))).toString("utf8"), "escapes in escapes": "%3\u200b1%01%25%E2%80%8B31\x01\u3164 ", fillers: "\u3164a", "values between fillers": `${V4}\u3164`,"in every gap": [..."192.0.2.1 example "].join("\u200b"), starts: "\u{e0110}", "forged references": "\u{e0110}192.0.2.1\u{e0105}\u{e0106}", "a run of them": "\u{e0105}",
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
