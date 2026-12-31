import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"

// Values directly beside each other in a text with codes or base64: one reading can take the start
// of one for the end of the one before it. Then nothing of either stays.

const LISTS = {
  version: 1, ips: ["203.0.113.9", "192.0.2.10", "198.51.100.0/24", "100.64.0.0/10", "2001:db8::10", "2001:db8:5::/48", "fe80::/64"],
  hostnames: ["host.example.com", "nasbox"], usernames: ["caseyops", "bob"],
}
const FULL = "2001:db8:5:1:2:3:4:7"
/** Each with a part of it that no mask shows. */
const VALUES: [value: string, part: string][] = [
  ["2001:db8::10", "db8"], [FULL, "db8"], ["2001:db8:5::7", "db8"], ["fe80::1", "80::"], ["64:ff9b::c000:20a", "ff9b"], ["203.0.113.9", "0.113"], ["198.51.100.7", "51.100"], ["7.0.64.100.in-addr.arpa", "64.100"], ["0xc000020a", "00020a"],
  ["host.example.com", "example"], ["caseyops", "seyo"],
]

let own: Own
let lib: typeof import("@/lib/server/always-mask")
beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
  lib = await import("@/lib/server/always-mask")
})
afterAll(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
function seen(text: string): string {
  const out = lib.maskOut(text)
  expect(lib.resolveText(out), text).toBe(text)
  return plainMasks(out)
}

describe("values with a code or base64 beside them", () => {
  it.each([
    [`${FULL}%02001:db8::10:2001:db8:5::7%00`, ["db8"]],
    [`fe80::%1b0xc000020afe80::x%31`, ["c000020a", "fe80"]],
    [`a%31 fe80::%1b0xc000020afe80::x\\x07%0b`, ["c000020a", "fe80"]],
    ["Y2FzZXlvcHM=203.0.113.9.64:ff9b::c000:20a", ["113", "ff9b", "c000"]],
    ["Y2FzZXlvcHM=2001:db8:5::7.7.0.64.100.in-addr.arpa", ["db8", "64.100", ".100"]],
    ["Y2FzZXlvcHM=198.51.100.7.0.64.100.in-addr.arpa", ["51.100", "64.100"]],
    ["203.0.113.9\\\\x1fe80::12001:db8::10", ["113", "80::", "db8"]],
    [`2001:db8:5::7\\\\x1fe80::1192.0.2.10`, ["db8", "80::", "0.2"]],
  ])("%s", (text, parts) => {
    const out = seen(text)
    for (const part of parts) expect(out, part).not.toContain(part)
  })

  // Known, and as it always was: behind these a number in hex, or an address that starts with two
  // digits, still shows, for its first digit is the last one of the escape. So do some values with nothing at all between them.
  const HEX = "0xc000020a"
  // Two values with a short escape between them, and a third one behind.
  it.each<[escape: string, shows: string[]]>([["%0", [HEX]], ["\\x0", [HEX]], ["\\\\x1", [HEX, "64:ff9b::c000:20a"]], ["%1b", []], ["\\0", []], ["%02", []]])("in a row, with %j between them", (escape, shows) => {
    const bad: string[] = []
    for (const [a, partA] of VALUES) for (const [b, partB] of VALUES) for (const [glue, c, partC] of [["", "", ""], [":", "2001:db8:5::7", "db8"], [".", "203.0.113.9", "0.113"]]) {
      if (shows.includes(b)) continue
      for (const [before, after] of [["", "%00"], ["x=", "%1b[0m"]]) {
        const text = `${before}${a}${escape}${b}${glue}${c}${after}`
        const out = seen(text)
        const left = [partA, partB, partC].filter((part) => part && out.includes(part))
        if (left.length) bad.push(`${text}: ${out}`)
      }
    }
    expect(bad).toEqual([])
  })
})

it("what is beside a value and no other one stays", () => {
  for (const [text, out] of [
    ["http%3A%2F%2F203.0.113.9:8080/a%2Fb", "http%3A%2F%2F***.***.***.9:8080/a%2Fb"],
    ["%20203.0.113.9.443 %31", "%20***.***.***.9.443 %31"],
    ["a%2Fb 2001:db8::10:8080", "a%2Fb ****:…:10:8080"],
    ["%5B2001:db8::10%5D:db8:1:2", "%5B****:…:10%5D:db8:1:2"],
  ]) expect(seen(text)).toBe(out)
})

it("long texts of these take time in proportion", () => {
  const ms = (text: string) => {
    const started = performance.now()
    lib.maskOut(text)
    return performance.now() - started
  }
  for (const part of [`${FULL}%02001:db8::10:`, "203.0.113.9%31.", "fe80::%1b0xc000020a", "Y2FzZXlvcHM=203.0.113.9.64:ff9b::c000:20a,"]) {
    const of = (n: number) => `${part.repeat(Math.ceil(n / part.length))}g`
    ms(of(10_000))
    expect(ms(of(100_000)), part).toBeLessThan(Math.max(ms(of(12_500)), 5) * 30)
  }
}, 60_000)
