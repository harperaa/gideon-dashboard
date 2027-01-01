import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"
import production from "./mask-zone-dot-prod.json"

// A listed IPv6 address behind one with a zone, and a listed host behind that with a look-alike
// dot, in a text with a coded word. Production (c7f0a6f) masks all three. The second address was
// only found once the first was a mask, and by then the host had taken its last digit as a label.
// All values are made up.

const LOCAL6 = "fe80::3d50:7:9"
const IP6 = "2001:db8:3d4f:7::9"
const IP4 = "192.0.2.181"
const HOST = "zqcnfb.example.net"
const USER = "zqaaab"
const CODED = " %68ello"

/** What can be between the zone and the second address. */
const BEHIND_ZONE = { "a colon": ":", "a percent-coded colon": "%3a", "a colon as \\x": "\\x3a", "a colon as \\u": "\\u003a", "a full-width colon": "\uff1a", "a dot": "." }
/** Every character that is read as one dot, but for the dot itself. */
const ALIKE_DOTS = [..."\uff0e\u2024\ufe52\u00b7\u06d4\u2022\u2027\u2219\u22c5\u3002\u30fb\ua4f8\ufe12\uff61\uff65"]
const percent = (c: string) => [...Buffer.from(c)].map((b) => `%${b.toString(16)}`).join("")
const escaped = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`
const WRITINGS: [string, (c: string) => string][] = [["plain", (c) => c], ["percent-coded", percent], ["percent-coded twice", (c) => percent(c).replaceAll("%", "%25")], ["as \\u", escaped]]

let own: Own
let maskOut: (text: string) => string
let resolveText: (text: string) => string
beforeAll(async () => {
  const root = path.join(process.cwd(), ".tmp")
  fs.mkdirSync(root, { recursive: true })
  own = await setup({ events: [], root, env: { DASHBOARD_OWNER_IDENTIFIERS: "", DASHBOARD_OWNER_DEFAULTS: "false" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: [LOCAL6, IP6, IP4], hostnames: [HOST], usernames: [USER] }))
  fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), "ips: []\n")
  vi.resetModules()
  ;({ maskOut, resolveText } = await import("@/lib/server/always-mask"))
})
afterAll(() => own.cleanup())

/** Nothing of the listed values may be left, not even the start of one. */
function expectMasked(text: string) {
  const out = maskOut(text)
  for (const part of ["fe80", "3d50", "2001", "3d4f", "192.0", "zqcnfb", "example", USER]) expect(plainMasks(out), text).not.toContain(part)
  expect(resolveText(out)).toBe(text)
}

describe.each(Object.entries(BEHIND_ZONE))("a zone with %s behind it", (_, sign) => {
  describe.each(WRITINGS)("and a look-alike dot before the host, %s", (_, write) => {
    it.each(ALIKE_DOTS.map((c) => [escaped(c), c]))("%s", (_, c) => expectMasked(`${LOCAL6}%eth0${sign}${IP6}${write(c)}${HOST}${CODED}`))
  })

  // Production leaves the start of the second address here too, unless the colon is a full-width one.
  it("is masked before an ordinary dot", () => expectMasked(`${LOCAL6}%eth0${sign}${IP6}.${HOST}${CODED}`))

  it("is masked before two dots in one, a listed username and another word", () => {
    for (const rest of [`\u2025${HOST}`, `\uff0e${USER}`, `%ef%bc%8e${USER}`, "\uff0ehello", "\\uff0ehello"]) expectMasked(`${LOCAL6}%eth0${sign}${IP6}${rest}${CODED}`)
  })

  it("is masked without a coded word", () => {
    for (const dot of [".", "\uff0e", "%ef%bc%8e", "\\uff0e"]) expectMasked(`${LOCAL6}%eth0${sign}${IP6}${dot}${HOST}`)
  })
})

// ./mask-zone-dot-prod.json is what production (c7f0a6f) makes of each.
describe("at least as masked as in production", () => {
  /** What can be read, without the masks. */
  const shown = (text: string) => text.replaceAll("****:…:9", "").replaceAll("****.net", "")
  /** Whether all of `part` is in `whole`, in that order. */
  const isWithin = (part: string, whole: string) => {
    let at = 0
    for (const c of whole) if (c === part[at]) at++
    return at === part.length
  }
  it.each(Object.entries(production))("%s", (text, was) => {
    const out = plainMasks(maskOut(text))
    expect(isWithin(shown(out), shown(was)), `${out}, and in production ${was}`).toBe(true)
    expect(out).not.toMatch(/2001|db8|3d4f/)
  })
})

// Here only the other values tell where the IPv6 address ends, and the host takes its last digits with them.
describe("an IPv6 address with nothing, or a zone that goes on, before the next value", () => {
  it.each([
    `${LOCAL6}${IP4}\uff0e${HOST}`, `${LOCAL6}${IP4}%ef%bc%8e${HOST}`, `${LOCAL6}${IP4}\\uff0e${HOST}`, `${LOCAL6}${IP4}.${HOST}`, `${IP6}${IP4}\uff0e${HOST}`,
    `${IP6}%en0_${IP6}\uff0e${HOST}`, `${IP6}%en0_${IP6}-${HOST}`, `${LOCAL6}%eth0\uff0e${LOCAL6}%eth0${IP6}`,
  ])("%s", (text) => {
    expectMasked(text)
    expectMasked(`${text}${CODED}`)
  })
})

it("shows the same as before of what is beside the values", () => {
  expect(plainMasks(maskOut(`${LOCAL6}%eth0:${IP6}\uff0ehello${CODED}`))).toBe("****:…:9:****:…:9\uff0ehello %68ello")
  expect(plainMasks(maskOut(`${LOCAL6}%eth0:${IP6}\uff0e${USER}${CODED}`))).toBe("****:…:9:****:…:9\uff0e…aab %68ello")
})

it("finds an address whose first digits are in the zone of one that is not listed", () => {
  expect(plainMasks(maskOut(`fe80::1%eth0_${IP6}\uff0e${USER}${CODED}`))).toBe("fe80::1%eth0_****:…:9\uff0e…aab %68ello")
  expect(plainMasks(maskOut(`${IP6}%eth0.fe80::1%eth0${LOCAL6}%eth0${CODED}`))).toBe("****:…:9.fe80::1%eth0****:…:9 %68ello")
})

it("finds an address with a digit before it and its own last one in the mask behind it", () => {
  const out = plainMasks(maskOut(`hello%ef%bd%a59${IP6}${IP4}%00x-%2e${HOST}`))
  for (const part of ["2001", "3d4f", "192.0"]) expect(out).not.toContain(part)
})

it("leaves no sign of a zone whose name a host took for a label", () => {
  expect(plainMasks(maskOut(`${IP6}%en0_${IP6}%en0%25ef%25b9%2592${HOST}`))).not.toMatch(/%(?!en0_)/)
})

it("leaves addresses that are not listed behind a zone", () => {
  for (const text of ["fe80::3d50:7:8%eth0:2001:db8:3d4f:7::8\uff0ezqother.example.org %68ello", "fe80::1%eth0.2001:db8::1 %68ello"]) expect(maskOut(text)).toBe(text)
})

it("finds the second address also when the first is not listed, or has another zone", () => {
  for (const zone of ["eth0", "en0", "wlan1", "lo", "interface0000001", "interface00000012"]) {
    expect(plainMasks(maskOut(`fe80::1%${zone}:${IP6}\uff0e${HOST}${CODED}`)), zone).not.toContain("3d4f")
    expectMasked(`${LOCAL6}%${zone}:${IP6}\uff0e${HOST}${CODED}`)
  }
})
