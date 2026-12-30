import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"

// A listed value directly beside base64 with another one in it. Its letters and digits can as well
// be base64, so where the one ends and the other starts can't be told: both are masked.

let own: Own
let lib: typeof import("@/lib/server/always-mask")
beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  const lists = { ips: ["203.0.113.9", "192.0.2.10", "2001:db8::10"], hostnames: ["host.example.com", "nasbox"], usernames: ["caseyops", "al"] }
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(lists))
  lib = await import("@/lib/server/always-mask")
})
afterAll(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
const seen = (text: string) => {
  const out = lib.maskOut(text)
  expect(lib.resolveText(out)).toBe(text)
  return plainMasks(out)
}
const VALUES = ["203.0.113.9", "192.0.2.10", "2001:db8::10", "host.example.com", "nasbox", "caseyops"]
const IN_BASE64 = ["100.64.0.1", "192.0.2.10", "caseyops", "ssh caseyops@host.example.com", "x 203.0.113.9 y"]

it("leaves nothing of either readable", () => {
  for (const said of IN_BASE64) for (const pad of ["", "="]) {
    const base64 = Buffer.from(said).toString("base64").replace(/=+$/, "")
    for (const value of VALUES) for (const text of [`${base64}${pad}${value}`, `${value}${base64}${pad}`, `${value}${base64}${pad}${value}`]) {
      const out = seen(`before ${text} after`)
      expect(out, text).toMatch(/^before \S+ after$/)
      // At most the end of a value that is always shown.
      expect(out.slice(7, -6), text).toMatch(/^(?:\*{3}\.\*{3}\.\*{3}\.(?:9|10)|\*{4}:…:10|\*{4}(?:\.com)?|…yops|\*{3}|=)+$/)
    }
  }
})

it("a username of two letters is masked as a whole value only, also beside an encoded character", () => {
  expect(seen("al")).toBe("…l")
  for (const text of [String.raw`al\n`, "al%00", String.raw`\x00al`, "al al", "al=1"]) expect(seen(text)).toBe(text)
})

it("changes nothing for other words, values and base64", () => {
  const base64 = Buffer.from("100.64.0.1").toString("base64")
  const other = Buffer.from("hello world").toString("base64")
  expect(seen(`${other}192.0.2.10`)).toBe(`${other}***.***.***.10`)
  expect(seen(`${other}.192.0.2.77 ${base64} 192.0.2.77`)).toBe(`${other}.192.0.2.77 *** 192.0.2.77`)
  expect(seen(`${base64} host.example.com 192.0.2.101 nasboxes x`)).toBe("*** ****.com 192.0.2.101 nasboxes x")
  expect(seen(`/a/${base64}/192.0.2.10`)).toMatch(/^\/a\/.*10$/)
})
