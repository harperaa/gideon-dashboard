import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { buildMatcher, buildTextMatcher } from "@/lib/purge/core"
import { addressList, findMaskedV4, findMaskedV6 } from "@/lib/server/mask-addresses"
import { setup, type Own } from "./always-mask-fixture"
import { B, ev, http, iso } from "./thread-events"

// Listed IPv4 addresses that are written as numbers in other ways than four decimal ones, or
// within an IPv6 address. Programs that are given an address accept these.

const IP = "203.0.113.9"
const list = addressList([IP, "198.51.100.0/24", "2001:db8::10"])
/** What is masked in the text. */
const found = (text: string) => {
  const v6 = findMaskedV6(text, list)
  // What is masked already is not looked at again.
  const rest = v6.map((s, i) => text.slice(v6[i - 1]?.to ?? 0, s.from) + " ".repeat(s.to - s.from)).join("") + text.slice(v6.at(-1)?.to ?? 0)
  return [...v6, ...findMaskedV4(rest, list)].sort((a, b) => a.from - b.from).map((s) => text.slice(s.from, s.to))
}

const NUMBERS = ["3405803785", "0xcb007109", "0XCB007109", "0x00cb007109", "031300070411", "0xcb.0.0x71.9", "0xcb.0x0.0x71.0x9", "0313.0.0161.011", "203.0.113.011", "00313.0.113.9", "203.0.00161.9", "203.00.113.9", "0000313.0.113.00011", "203.0.28937", "203.28937", "0xcb.0x7109", "203.0.0x7109", "0xcb[.]0[.]0x71[.]9", "0xcb%2E0%2E0x71%2E9"]
const WITHIN_V6 = ["::ffff:cb00:7109", `::ffff:${IP}`, "2002:cb00:7109::1", "2002:CB00:7109:1:2:3:4:5", "64:ff9b::cb00:7109", `64:ff9b::${IP}`, "64:ff9b:0:0:0:0:cb00:7109", "::cb00:7109", `::${IP}`, "0:0:0:0:0:0:cb00:7109"]

describe("a listed address", () => {
  it.each(NUMBERS)("as %s", (form) => {
    for (const before of ["", " ", "http://", "user@", "ip=", "\n", "\\n", "\\x0a", "%20", "%0A", "word_", "(", "ip-", "\x1b[31m"]) {
      for (const after of ["", " ", "/a", ":8080", ".", ", ", "\n", "\\n", "%20", "_80", ")", "-x"]) expect(found(before + form + after), JSON.stringify(before + form + after)).toEqual([form])
    }
    expect(found(`${form} ${form},${form}`)).toEqual([form, form, form])
  })
  it.each(WITHIN_V6)("within %s", (form) => {
    for (const [before, after] of [["", ""], ["http://[", "]:80/"], ["at ", "."], ["\\x0a", "\\n"], ["", "%eth0"]]) expect(found(before + form + after), before + form + after).toEqual([form + (after === "%eth0" ? after : "")])
  })
  it("that ends in two colons, before a full stop", () => {
    for (const form of ["2002:CB00:7109::", "2002:c633:6407::"]) for (const after of [".", "...", ". Then", ".\n"]) expect(found(`from ${form}${after}`), form + after).toEqual([form])
    expect(found("from 2002:cb00:7108::. Then")).toEqual([])
  })
  it("of a range, where the text is surely an address", () => {
    for (const text of ["0xc6.0x33.0x64.7", "0306.063.0144.07", "198.51.100.0311", "00306.51.100.9", "198.51.0144.9", "2002:c633:6407::1", "64:ff9b::c633:6407", "0xc6336407", "0XC6336407"]) expect(found(text)).toEqual([text])
    for (const text of ["3325256711", "c6336407", "198.51.25607", "198.3367943", "0xc6336507", "0xc63364070"]) expect(found(text)).toEqual([])
  })
  it("of a range as one number with 0x, up to 65,536 addresses", () => {
    for (const [range, isFound] of [["198.51.0.0/16", true], ["198.50.0.0/15", false]] as const) {
      const wide = addressList([range])
      expect(findMaskedV4("at 0xc6336407 now", wide).length > 0, range).toBe(isFound)
      expect(findMaskedV4("at 0xc6.0x33.0x64.7 now", wide)).toHaveLength(1)
    }
  })
})

it("other numbers are left alone", () => {
  for (const text of [
    "3405803784", "3405803786", "34058037850", "13405803785", "3405803785123", "1.3405803785", "3405803785.25", "a3405803785", "3405803785b", "0xcb00710", "0xcb0071090", "0xcb00710a", "cb0071090x", "00xcb007109", "443", "8080", "9", "28937", "203", "v203.0.2", "203.0.113", "0", "0x0", "0x", "0x.0x.0x.0x",
    "1767000000", "1767000000123", "2026.01.02.03", "0xcb.0.0x71.9.1", "1.0xcb.0.0x71.9", "0313.0.0161.019", "0400.0.0.1", "203.0.113.012", "00314.0.113.9", "203.0.113.019", "version 1.02.03", "0.0125", "10:20:30.012", "+1 (203) 011-3009",
    "2002:cb00:7108::1", "2003:cb00:7109::1", "64:ff9c::cb00:7109", "::1", "::", "::9", "1::cb00:7109", "2001:db8::cb00:7109", "12:34:56",
  ]) expect(found(text), text).toEqual([])
})

it("short numbers and versions are left alone, though programs read an address in them", () => {
  const own = addressList(["192.0.2.10", "192.0.0.1", "192.0.1.5"])
  for (const text of ["at 192.1 now", "version 192.0.1", "price 192.261", "192.0.522"]) {
    expect(findMaskedV4(text, own).map((s) => s.ip), text).toEqual(text === "192.0.522" ? ["192.0.2.10"] : [])
  }
})

it("a purge selects none of these", () => {
  const ids = { ips: [IP], usernames: [], userAgents: [], strings: [] }
  // An address within an IPv6 one, written with dots, was always found, and one with only zeros more than usual.
  for (const text of [...NUMBERS.filter((n) => n !== "203.00.113.9"), "2002:cb00:7109::1", "64:ff9b::cb00:7109", "::cb00:7109"]) {
    if (found(text).length) expect(buildTextMatcher(ids).match(text), text).toBe(false)
    expect(buildMatcher(ids).match({ SourceIp: B, Command: text }), text).toEqual([])
  }
})

describe("time", () => {
  it("grows with the length of the text and no faster", () => {
    for (const part of ["1", "0", "0x", "0x1", "1.", "0x1.", "\\x31", "%31", "%20", "3405803785 ", "3405803785", "2002:cb00:7109::1 ", "::", "1:"]) {
      const ms = (length: number) => {
        const text = `${part.repeat(Math.ceil(length / part.length))}g`
        const started = performance.now()
        found(text)
        return performance.now() - started
      }
      ms(20_000)
      expect(ms(200_000), part).toBeLessThan(Math.max(ms(25_000), 5) * 30)
    }
  })
})

describe("in answers", () => {
  let own: Own
  beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}))
  afterEach(() => {
    own.cleanup()
    vi.restoreAllMocks()
  })
  it("of the routes, and back again", async () => {
    const all = [...NUMBERS, ...WITHIN_V6]
    const T = Date.now() - 60_000
    own = await setup({
      events: [ev({ ID: "s-1", DateTime: iso(T), SourceIp: B, Command: `wget ${all.join(" ")}`, User: "3405803785" }), http({ ID: "r-1", DateTime: iso(T), SourceIp: B, RequestURI: `/?u=http://${NUMBERS[0]}/`, Body: all.map(encodeURIComponent).join("&"), UserAgent: Buffer.from(`at ${NUMBERS[1]} and ${NUMBERS[0]}`).toString("base64") })],
      env: { DASHBOARD_OWNER_IDENTIFIERS: "" },
    })
    fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: [IP] }))
    for (const url of ["/api/events?range=all", "/api/stats?range=all", "/api/insights/session?id=s-1", `/api/threads/events?range=all&ip=${B}`]) {
      const text = plainMasks(await (await own.call(url)).text())
      for (const form of all) expect(text.toLowerCase(), `${url}: ${form}`).not.toContain(form.toLowerCase())
      expect(text).not.toContain(Buffer.from(NUMBERS[0]).toString("base64").slice(0, 8))
      expect(text).toContain("***.***.***.9")
    }
    const { maskOut, resolveText } = await import("@/lib/server/always-mask")
    for (const form of all) expect(resolveText(maskOut(`a ${form} b`))).toBe(`a ${form} b`)
    // Numbers of the dashboard's own are no text.
    expect(maskOut({ bytes: 3405803785 })).toEqual({ bytes: 3405803785 })
  })
})
