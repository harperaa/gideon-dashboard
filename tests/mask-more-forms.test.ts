import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { plainMasks, refParts } from "@/lib/mask-ref"
import { buildMatcher, buildTextMatcher, type Identifiers } from "@/lib/purge/core"
import { setup, type Own } from "./always-mask-fixture"
import { A, ev, http, iso } from "./thread-events"

// More ways to write a listed value, each with what looks alike and stays readable.

const V4 = "192.0.2.10"
const V6 = "2001:db8::10"
const HOST = "host.example.com"
const LISTS = { ips: [V4, V6, "198.51.100.0/24", "2001:db8:5::/48"], hostnames: [HOST, "nasbox"], usernames: ["caseyops", "casey", "bo"] }

let own: Own
let lib: typeof import("@/lib/server/always-mask")
const list = (lists: object) => fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(lists))
beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "", DASHBOARD_OWNER_DEFAULTS: "false" } })
  lib = await import("@/lib/server/always-mask")
})
beforeEach(() => list(LISTS))
afterAll(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
/** The text as it is seen. What it stands for is still the same. */
function seen(text: string): string {
  const out = lib.maskOut(text)
  expect(lib.resolveText(out), JSON.stringify(text)).toBe(text)
  return plainMasks(out)
}
const same = (text: string) => expect(plainMasks(lib.maskOut(text)), JSON.stringify(text)).toBe(text)
const b64 = (s: string) => Buffer.from(s).toString("base64")

/** 2001:db8::10 and 2001:db8:5::7, digit by digit. */
const DIGITS = "20010db8000000000000000000000010"
const RANGE_DIGITS = "20010db8000500000000000000000007"
const reversed = (s: string) => [...s].reverse().join("")

const V4_FORMS = ["192_0_2_10", "192(.)0(.)2(.)10", "192{.}0{.}2{.}10", "192[dot]0[dot]2[dot]10", "192(dot)0(dot)2(dot)10", "192{DOT}0{DOT}2{DOT}10", "192(.)0[.]2.10", "10_2_0_192", "c000020a", "C000020A", "0xc000020a", "0a0200c0", "0A0200C0", "0x0a0200c0", "0xa0200c0"]
const V4_RANGE = ["198_51_100_7", "198(.)51(.)100(.)7", "198[dot]51[dot]100[dot]7", "7.100.51.198", "7-100-51-198", "7_100_51_198", "0xc6336407"]
const V6_FORMS = ["2001-db8--10", "2001-0db8-0000-0000-0000-0000-0000-0010", "2001-DB8-0-0-0-0-0-10", [...DIGITS].join("."), [...reversed(DIGITS)].join("."), [...reversed(DIGITS)].join("-"), DIGITS, DIGITS.toUpperCase()]
const V6_RANGE = ["2001-db8-5--7", "2001-db8-5-0-0-0-0-7", [...RANGE_DIGITS].join("."), [...reversed(RANGE_DIGITS)].join("."), RANGE_DIGITS]
const ALL = [...V4_FORMS, ...V4_RANGE, ...V6_FORMS, ...V6_RANGE]

describe("an address", () => {
  it.each(ALL)("%s", (form) => {
    for (const [before, after] of [["", ""], ["at ", " now"], ["ip=", "&b=1"], ["http://", "/a"], ["(", ")"], ["\"", "\","], ["%2F", "%20"], ["%20", "%20"], ["\\x20", ""], ["\\x0a", "\\n"], ["", ". Then"], ["这是", "，"], ["\x1b[31m", "\x1b[0m"]]) {
      const text = seen(before + form + after)
      expect(text, before + form + after).toMatch(/\*{3}\.\*{3}\.\*{3}\.\d+|\*{4}:…:\w+/)
      expect(text.startsWith(before) && text.endsWith(after), text).toBe(true)
    }
    // Encoded, and with something in it that doesn't show.
    for (const text of [encodeURIComponent(form), [...form].map((c) => `%${c.charCodeAt(0).toString(16)}`).join(""), `${form.slice(0, 3)}\u200b${form.slice(3)}`, `x=${b64(`echo ${form} and more`)}`]) expect(seen(`a ${text} b`), text).toMatch(/\*{3}/)
  })
  it("right behind an escape: the mask is for that address, without the digits of the escape", () => {
    /** What each mask links to. */
    const linked = (text: string) => refParts(lib.maskOut(text)).filter((p) => p.id).map((p) => lib.resolveText(p.text))
    for (const escape of ["%20", "%2520", "\\x20", "\\u0020", "%5Cx20", "%0a", "\\n"]) for (const form of ["7.100.51.198", "7-100-51-198", "7_100_51_198"]) {
      expect(seen(`a${escape}${form} b`), escape + form).toBe(`a${escape}***.***.***.7 b`)
      expect(linked(`a${escape}${form} b`), escape + form).toEqual([form])
    }
    // One listed by itself comes before one of a range, and without an escape the number is what it looks like.
    list({ ips: ["198.51.100.0/24", "198.51.100.7"] })
    expect(seen("%207.100.51.198")).toBe("%20***.***.***.7")
    for (const before of ["", "%", "x", "=", "20%"]) expect(seen(`${before} 207.100.51.198`), before).toBe(`${before} ***.***.***.207`)
    // Only one of the two readings is listed.
    list({ ips: ["198.51.100.207"] })
    expect(seen("%207.100.51.198")).toBe("%***.***.***.207")
  })
  it("behind another number that would make one of a range with it", () => {
    list({ ips: ["100.64.0.0/10", "198.51.100.0/24", "10.0.0.0/8"] })
    for (const s of ["_", "-", ".", "(.)", "[.]", "[dot]", "(dot)", "{.}", "%2E", "%2D"]) for (const [v, end] of [["100.64.0.1", "1"], ["198.51.100.2", "2"]]) for (const n of ["100", "1.100", "100.100", "192.0.2.100"]) {
      // Nothing of the address is left, and the mask shows its end.
      expect(seen(`at ${n}${s}${v} now`), n + s + v).toMatch(new RegExp(`\\*{3}\\.\\*{3}\\.\\*{3}\\.${end} now$`))
    }
    // Two of them are still two, and what is behind one is not a part of it.
    for (const [text, out] of [["10.0.0.10-10.0.0.11", "***.***.***.10-***.***.***.11"], ["100.64.0.100_100.64.0.1", "***.***.***.100_***.***.***.1"], ["10.0.10.5-12-30", "***.***.***.5-12-30"], ["10.0.0.10-12-30-05", "***.***.***.10-12-30-05"], ["10.0.0.10.443", "***.***.***.10.443"]]) expect(seen(text)).toBe(out)
  })
  it("in hex with the bytes in reverse, only when it is listed by itself", () => {
    expect(seen("id 0a0200c0, 0x0a0200c0")).toBe("id ***.***.***.10, ***.***.***.10")
    // 198.51.100.7 of the range, another address, longer ones and an ID.
    for (const text of ["076433c6", "0x076433c6", "0x76433c6", "0b0200c0", "0x0b0200c0", "a0a0200c0", "0a0200c0f", "0x0a0200c01", "0a0200c0-1234-4abc-8def-0123456789ab", "x0a0200c0", "deadbeef0a0200c0"]) same(text)
    // As a date it stays, but not with 0x.
    list({ ips: ["48.18.38.32"] })
    same("backup-20261230.tar")
    expect(seen("0x20261230")).toBe("***.***.***.32")
  })
  it("in the name of a host", () => {
    for (const [text, out] of [
      ["host-7-100-51-198.example.net", "host-***.***.***.7.example.net"], ["ip-192_0_2_10.example.net", "ip-***.***.***.10.example.net"], ["2001-db8--10.example.net", "****:…:10.example.net"], ["2001-db8-5--7.example.net", "****:…:7.example.net"],
      [`${[...reversed(DIGITS)].join(".")}.ip6.arpa`, "****:…:10.ip6.arpa"], [`${[...reversed(RANGE_DIGITS)].join(".")}.ip6.arpa.`, "****:…:7.ip6.arpa."],
    ]) expect(seen(text)).toBe(out)
  })
  it("IPv6 before ip6.arpa, in a range of any size", () => {
    for (const range of ["2001:db8::/32", "2001:db8:5::/48", "2001:db8:5::/64", "2000::/3"]) {
      list({ ips: [range] })
      expect(seen(`${[...reversed(RANGE_DIGITS)].join(".")}.ip6.arpa`), range).toBe("****:…:7.ip6.arpa")
    }
  })
  it("another one stays", () => {
    for (const text of [
      "192_0_2_100", "192(.)0(.)2(.)100", "192[dot]0[dot]2[dot]11", "198_51_101_7", "7.101.51.198", "c000020b", "0xc000020b", "2001-db8--11", "2001-db8-6--7", `${DIGITS.slice(0, -1)}1`, [...reversed(`${DIGITS.slice(0, -1)}1`)].join("."), "20010db8000600000000000000000007",
    ]) same(text)
  })
})

describe("stays readable", () => {
  it("eight hex digits of a range without 0x, and within longer ones", () => {
    for (const text of ["c6336407", "id c6336407", "ac000020a", "c000020af", "c000020a1234", "deadbeefc000020a", "0xc000020a1", "c000020a-1234-4abc-8def-0123456789ab", "xc000020a", "c000020ag"]) same(text)
  })
  it("eight digits that are a date, when they stand alone", () => {
    // Both are addresses as well.
    list({ ips: ["32.38.18.48", "25.151.18.49"] })
    for (const text of ["20261230", "backup-20261230.tar", "log 20261230", "19971231"]) same(text)
    expect(seen("0x20261230")).toBe("***.***.***.48")
    expect(seen("0x19971231")).toBe("***.***.***.49")
    // No month has this number.
    list({ ips: ["32.38.48.48"] })
    expect(seen("20263030")).toBe("***.***.***.48")
  })
  it("numbers of a range that is large", () => {
    list({ ips: ["100.64.0.0/10", "2001:db8::/32"] })
    for (const text of ["7.0.64.100", "7-0-64-100", "0x64400007", RANGE_DIGITS]) same(text)
    expect(seen("7.0.64.100.in-addr.arpa")).toBe("***.***.***.7.in-addr.arpa")
    expect(seen("100_64_0_7")).toBe("***.***.***.7")
  })
  it("hashes, IDs, dates, versions and options", () => {
    for (const text of [
      `${DIGITS}00000000`, `sha256:${DIGITS}${DIGITS}`, `a${DIGITS}`, "d41d8cd98f00b204e9800998ecf8427e", "20010db8-0000-0000-0000-000000000010", "2026-12-30", "2026-12-30-10-20-30", "a-b-c-d-e-f-0-1", "--1", "tar --exclude=a --1", "a--b", "1_000_000", "v1_2_3_4", "f(1).a(2).b", "list[1].x[2]", "3.1.4.1.5.9.2.6",
    ]) same(text)
  })
})

describe("a username", () => {
  it("of eight or more characters is masked within a longer word", () => {
    for (const [text, out] of [["mycaseyops", "my…yops"], ["caseyopsadmin", "…yopsadmin"], ["caseyops2", "…yops2"], ["theCaseyOpsBackup", "the…yOpsBackup"], ["écaseyops", "é…yops"], ["/home/caseyops2/x", "/home/…yops2/x"]]) expect(seen(text), text).toBe(out)
    for (const text of ["xcaseyops", "caseyopsx"]) expect(seen(`x=${b64(`user ${text} here`)}`), text).toBe("x=***")
  })
  it("that is shorter is not", () => {
    for (const text of ["mycasey", "caseyx", "casey2", "caseyop", "2casey", "écasey", "bob", "robot"]) same(text)
    expect(seen("casey my_casey casey-2")).toBe("…ey my_…ey …ey-2")
  })
  it("beside letters of a script without blanks between words", () => {
    for (const [before, after] of [["用户", "登录"], ["ユーザー", "です"], ["ผู้ใช้", "เข้า"], ["用户", ""], ["", "登录"]]) for (const [name, mask] of [["caseyops", "…yops"], ["casey", "…ey"]]) expect(seen(before + name + after)).toBe(before + mask + after)
    // A Latin letter or a digit still makes a longer word.
    for (const text of ["用户xcasey登录", "用户casey2登录"]) same(text)
  })
  it("beside Korean, Cyrillic and Arabic letters", () => {
    for (const [before, after] of [["사용자", "는"], ["юзер", "ом"], ["مستخدم", "دخل"]]) expect(seen(before + "casey" + after)).toBe(`${before}…ey${after}`)
  })
  it("in another script: where that has no blanks, beside its letters too", () => {
    list({ usernames: ["王小明", "иван"] })
    expect(seen("用户王小明登录")).toMatch(/^用户….*登录$/)
    expect(seen("вход иван ок")).toMatch(/^вход ….* ок$/)
    for (const text of ["иванов", "диван"]) same(text)
  })
  it("of one or two characters stays as it was", () => {
    expect(seen("bo")).toBe("…o")
    for (const text of ["用户bo登录", "bo x", "hobo"]) same(text)
  })
})

describe("a host name", () => {
  it("beside letters of another script", () => {
    for (const [before, after] of [["访问", "失败"], ["서버", "에서"], ["хост", "не"]]) {
      expect(seen(before + HOST + after)).toBe(`${before}****.com${after}`)
      expect(seen(`${before}nasbox${after}`)).not.toContain("nasbox")
    }
  })
  it("within a longer one stays", () => {
    for (const text of ["nothost.example.com", "host.example.community", "nasbox2", "mynasbox", "访问xnasbox"]) same(text)
  })
  it("in another script, beside the letters of that", () => {
    list({ hostnames: ["例子.example.com", "пример.example.com"] })
    for (const text of ["好例子.example.com", "непример.example.com"]) same(text)
    expect(seen("访问 例子.example.com 失败")).toBe("访问 ****.com 失败")
  })
  it("with other separators", () => {
    for (const dot of ["[dot]", "(dot)", "(.)", "{.}", "[.]"]) expect(seen(`at ${HOST.replaceAll(".", dot)} now`), dot).toBe("at ****.com now")
  })
})

describe("names that a client chose", () => {
  const event = { HeadersMap: { Casey: ["1"], caseyops: ["2"], nasbox: ["3"], Source: ["casey"], Accept: ["*/*"], [V4]: [V4] }, Metadata: { casey: "1", type: "casey" }, Artifact: { Source: "casey", Status: "casey" }, Source: "casey", Status: "casey", Level: "casey", State: "casey", User: "casey" }
  it("of headers are masked, and so is where a file came from", () => {
    const out = lib.maskOut(event)
    expect(JSON.parse(plainMasks(JSON.stringify(out)))).toEqual({
      HeadersMap: { "…ey": ["1"], "…yops": ["2"], "****": ["3"], Source: ["…ey"], Accept: ["*/*"], "***.***.***.10": ["***.***.***.10"] },
      // The names in it are the sensor's, and so are single words in fields of this kind.
      Metadata: { casey: "1", type: "casey" }, Artifact: { Source: "…ey", Status: "casey" }, Source: "casey", Status: "casey", Level: "casey", State: "casey", User: "…ey",
    })
    expect(lib.resolveTree(out)).toEqual(event)
  })
  it("whichever is seen first", () => {
    const names = (value: object) => Object.keys(JSON.parse(plainMasks(JSON.stringify(lib.maskOut(value)))).a ?? {})
    for (const word of ["casey", "nasbox"]) {
      expect(names({ a: { [word]: 1 } })).toEqual([word])
      expect(plainMasks(Object.keys(lib.maskOut({ HeadersMap: { [word]: ["1"] } }).HeadersMap)[0])).toMatch(/^(?:…ey|\*{4})$/)
      expect(names({ a: { [word]: 1 } })).toEqual([word])
    }
  })
  it("in the answers of the routes", async () => {
    const T = Date.now() - 60_000
    const events = [http({ ID: "r-1", DateTime: iso(T), SourceIp: A, HeadersMap: { Caseyops: ["1"], "X-Test": ["x"] }, Body: ALL.join(" ") }), ev({ ID: "s-1", DateTime: iso(T), SourceIp: A, Command: `ping ${ALL.join(" ")} 用户casey登录 mycaseyops` })]
    fs.writeFileSync(path.join(own.dir, "events.log"), events.map((e) => `${JSON.stringify({ msg: "New Event", event: e })}\n`).join(""))
    const text = plainMasks(await (await own.call("/api/events?range=all")).text())
    expect(text).toContain("X-Test")
    for (const v of [...ALL, "caseyops", "用户casey"]) expect(text.toLowerCase(), v).not.toContain(v.toLowerCase())
  })
})

it("a purge selects none of these", () => {
  const ids: Identifiers = { ips: LISTS.ips, usernames: ["caseyops"], userAgents: [], strings: [] }
  const [text, events] = [buildTextMatcher(ids), buildMatcher(ids)]
  for (const t of [...ALL, `${[...reversed(DIGITS)].join(".")}.ip6.arpa`]) {
    expect(text.match(t), t).toBe(false)
    expect(text.replace(t), t).toBe(t)
    expect(events.match({ SourceIp: A, Command: t, Body: t, HeadersMap: { [t]: [t] } }), t).toEqual([])
  }
  for (const user of ["mycaseyops", "caseyops2", "用户caseyops"]) expect(events.match({ SourceIp: A, User: user }), user).toEqual([])
  expect(events.match({ SourceIp: A, HeadersMap: { caseyops: ["1"] } })).toEqual([])
  // These are what it always selected.
  expect(events.match({ SourceIp: A, User: "caseyops" })).not.toEqual([])
  expect(events.match({ SourceIp: V4 })).not.toEqual([])
})

it("long texts of parts of these take time in proportion", () => {
  const ms = (text: string) => {
    const started = performance.now()
    lib.maskOut(text)
    return performance.now() - started
  }
  for (const part of ["1.", "1-", "1_", "a-", "a--", "0-", "-", "--1", "1.0.", "[dot]", "1[dot]", "(.)", "1(.)", "{", "192_0_2_", "c000020a", "c000020a ", DIGITS, `${DIGITS} `, "2.0.0.1.0.d.b.8.", "2001-db8-", "2001-db8--", "caseyop", "caseyops", "用户casey", "casey用", "0xc", "20261230", "0a0200c0 ", "198.51.100.", "198_51.100.7_", "198.198.51.100.7.", "%207.100.51.198"]) {
    const of = (n: number) => `${part.repeat(Math.ceil(n / part.length))}g`
    ms(of(20_000))
    expect(ms(of(200_000)), part).toBeLessThan(Math.max(ms(of(25_000)), 5) * 30)
  }
}, 120_000)
