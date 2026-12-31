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
  const lists = { ips: ["203.0.113.9", "192.0.2.10", "2001:db8::10", "2001:db8:5::/48"], hostnames: ["host.example.com", "face.example.com", "nasbox"], usernames: ["caseyops", "al", "alexander", "alex"] }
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

it("leaves nothing readable of several values in a row beside it, whichever digits belong to which", () => {
  const [ip, name] = ["192.0.2.10", "caseyops"].map((s) => Buffer.from(s).toString("base64").replace(/=+$/, ""))
  for (const text of [
    `${ip}100.64.0.102001:db8::10`,
    `2001:db8::10100.64.0.1${ip}`,
    `${name}=203.0.113.9192.0.2.10nasbox2001:db8::10`,
    String.raw`192.\00.2.1\x00012001:db8::10${name}=`,
    `${name}=192.0.2.102001:\u200bdb8::10${ip}`,
    // The shorter name in it is listed too.
    `${name}=alex%61nder`,
    String.raw`${name}=192.0.2.1\x30`,
    // An encoded digit between two of them.
    String.raw`192.0.2.10\x31203.0.113.9${ip}`,
    String.raw`2001\x3adb8::10\x31192.0.2.10${ip}`,
  ]) expect(seen(`before ${text} after`).slice(7, -6), text).toMatch(/^(?:\*{3}\.\*{3}\.\*{3}\.(?:9|10|1)|\*{4}:…:10|\*{4}|…(?:yops|nder)|\*{3}|\\x31|[=01])+$/)
})

it("masks what comes later in a word with a code beside the base64", () => {
  const base64 = Buffer.from("caseyops").toString("base64")
  const bad: string[] = []
  // The code is a part of the value next to the base64.
  for (const first of ["%3192.0.2.10", "nasbo%78"]) for (const glue of ["", ":", ".", "::"]) for (const b of ["192.0.2.10", "203.0.113.9"]) for (const c of ["::203.0.113.9", "::host.example.com", ".caseyops", "::nasbox"]) {
    const text = `x ${base64}${first},2001:db8::10${glue}${b}${c} y`
    const out = seen(text)
    if (/db8|192|203|example|casey|nas/.test(out)) bad.push(`${text}: ${out}`)
  }
  expect(bad).toEqual([])
})

it("masks a reversed address of a wide range whose in-addr.arpa is masked with the name behind it", () => {
  const file = path.join(own.dir, "owner-identifiers.json")
  const lists = JSON.parse(fs.readFileSync(file, "utf8"))
  fs.writeFileSync(file, JSON.stringify({ ...lists, ips: [...lists.ips, "100.64.0.0/10"] }))
  const base64 = Buffer.from("ssh caseyops").toString("base64")
  const arpa = "7.0.64.100.in-addr.arpa"
  try {
    for (const text of [`${arpa}.${arpa}.nasbox${base64}`, `${arpa}.${arpa}.host.example.com%31${base64}`, `${arpa}${arpa} x`, `${base64}%312001:db8:5::7.${arpa}${arpa}`]) expect(seen(text), text).not.toMatch(/64\.100/)
  } finally {
    fs.writeFileSync(file, JSON.stringify(lists))
  }
})

it("masks a host name of which an address in front of it takes the first letters", () => {
  expect(seen("2001:db8:5::7:face.example.com x")).not.toContain("example")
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

it("a name with a blank on the list changes nothing for texts without it", () => {
  const file = path.join(own.dir, "owner-identifiers.json")
  const lists = JSON.parse(fs.readFileSync(file, "utf8"))
  const [base64, other] = ["ssh caseyops@host.example.com", "hello world, nothing listed"].map((s) => Buffer.from(s).toString("base64"))
  const texts = [
    "GET /index.html 200", "from 192.0.2.10 port 22", "caseyops@host.example.com", `a ${other} b`, `a ${other}192.0.2.10 b`, `a ${base64} b`, `192.0.2.10${base64} b`,
    String.raw`192.0.2.1\x30 a`, "192.0.2.1\u200b0 a", "%63aseyops nasbox", "",
  ]
  const before = texts.map(seen)
  fs.writeFileSync(file, JSON.stringify({ ...lists, usernames: [...lists.usernames, "casey of example"] }))
  try {
    expect(texts.map(seen)).toEqual(before)
    // It is on the list now, also beside base64.
    expect(seen("by casey of example, x")).toBe("by …mple, x")
    expect(seen(`by casey of example${base64} x`)).not.toMatch(/casey|exam/)
  } finally {
    fs.writeFileSync(file, JSON.stringify(lists))
  }
})
