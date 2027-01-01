import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"

// Two kinds of listed values that could be read although production (c7f0a6f) masks them, or most of
// them. All values are made up.

const IP6 = "1b4d::9"
const USER = "zqbiig@mail.org"
const TEXT = "zqbiii"
const HOST = ["zqbiih", "net"]

let own: Own
let maskOut: (text: string) => string
let resolveText: (text: string) => string
beforeAll(async () => {
  const root = path.join(process.cwd(), ".tmp")
  fs.mkdirSync(root, { recursive: true })
  own = await setup({ events: [], root, env: { DASHBOARD_OWNER_IDENTIFIERS: "", DASHBOARD_OWNER_DEFAULTS: "false" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: [IP6, "7f31:5::3", "4142:43::8"], hostnames: [HOST.join("."), "1fzq.example.net"], usernames: [USER] }))
  fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), `strings: [${TEXT}]\n`)
  vi.resetModules()
  ;({ maskOut, resolveText } = await import("@/lib/server/always-mask"))
})
afterAll(() => own.cleanup())

function expectMask(text: string, mask: string) {
  const out = maskOut(text)
  expect(plainMasks(out), text).toBe(mask)
  expect(resolveText(out)).toBe(text)
}

const hex = (c: string) => c.charCodeAt(0).toString(16)
const percent = (s: string) => [...s].map((c) => `%${hex(c)}`).join("")
const slashed = (s: string) => [...s].map((c) => `\\x${hex(c)}`).join("")

// %%31%62 says %1b, which was then read as a code of its own, and the address had lost its first digits.
describe("a listed IPv6 address in codes right behind a percent sign", () => {
  describe.each(["%", "&#x25;", "&#37;", "%25", "\\x25", "\\u0025"])("written as %s", (sign) => {
    it.each([
      ["percent-coded", percent(IP6)], ["in \\x codes", slashed(IP6)],
      ["with only its first two digits coded", "%31%62" + IP6.slice(2)], ["the same as \\x", "\\x31\\x62" + IP6.slice(2)],
      ["with only its second digit coded", "1%62" + IP6.slice(2)], ["the same as \\x", "1\\x62" + IP6.slice(2)],
      ["with only its first digit coded", "%31" + IP6.slice(1)], ["the same as \\x", "\\x31" + IP6.slice(1)],
    ])("%s", (_, written) => expectMask(sign + written, `${sign}****:…:9`))
  })

  it("is masked as the reported texts are in production", () => {
    expectMask("%%31%62%34%64%3a%3a%39", "%****:…:9")
    expectMask("%1%624d::9", "%****:…:9")
  })

  it("is masked with other first digits that are a code: of a control character, and of a letter", () => {
    expectMask(`%${percent("7f31:5::3")}`, "%****:…:3")
    expectMask(`%${percent("4142:43::8")}`, "%****:…:8")
  })

  it("goes for a host name too", () => expectMask(`%${percent("1fzq")}.example.net`, "%****.net"))

  it("is masked beside one whose codes are encoded twice", () => {
    expectMask(`%${percent(IP6)} ${percent(percent(IP6))}`, "%****:…:9 ****:…:9")
    // The last digit is encoded twice, and the first ones are not.
    expectMask(`%${percent(IP6.slice(0, -1))}%25%33%39`, "%****:…:9")
  })

  it("leaves one that is not listed", () => {
    for (const text of [`%${percent("1b4d::8")}`, "%1%624e::9", `&#x25;${percent("1b4c::9")}`]) expect(maskOut(text)).toBe(text)
  })
})

// The username ends only where the listed text starts, and the host took "mail.org" and the text for its
// labels. Production masks the username and the text, and leaves the host.
describe("a listed username with a domain, a listed text and a listed host in a row", () => {
  const ALIKE = [..."\u2027\uff0e\u2024\u00b7\u2219\u3002"]
  describe.each(["&#x2e;", "\\u002e", "&#46;", "\\x2e", "%2e", "."])("with %s before the host", (dot) => {
    it.each(ALIKE.map((c) => [`U+${hex(c).padStart(4, "0")}`, c]))("and %s in it", (_, c) => {
      const text = `${USER}${TEXT}${dot}${HOST.join(c)}`
      const out = plainMasks(maskOut(text))
      for (const part of ["zqbii", "mail", "org"]) expect(out).not.toContain(part)
      expectMask(text, "****.net")
      expectMask(`see ${text} now`, "see ****.net now")
    })

    it("and an ordinary dot in it", () => expectMask(`${USER}${TEXT}${dot}${HOST.join(".")}`, "****.net"))
  })

  it("leaves a name that only looks like the username, and what is not joined to the host", () => {
    expectMask(`zqbiix@mail.org${TEXT}&#x2e;${HOST.join("\u2027")}`, "zqbiix@****.net")
    expectMask(`${USER}x ${HOST.join("\u2027")}`, `${USER}x ****.net`)
  })
})
