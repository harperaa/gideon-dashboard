import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import os from "node:os"
import path from "node:path"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { OtxProblem } from "@/lib/otx"
import { publicIp } from "@/lib/server/otx/public-ip"
import { MARKER } from "./always-mask-fixture"
import { endless, fakeClock, json, KEY, LISTS, pause, pub, SENSOR, standIn, until, withOtx, type WithOtx } from "./otx-util"
import { cpu } from "./perf/timed"
import { ev, iso } from "./thread-events"

// What may be sent to OTX, and where. Every check looks at what the stand-in received.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const HASH = "ab".repeat(32)
let on: WithOtx
let logged: string[]
beforeEach(() => {
  logged = []
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(" ")))
})
afterEach(async () => {
  vi.useRealTimers()
  await on?.close()
  vi.restoreAllMocks()
})

describe("public addresses", () => {
  // Real public ones are of a resolver and a registry, and are never sent anywhere.
  it.each(["8.8.8.8", "100.63.255.255", "100.128.0.0", "172.32.0.1", "198.20.0.1", "2620:4f:7fff::1", "2a00::1"])("%s is one", (ip) => expect(publicIp(ip)).toBe(ip))
  it.each([
    ["private", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "fd00::1", "fc00::1"],
    ["loopback and unspecified", "127.0.0.1", "0.0.0.0", "0.1.2.3", "::1", "::"],
    ["link-local", "169.254.1.1", "fe80::1", "fe80::1%en0", "febf::1", "fec0::1"],
    ["shared", "100.64.0.1", "100.127.255.255"],
    ["documentation", "192.0.2.1", "198.51.100.1", pub(1), "2001:db8::1", "3fff::1"],
    ["benchmarks", "198.18.0.1", "198.19.255.255", "2001:2::1"],
    ["multicast and reserved", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255", "ff02::1", "4000::1", "100::1"],
    ["protocols and relays", "192.0.0.8", "192.88.99.1", "192.175.48.1", "2620:4f:8000::1"],
    ["IPv4 inside IPv6", "::ffff:8.8.8.8", "::ffff:808:808", "::8.8.8.8", "::808:808", "2002:808:808::1", "64:ff9b::808:808", "64:ff9b::8.8.8.8", "64:ff9b:1::808:808", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2a00::5efe:808:808", "2a00::200:5efe:808:808", "2a00::8.8.8.8"],
    ["no address", "", "8.8.8", "08.8.8.8", "8.8.8.8/32", " 8.8.8.8", "8.8.8.8\n", "example.com", "134744072", "0x8080808"],
  ])("%s: none is", (_, ...ips) => {
    for (const ip of ips) expect(publicIp(ip), ip).toBeNull()
  })
  it("come out in one spelling", () => {
    expect(publicIp("2A00:0000:0:0::0001")).toBe("2a00::1")
    expect(publicIp("2001:DB8:0::1", true)).toBe("2001:db8::1")
    expect(publicIp("192.0.2.1", true)).toBeNull()
  })
})

describe("listed values", () => {
  const URL6 = "2001:db8:7::9"
  const cases: [string, Parameters<typeof withOtx>[0], string][] = [
    ["an address in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: pub(9) } }, pub(9)],
    ["a range in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.0/28" } }, pub(9)],
    ["an address on the list", { lists: { ips: [pub(9)] } }, pub(9)],
    ["a range on the list", { lists: { ips: ["203.0.113.8/30"] } }, pub(9)],
    ["an IPv6 range on the list", { lists: { ips: ["2001:db8:7::/48"] } }, URL6],
    ["another spelling of an address", { lists: { ips: [URL6] } }, "2001:0DB8:0007:0:0::9"],
    ["a mask-only address", { lists: { maskOnlyIps: [SENSOR, pub(9)] } }, pub(9)],
    ["a mask-only range", { lists: { maskOnlyIps: ["203.0.113.0/28"] } }, pub(9)],
    ["the sensor", {}, SENSOR],
    ["an address under host names", { lists: { hostnames: [pub(9)] } }, pub(9)],
    ["an address in the purge file", { purge: `ips:\n  - ${pub(9)}\n` }, pub(9)],
    ["a range in the purge file", { purge: "ips:\n  - 203.0.113.0/28\n" }, pub(9)],
    ["a string in the purge file", { purge: `strings:\n  - "${pub(9)}"\n` }, pub(9)],
    ["a string with the address in it", { purge: `strings:\n  - "from ${pub(9)} port"\n` }, pub(9)],
    ["a hash among the strings", { purge: `strings:\n  - ${HASH}\n` }, HASH],
    ["a hash in capitals", { purge: `strings:\n  - ${HASH.toUpperCase()}\n` }, HASH],
    ["a part of a hash", { purge: `strings:\n  - ${HASH.slice(0, 12)}\n` }, HASH],
    ["a hash with characters in it that don't show", { purge: `strings:\n  - "${["\u3164", "\u200b", "\u0085", "\u0335"].map((c, i) => HASH.slice(i * 16, i * 16 + 16) + c).join("")}"\n` }, HASH],
    ["a hash with one such character in it and another beside it", { purge: `strings:\n  - "a\u3164${HASH.slice(0, 9)}\u00ad${HASH.slice(9)}"\n` }, HASH],
    ["an address with one in it and another beside it", { purge: `strings:\n  - "7\u3164203.0\u00ad.113.9"\n` }, pub(9)],
    ["the same under usernames", { lists: { usernames: ["7\u3164203.0\u00ad.113.9"] } }, pub(9)],
    ["a hash in pairs with colons", { purge: `strings:\n  - "${HASH.match(/../g)!.join(":")}"\n` }, HASH],
    ["a hash in groups with blanks", { purge: `strings:\n  - "file ${HASH.match(/.{8}/g)!.join(" ").toUpperCase()}"\n` }, HASH],
    ["a hash in bytes, as a user agent", { purge: `userAgents:\n  - "${HASH.match(/../g)!.map((b) => `0x${b}`).join(", ")}"\n` }, HASH],
    ["a part of a hash with dashes, as a username", { lists: { usernames: [HASH.slice(0, 16).match(/../g)!.join("-")] } }, HASH],
    ["a hash between Hangul fillers", { purge: `strings:\n  - "a\u3164${HASH}\u3164b"\n` }, HASH],
    ["a hash as a username", { lists: { usernames: [HASH] } }, HASH],
    ["a hash in full-width characters", { purge: `strings:\n  - "${[...HASH].map((c) => String.fromCodePoint(c.charCodeAt(0) + 0xfee0)).join("")}"\n` }, HASH],
    ["an address in the dashboard's environment", { env: { DASHBOARD_PUBLIC_URL: `https://${pub(9)}:3000` } }, pub(9)],
    ["an IPv6 address in a URL of the environment", { env: { GIDEON_CANARY_URL: `http://[${URL6}]:2117` } }, URL6],
    ["a private address", {}, "10.1.2.3"],
    ["a shared address", {}, "100.64.1.1"],
    ["a documentation address", {}, "198.51.100.7"],
    ["a mapped address", {}, `::ffff:${pub(9)}`],
    ["a 6to4 address", {}, "2002:cb00:7109::1"],
    ["something else", {}, "example.com"],
  ]
  it.each(cases)("%s never leaves", async (_, options, value) => {
    on = await withOtx(options)
    expect(on.client.gate().problems).toEqual([])
    expect(on.client.gate().pass(value)).toBeNull()
    expect(await on.client.lookupIp(value)).toEqual({ kind: "refused" })
    expect(on.client.pageOf(value, on.client.gate())).toBeUndefined()
    expect(await on.counts.knownPulses([value])).toEqual({})
    expect(on.otx.seen).toEqual([])
    // The same setup lets others through.
    expect(await on.client.lookupIp(pub(77))).toMatchObject({ kind: "answer" })
    expect(on.client.gate().pass("cd".repeat(32))).toBe("cd".repeat(32))
    expect(on.otx.asked()).toEqual([pub(77)])
  })

  // The same address in every way a list can have it, and in every category of the lists.
  const MINE6 = "2001:db8:7::9"
  const FULL6 = "2001-0db8-0007-0000-0000-0000-0000-0009"
  const NOTATIONS: [string, string][] = [
    ["dashes", "ip-203-0-113-9.example.net"], ["underscores", "ip_203_0_113_9.example.net"], ["reverse DNS", "9.113.0.203.in-addr.arpa"], ["dashes, backwards", "9-113-0-203.static.example.net"],
    ["leading zeros", "203.000.113.009"], ["zeros without dots", "h203000113009.example.net"], ["hexadecimal", "ip-cb007109.example.net"], ["one number", "3405803785"],
    ["6to4", "2002:cb00:7109::1"], ["NAT64", "64:ff9b::cb00:7109"], ["mapped", "::ffff:cb00:7109"], ["IPv4-compatible", "::cb00:7109"], ["inside a global IPv6 address", "2001:db8:5::cb00:7109"], ["decimal in an IPv6 address", "2001:db8:5::203:0:113:9"],
    ["octal parts", "0313.0.0161.011"], ["octal parts with blanks", "0313 0 0161 011"], ["octal parts with a prefix", "0o313-0o0-0o161-0o11"], ["one octal number", "031300070411"], ["one octal number with a prefix", "0o31300070411"],
    ["one hexadecimal number with a prefix", "0xcb007109"], ["bytes with blanks", "cb 00 71 09"], ["bytes with a prefix", "0xcb 0x00 0x71 0x09"], ["bytes with a prefix and commas", "0xcb, 0x00, 0x71, 0x09"], ["bytes with a prefix and dots", "0xcb.0x00.0x71.0x09"],
    ["bytes with dashes", "cb-00-71-09"], ["bytes with colons", "cb:00:71:09"], ["bytes with colons, backwards", "09:71:00:cb"], ["bytes without zeros", "cb.0.71.9"], ["two groups", "cb00:7109"], ["escaped bytes", "\\xcb\\x00\\x71\\x09"], ["encoded bytes", "%cb%00%71%09"],
    ["mixed bases", "0xcb.0.0161.9"], ["three numbers", "203.0.28937"], ["two numbers", "203.28937"], ["the letter x", "203x0x113x9"], ["blanks around the dots", "203 . 0 . 113 . 9"], ["commas", "203, 0, 113, 9"], ["slashes", "203/0/113/9"], ["words for the dots", "203 dot 0 (dot) 113[dot]9"],
    ["digits of another script", "\u0662\u0660\u0663.\u0660.\u0661\u0661\u0663.\u0669"], ["6to4 in reverse DNS", `${"2002cb00710900000000000000000001".split("").reverse().join(".")}.ip6.arpa`],
  ]
  const IN_TEXT: [string, string][] = [
    ["brackets", "203[.]0[.]113[.]9"], ["a user agent", "probe-203-0-113-9/1.0"], ["invisible characters", "203.0.\u200b113.\u{e0101}9"], ["marks on the digits", "203\u0301.0.1\u03351\u20dd3.9"],
    ["Hangul fillers", "203.0\u3164.113.\uffa09"], ["words with Hangul fillers for blanks", "7\u3164203.0.113.9\u31647"], ["control characters", "203.0\u0085.113\ufffd.9"],
    ["dashes, with one character inside and another before a digit", "203-0\u00ad-113-9\u31647"], ["the same within a number", "7\u3164203-0-11\u00ad3-9\u31647"], ["bytes in the same way", "7\u3164cb-0\u00ad0-71-09\u31647"], ["one number in the same way", "7\u3164cb\u00ad007109\u31647"], ["a range in the same way", "7\u3164203.0\u00ad.113.0/28\u31647"],
    ["an escape character before a digit, and another character inside", "7\x1b203.0.\u00ad113.1 - 203.0.113.30\x1b7"], ["the same with a colour", "7\x1b[31m203.0.\u00ad28937\x1b[31m7"], ["colours", "203\x1b[31m.0.11\x1b[0m3.9"],
    ["full-width characters", "\uff12\uff10\uff13\uff0e\uff10\uff0e\uff11\uff11\uff13\uff0e\uff19"], ["digits in circles", "\u2461\u24ea\u2462.\u24ea.\u2460\u2460\u2462.\u2468"], ["middle dots", "203\u00b70\u00b7113\u00b79"], ["full-width characters with one that doesn't show", "\uff12\uff10\uff13.0.\u200b\uff11\uff11\uff13.\uff19"],
    ["a range", "203.0.113.0/28"], ["a range with blanks", "203.0.113.0 / 28"], ["a range from one to another", "203.0.113.1 - 203.0.113.30"], ["a range of the last number", "203.0.113.1-20"], ["the same in words", "203.0.113.1 to 20"], ["ranges of more numbers", "203.0.110-113.1-20"],
    ["a netmask", "203.0.113.0/255.255.255.240"], ["a netmask after a blank", "203.0.113.0 netmask 255.255.255.240"], ["a wildcard", "203.0.113.0 0.0.0.15"], ["octal parts of a range", "0313.0.0161.0/28"],
    ["the beginning, with dashes", "203-0-113-"], ["the beginning, with dots", "at 203.0.113. and more"], ["three numbers of four", "203.0.113"], ["a star", "203.0.113.*"], ["a zone", "113.0.203.in-addr.arpa"], ["a 6to4 range", "2002:cb00:7109::/48"],
    ["a netmask in hexadecimal", "203.0.113.0 netmask 0xfffffff0"], ["the same after a slash", "203.0.113.0/fffffff0"], ["a range in hexadecimal", "cb007100/28"], ["a range as one number", "3405803776/28"], ["more last numbers", "203.0.113.1,5,9"], ["ranges of more last numbers", "203.0.113.1, 5-10, 20"],
  ]
  const NOTATIONS6: [string, string][] = [
    ["dashes in full", `${FULL6}.example.net`], ["dashes, shortened", "ip-2001-db8-7--9.example.net"], ["no separators", "h20010db8000700000000000000000009"],
    ["reverse DNS", `${FULL6.replaceAll("-", "").split("").reverse().join(".")}.ip6.arpa`], ["a zone of reverse DNS", `${"20010db80007".split("").reverse().join(".")}.ip6.arpa`],
    ["blanks", FULL6.replaceAll("-", " ")], ["bytes", FULL6.replaceAll("-", "").match(/../g)!.join(":")], ["a range from one to another", "2001:db8:7::1 - 2001:db8:7::ff"],
    ["one number", BigInt(`0x${FULL6.replaceAll("-", "")}`).toString()], ["backwards", FULL6.replaceAll("-", "").split("").reverse().join("")], ["digits backwards, with dots", FULL6.replaceAll("-", "").split("").reverse().join(".")],
    ["groups backwards", FULL6.split("-").reverse().join(":")], ["bytes backwards", FULL6.replaceAll("-", "").match(/../g)!.reverse().join("-")],
  ]
  /** These have all of 203.0.113.0/24, so there is no other address in it to let through. */
  const WHOLE = /\*|^113\.|203.0.113(?:[.-](?!\d)|$)/
  const as = (text: string): [string, Parameters<typeof withOtx>[0]][] => [
    ["a host name", { lists: { hostnames: [text] } }], ["a username", { lists: { usernames: [text] } }], ["the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: `${pub(191)},${text}` } }],
    // In JSON, a backslash is one in YAML too.
    ["a purge string", { purge: `strings:\n  - ${JSON.stringify(text)}\n` }], ["a purge username", { purge: `usernames:\n  - ${JSON.stringify(text)}\n` }], ["a purge user agent", { purge: `userAgents:\n  - ${JSON.stringify(text)}\n` }],
    ["the dashboard's own environment", { env: { EXAMPLE_SETTING: text } }],
  ]
  it.each([
    ...NOTATIONS.map(([name, text]) => [name, text, pub(9)] as const), ...IN_TEXT.map(([name, text]) => [name, text, pub(9)] as const), ...NOTATIONS6.map(([name, text]) => [`IPv6: ${name}`, text, MINE6] as const),
  ])("a list has the address in another notation: %s", async (_, text, value) => {
    let checked = 0
    for (const [where, options] of as(text)) {
      // There, three numbers alone are taken for a version.
      if (where.startsWith("the dashboard") && text === "203.0.113") continue
      if (where === "the environment" && text.includes(",")) continue // that is several entries
      on = await withOtx(options)
      // Not every category takes every text; one that is refused can't be on a list.
      if (!on.client.gate().problems.length) {
        checked++
        expect(await on.client.lookupIp(value), where).toEqual({ kind: "refused" })
        expect(on.otx.seen, where).toEqual([])
        // In bytes, 20:01:0d:b8 is an IPv4 address as well, and every address of the examples begins with it.
        for (const other of [...(/^20:01:|-01-20$/.test(text) ? [] : ["2001:db8:77::1"]), ...(WHOLE.test(text) ? [] : [pub(77)])]) expect(on.client.gate().pass(other), where).toBe(other)
      }
      await on.close()
    }
    // Most categories refuse an escape character.
    expect(checked).toBeGreaterThanOrEqual(text.includes("\x1b") ? 1 : 3)
  })

  it.each(["2001:db8:5::cb00:7109", "2001:db8:cb00:7109::1", "2001:db8:5::203:0:113:9"])("an IPv6 address that has a listed IPv4 address in it never leaves: %s", async (value) => {
    for (const ip of [pub(9), "203.0.113.8/30"]) {
      on = await withOtx({ lists: { ips: [ip] } })
      expect(await on.client.lookupIp(value), ip).toEqual({ kind: "refused" })
      expect(await on.client.lookupIp("2001:db8:5::77")).toMatchObject({ kind: "answer" })
      expect(on.otx.asked()).toEqual(["2001:db8:5::77"])
      await on.close()
    }
  })

  // What the masking finds as an address that programs read too (mask-number-forms.test.ts), this check finds as well.
  it.each([
    "3405803785", "0xcb007109", "0XCB007109", "0x00cb007109", "031300070411", "0xcb.0.0x71.9", "0xcb.0x0.0x71.0x9", "0313.0.0161.011", "203.0.113.011", "00313.0.113.9", "203.0.00161.9", "203.00.113.9", "0000313.0.113.00011",
    "203.0.28937", "203.28937", "0xcb.0x7109", "203.0.0x7109", "0xcb[.]0[.]0x71[.]9", "0xcb%2E0%2E0x71%2E9", "::ffff:cb00:7109", "2002:CB00:7109:1:2:3:4:5", "64:ff9b:0:0:0:0:cb00:7109", `64:ff9b::${pub(9)}`, "0:0:0:0:0:0:cb00:7109",
  ])("%s mentions the address that programs read in it, and no other", async (form) => {
    const { mentionedIn } = await import("@/lib/server/otx/mentions")
    for (const [before, after] of [["", ""], ["http://", "/a"], ["from ", ", then"], ["ip=", "."], ["%20", "%20"], ["\\x0a", "\\n"], ["(", ")"], ["7\u3164", "\u31647"]]) {
      const has = mentionedIn([before + form + after])
      expect(has(pub(9)), before + form + after).toBe(true)
      expect(has(pub(77)), before + form + after).toBe(false)
      expect(has("2001:db8:77::1"), before + form + after).toBe(false)
    }
  })

  it.each(["(", "[(", "{\\", "\\", "1,", "203.0.113.1,", "1", "\u0661", "1-", "1.", ":", "a:", "::1 ", "203.0.113.", "1 - ", "f", "0.", "[.]", "ip6.arpa", "9.in-addr.arpa ", "1.\u200b", "1\u0301.", "\u0335", "1.\u3164", "\u3164", "1\u0085."])("a long text of %j is compared in a moment", async (part) => {
    const { mentionedIn } = await import("@/lib/server/otx/mentions")
    // Of the processor, for this machine may have a lot else to do.
    expect(await cpu(async () => expect(mentionedIn([part.repeat(Math.floor((200 * 1024) / part.length)), pub(9)])(pub(9))).toBe(true))).toBeLessThan(5000)
  }, 60_000)

  it("an entry of which nothing shows is in no value", async () => {
    on = await withOtx({ purge: 'strings:\n  - "\u3164\u3164\u3164\u3164"\n  - "\u200b\u200b\u200b\u200b"\n' })
    expect(on.client.gate().problems).toEqual([])
    expect(on.client.gate().pass(pub(77))).toBe(pub(77))
    expect(on.client.gate().pass(HASH)).toBe(HASH)
  })

  it("entries that stand next to each other are read one by one", async () => {
    const { mentionedIn } = await import("@/lib/server/otx/mentions")
    const has = mentionedIn(["7", "203.0.\u200b113.9", "7"])
    expect(has(pub(9))).toBe(true)
    expect(has(pub(97))).toBe(false)
  })

  it("this machine's own addresses are compared in the same way", async () => {
    on = await withOtx({ env: { DASHBOARD_PUBLIC_URL: "https://ip-203-0-113-42.example.net", EXAMPLE_ANY: "0.0.0.0/0" } })
    vi.spyOn(os, "networkInterfaces").mockReturnValue({ en0: [{ address: "2002:cb00:7129::1", family: "IPv6" }] } as never)
    fs.writeFileSync(on.file("llm.json"), JSON.stringify({ global: { host: "http://43.113.0.203.in-addr.arpa:11434" } }))
    for (const ip of [pub(41), pub(42), pub(43), "2001:db8::cb00:712a"]) expect(await on.client.lookupIp(ip), ip).toEqual({ kind: "refused" })
    expect(on.otx.seen).toEqual([])
    expect(await on.client.lookupIp(pub(77))).toMatchObject({ kind: "answer" })
  })

  it("nor do this machine's addresses and those in the dashboard's settings", async () => {
    on = await withOtx()
    vi.spyOn(os, "networkInterfaces").mockReturnValue({ en0: [{ address: pub(41), family: "IPv4" }, { address: "2001:db8::41", family: "IPv6" }] } as never)
    fs.writeFileSync(on.file("alerts.json"), JSON.stringify({ rules: [{ value: pub(44) }], channels: [{ url: `https://${pub(42)}/hook` }] }))
    fs.writeFileSync(on.file("llm.json"), JSON.stringify({ global: { host: `http://${pub(43)}:11434` } }))
    for (const ip of [pub(41), "2001:db8::41", pub(42), pub(43)]) expect(await on.client.lookupIp(ip), ip).toEqual({ kind: "refused" })
    expect(on.otx.seen).toEqual([])
    expect(await on.client.lookupIp(pub(44))).toMatchObject({ kind: "answer" }) // a rule names attackers
    fs.writeFileSync(on.file("alerts.json"), "{")
    expect(on.client.gate().problems).toEqual(["config_bad"])
    expect(await on.client.lookupIp(pub(44))).toEqual({ kind: "refused" })
  })

  it("a mask from the browser that stands for one never leaves", async () => {
    const mine = pub(9)
    const events = [
      ev({ DateTime: iso(Date.now() - 9000), ID: "s-mine", SourceIp: mine, Command: "id" }),
      ev({ DateTime: iso(Date.now() - 8000), ID: "s-other", SourceIp: pub(77), Command: "id" }),
    ]
    on = await withOtx({ events, lists: { ips: [mine] } })
    const { maskOut } = await import("@/lib/server/always-mask")
    const { linkForm } = await import("@/lib/mask-ref")
    const mask = maskOut(mine)
    expect(mask).not.toContain(mine)
    for (const ip of [mask, linkForm(mask), mine]) {
      const q = encodeURIComponent(ip)
      for (const url of [`/api/insights/ip?ip=${q}`, `/api/threads/attacker?range=all&ip=${q}`, `/api/events?range=all&withStats=1&ip=${q}`, `/api/threads?range=all&ip=${q}`, `/api/otx/counts?detail=1&ips=${q}`]) {
        const { otx } = await on.own.get<{ otx?: object }>(url)
        expect(otx ?? {}, url).toEqual({})
      }
    }
    await on.own.get("/api/insights/session?id=s-mine")
    await pause(100)
    expect(on.otx.seen).toEqual([])
    // Nor does one that the browser names itself: only what is in the log is looked up.
    await on.own.get(`/api/otx/counts?ips=${pub(78)}`)
    await on.own.get(`/api/insights/ip?ip=${pub(79)}`)
    await pause(100)
    expect(on.otx.seen).toEqual([])
    expect(on.own.sent.join("\n")).not.toContain(mine)
    expect(on.own.sent.join("\n")).not.toMatch(MARKER)
  })
})

describe("lists that are not in order", () => {
  const big = JSON.stringify({ ...LISTS, usernames: Array.from({ length: 30_000 }, (_, i) => `example-user-${i}`) })
  const cases: [string, Parameters<typeof withOtx>[0], (on: WithOtx) => void, OtxProblem[]][] = [
    ["a damaged list", {}, (o) => fs.writeFileSync(o.file("owner-identifiers.json"), "{"), ["file_bad"]],
    ["a list of another shape", {}, (o) => fs.writeFileSync(o.file("owner-identifiers.json"), `{"version":1,"ips":"x"}`), ["file_bad"]],
    ["a list that is too large", {}, (o) => fs.writeFileSync(o.file("owner-identifiers.json"), big), ["file_bad"]],
    ["a list that can't be read", {}, (o) => {
      fs.rmSync(o.file("owner-identifiers.json"))
      fs.mkdirSync(o.file("owner-identifiers.json"))
    }, ["file_bad"]],
    ["a list that is gone", {}, (o) => fs.rmSync(o.file("owner-identifiers.json")), ["file_missing", "sensor_unlisted"]],
    ["a list that lost the sensor", {}, (o) => o.saveLists({ ips: [pub(9)], maskOnlyIps: [] }), ["sensor_unlisted"]],
    ["a list with a private sensor only", { lists: { maskOnlyIps: ["10.0.0.0/8"], hostnames: ["192.168.0.1", "example.com"] } }, () => {}, ["sensor_unlisted"]],
    ["a damaged purge file", {}, (o) => fs.writeFileSync(o.file("own.purge.yaml"), "ips: [1"), ["purge_bad"]],
    ["a purge file that is gone", {}, (o) => fs.rmSync(o.file("own.purge.yaml")), ["purge_missing"]],
    ["an invalid entry in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.0/99" } }, () => {}, ["env_bad"]],
    ["an address with a mistake in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.7,203.0.113.999" } }, () => {}, ["env_bad"]],
    ["an address with a letter for a number in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.7,203.O.113.9" } }, () => {}, ["env_bad"]],
    ["a part of an address in the environment",{ env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113." } }, () => {}, ["env_bad"]],
    ["an IPv6 address with a mistake in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: "2001:db8:::9" } }, () => {}, ["env_bad"]],
    ["an entry in the environment that is nothing", { env: { DASHBOARD_OWNER_IDENTIFIERS: "example-user, bad entry!" } }, () => {}, ["env_bad"]],
    ["a list that may not be read any more", {}, (o) => {
      expect(o.client.gate().problems).toEqual([]) // it is in memory by now
      fs.chmodSync(o.file("owner-identifiers.json"), 0o000)
    }, ["file_bad"]],
    ["a purge file that may not be read any more", {}, (o) => {
      expect(o.client.gate().problems).toEqual([])
      fs.chmodSync(o.file("own.purge.yaml"), 0o000)
    }, ["purge_bad"]],
    ["an environment without its list", {}, () => vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", ""), ["env_missing"]],
    ["no confirmation for the sensor", { env: { DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED: "" } }, () => {}, ["sensor_unconfirmed"]],
    ["another confirmation", { env: { DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED: "TRUE" } }, () => {}, ["sensor_unconfirmed"]],
    ["damaged settings", {}, (o) => fs.writeFileSync(o.file("otx.json"), "{}"), ["settings_bad"]],
    ["settings that are gone", {}, (o) => fs.rmSync(o.file("otx.json")), ["settings_bad"]],
    ["a damaged key", {}, (o) => fs.writeFileSync(o.file("otx.key"), "two\nlines"), ["key_bad"]],
    // Without one, the examples are no public addresses either.
    ["no stand-in", { env: { DASHBOARD_DEV_OTX_URL: "" } }, () => {}, ["no_stand_in", "sensor_unlisted"]],
    ["another host than this machine", { env: { DASHBOARD_DEV_OTX_URL: "http://127.0.0.1.example.com:80" } }, () => {}, ["no_stand_in", "sensor_unlisted"]],
  ]
  it.each(cases)("%s: nothing is sent", async (_, options, change, problems) => {
    on = await withOtx(options)
    change(on)
    expect((await on.config()).problems).toEqual(problems)
    expect(on.client.gate().pass(pub(77))).toBeNull()
    expect(on.client.gate().pass(HASH)).toBeNull()
    expect((await on.client.lookupIp(pub(77)).catch(() => ({ kind: "refused" }))).kind).not.toBe("answer")
    expect(await on.counts.pulsesOf([pub(77)])).toBeUndefined()
    expect(await on.client.testKey().catch(() => "off")).toBe("off")
    await pause(50)
    expect(on.otx.seen).toEqual([])
    expect(on.own.sent.join("\n")).not.toContain("203.0.113")
  })

  it("counts the entries that look like a mistyped address, by source and without a value", async () => {
    const broken = ["203.O.113.9", "203.0.113.999", "203.0.113"]
    const names = ["example.com", "node7.example.net", "203.0.113.example.org", "192.0.2.io", "9.113.0.203.in-addr.arpa", "ip-203-0-113-9.example.net", "3com.example", "caseyops", "k8s", "4.example"]
    on = await withOtx({ lists: { hostnames: [...broken, ...names], usernames: ["203.0.113.4l", "caseyops"] }, purge: "usernames:\n  - example-user\nstrings:\n  - 203.0.113.256\n  - \"2001:db8:::9\"\n  - \"00:00:5e:00:53:01\"\n  - \"12:34:56\"\n  - version 1.2.3\n" })
    expect(await on.config()).toMatchObject({ problems: [], broken: { env: 0, file: 4, purge: 2 } })
    expect(on.own.sent.join("\n")).not.toMatch(/203\.|2001:db8/)
    // The others are told apart by the list they are on. In the environment only their form says what they are.
    vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", [...broken, ...names].join(","))
    expect(await on.config()).toMatchObject({ problems: ["env_bad"], broken: { env: 3 } })
    expect(on.client.gate().pass(pub(77))).toBeNull()
    vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", names.join(","))
    expect(await on.config()).toMatchObject({ problems: [], broken: { env: 0 } })
  })

  describe("an entry that only writes a listed address in another way", () => {
    const yaml = (key: string, entries: string[]) => `${key}:\n${entries.map((e) => `  - ${JSON.stringify(e)}\n`).join("")}`
    const OTHERS = ["203.0.113.009", "ip-203.0.113.9", "me@203.0.113.9", "203.0.113.9:33", "(203.0.113.9):2222", "203.0.113.9:22", "203.0.113.9:24", "(203.0.113.9):022", "203.0.113.9:0","(203.0.113.9)", "203[.]0[.]113[.]9", "203.0.113.9.", "0xcb.0.0x71.9", "203.0.113.9\u200b", "2001:db8::9."]
    /** Where the two addresses can be listed. */
    const places: [string, { lists?: object; purge?: string; env?: Record<string, string> }][] = [
      ["the addresses", { lists: { ips: ["203.0.113.9", "2001:DB8:0::9"] } }], ["the addresses that are only masked", { lists: { maskOnlyIps: ["203.0.113.7", "203.0.113.9", "2001:db8::9"] } }],
      ["the host names", { lists: { hostnames: ["203.0.113.9"], ips: ["2001:db8::9"] } }], ["the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.9,2001:db8::9" } }],
    ]

    it.each(places)("isn't counted when that is among %s", async (_, { lists, env }) => {
      on = await withOtx({ lists: { ...lists, usernames: OTHERS }, env, purge: yaml("strings", OTHERS) })
      expect(await on.config()).toMatchObject({ problems: [], broken: { env: 0, file: 0, purge: 0 } })
      expect(on.client.gate().pass("203.0.113.9")).toBeNull()
      expect(on.client.gate().pass(pub(77))).toBe(pub(77))
      expect(on.own.sent.join("\n")).not.toMatch(/203\.|2001:db8/i)
    })

    it.each(["ips", "strings"])("isn't counted when that is among the purge file's %s", async (key) => {
      const listed = ["203.0.113.9", "2001:db8::9"]
      on = await withOtx({ lists: { usernames: OTHERS }, purge: key === "ips" ? yaml("ips", listed) + yaml("strings", OTHERS) : yaml("strings", [...listed, ...OTHERS]) })
      expect(await on.config()).toMatchObject({ problems: [], broken: { env: 0, file: 0, purge: 0 } })
    })

    it("is counted when that isn't listed, or only in a range", async () => {
      on = await withOtx({ lists: { ips: ["203.0.113.0/28", "2001:db8::/64"], usernames: OTHERS }, purge: yaml("strings", OTHERS) })
      expect(await on.config()).toMatchObject({ problems: [], broken: { file: OTHERS.length, purge: OTHERS.length } })
    })

    it("is counted when it could name another one, has a mistake in it or names more", async () => {
      const wrong = ["203.0.113.999", "203.0.113", "203.0.113.", "203.O.113.9", "203.0.113.9l", "l203.0.113.9", "203.0.113.09x", "203.0.113.9-20", "203.0.113.9*", "203.0.113.010", "203.0.113.9.1", "1.203.0.113.9", "203.0.113.0:24", "(203.0.113.0):024", "203.0.113.0:25", "203.0.113.16:28", "203.0.113.9:32", "203.0.113.010:29", "203.0.113.012:30", "2001:db8:::9", "2001:db8::9::", "2001:db8:0:0:0:0:0:0:9"]
      on = await withOtx({ lists: { ips: ["203.0.113.0", "203.0.113.16", "203.0.113.9", "203.0.113.10", "203.0.0.113", "2001:db8::9"], usernames: wrong }, purge: yaml("strings", wrong) })
      expect(await on.config()).toMatchObject({ problems: [], broken: { file: wrong.length, purge: wrong.length } })
    })

    it("still counts in the environment, where it blocks everything", async () => {
      on = await withOtx({ lists: { ips: ["203.0.113.9"] }, env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.9,203.0.113.009" } })
      expect(await on.config()).toMatchObject({ problems: ["env_bad"], broken: { env: 1, file: 0, purge: 0 } })
      expect(on.client.gate().pass(pub(77))).toBeNull()
    })
  })

  it("no list at all: nothing is sent, and the shared range is no entry", async () => {
    on = await withOtx({ key: null, env: { DASHBOARD_OWNER_IDENTIFIERS: "", GIDEON_PURGE_FILE: "" } })
    fs.rmSync(on.file("owner-identifiers.json"))
    on.client.setKey(KEY)
    expect(on.client.gate().problems).toEqual(["no_entries", "sensor_unlisted"])
    fs.writeFileSync(on.file("owner-identifiers.json"), JSON.stringify({ version: 1, ips: [], hostnames: [], usernames: [] }))
    expect(on.client.gate().problems).toEqual(["no_entries", "sensor_unlisted"])
    expect(await on.client.lookupIp(pub(77))).toEqual({ kind: "refused" })
    expect(on.otx.seen).toEqual([])
  })

  it("a list that was seen once is remembered, also when it came after the key and the key was replaced", async () => {
    on = await withOtx({ key: null, env: { GIDEON_PURGE_FILE: "" } })
    const list = fs.readFileSync(on.file("owner-identifiers.json"), "utf8")
    fs.rmSync(on.file("owner-identifiers.json"))
    on.client.setKey(KEY)
    expect(on.client.gate().problems).toEqual(["sensor_unlisted"])
    fs.writeFileSync(on.file("owner-identifiers.json"), list)
    expect(on.client.gate().problems).toEqual([])
    on.client.setKey("another-example-key")
    fs.rmSync(on.file("owner-identifiers.json"))
    expect(on.client.gate().problems).toContain("file_missing")
    // Removing the key starts over.
    on.client.removeKey()
    on.client.setKey(KEY)
    expect(on.client.gate().problems).not.toContain("file_missing")
  })
})

describe("the key", () => {
  const post = (body: unknown) => on.own.post<Record<string, unknown>>("/api/config/otx", body)

  it("is set, tested, replaced and removed, and is in no answer, log or other file", async () => {
    on = await withOtx({ key: null })
    expect(await on.config()).toEqual({ set: false, problems: [], broken: { env: 0, file: 0, purge: 0 }, paused: false, down: false, retryAt: null })
    expect((await post({ action: "test" })).body).toMatchObject({ result: "off" })
    expect(on.otx.seen).toEqual([])
    expect((await post({ action: "set", key: KEY })).body).toMatchObject({ set: true, problems: [] })
    expect(fs.statSync(on.file("otx.key")).mode & 0o777).toBe(0o600)
    expect(fs.statSync(on.file("otx.json")).mode & 0o777).toBe(0o600)
    expect((await post({ action: "test" })).body).toMatchObject({ result: "ok", status: { set: true } })
    expect(on.otx.seen).toEqual([{ method: "GET", url: "/api/v1/users/me", body: "", headers: { "x-otx-api-key": KEY, accept: "application/json", "user-agent": "node", host: expect.any(String), connection: "close" } }])
    await post({ action: "set", key: "another-example-key" })
    await post({ action: "test" })
    expect(on.otx.seen[1].headers["x-otx-api-key"]).toBe("another-example-key")

    for (const url of ["/api/config/core", "/api/config/masking", "/api/notebook", "/api/purge/count", "/api/alerts/history", "/api/events?range=all"]) await on.own.call(url)
    const files = fs.readdirSync(on.own.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== "otx.key")
    const all = [...on.own.sent, ...logged, ...files.map((f) => fs.readFileSync(path.join(f.parentPath, f.name), "utf8"))].join("\n")
    for (const secret of [KEY, KEY.slice(0, 8), "another-example-key", "example-user\""]) expect(all).not.toContain(secret)

    expect((await post({ action: "remove" })).body).toMatchObject({ set: false })
    expect(fs.readdirSync(on.own.dir).filter((f) => f.startsWith("otx"))).toEqual([])
    expect(await on.client.lookupIp(pub(77))).toEqual({ kind: "off" })
    expect(on.otx.seen).toHaveLength(2)
  })

  it.each(["", "short", "with space in it", "line\nbreak-key", "ends-with-one\n", "tab\tin-the-key", "bell\u0007-in-it", "schlüssel-key", "x".repeat(257), 12345678, null])("refuses %j", async (key) => {
    on = await withOtx({ key: null })
    const { status, body } = await post({ action: "set", key })
    expect(status).toBe(400)
    if (typeof key === "string" && key) expect(JSON.stringify(body)).not.toContain(key)
    expect(fs.existsSync(on.file("otx.key"))).toBe(false)
  })

  it("leaves nothing of a write that a crash cut off: when it is set, removed, and when the server starts", async () => {
    on = await withOtx({ key: null })
    const left = on.file("otx.key.0123456789ab.tmp")
    const others = [on.file("otx.key.notes.tmp"), on.file("alerts.json.0123456789ab.tmp")]
    for (const f of others) fs.writeFileSync(f, "x")
    const { cleanUp } = await import("@/lib/server/otx/store")
    for (const work of [() => on.client.setKey("another-example-key"), () => on.client.removeKey(), cleanUp]) {
      fs.writeFileSync(left, KEY)
      work()
      expect(fs.existsSync(left)).toBe(false)
    }
    for (const f of others) expect(fs.existsSync(f)).toBe(true)
    expect(fs.readFileSync("src/instrumentation.ts", "utf8")).toMatch(/otx\/store"\)[^]*cleanUp\(\)/)
  })

  it("is changed by the dashboard's own pages only", async () => {
    on = await withOtx()
    const { POST } = await import("@/app/api/config/otx/route")
    const others: Record<string, string>[] = [{ origin: "https://example.com", "content-type": "application/json" }, { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "text/plain" }]
    for (const headers of others) {
      expect((await POST(new Request("http://localhost/api/config/otx", { method: "POST", headers, body: JSON.stringify({ action: "remove" }) }))).status).toBeGreaterThanOrEqual(403)
    }
    expect((await post({ action: "other" })).status).toBe(400)
    expect(on.client.gate().set).toBe(true)
  })

  it("is removed while a request is on its way: the request ends, and its answer counts for nothing", async () => {
    on = await withOtx()
    on.otx.reply = endless
    const result = on.client.lookupIp(pub(77))
    while (!on.otx.seen.length) await pause(5)
    on.client.removeKey()
    expect(await result).toEqual({ kind: "off" })
    expect(fs.existsSync(on.file("otx.json"))).toBe(false)
  })

  it("goes to no other host on a redirect", async () => {
    on = await withOtx()
    const other = await standIn()
    try {
      for (const status of [301, 302, 303, 307, 308]) {
        on.otx.reply = json("", status, { Location: `${other.url}/api/v1/users/me` })
        expect(await on.client.lookupIp(pub(77))).toEqual({ kind: "unavailable", answered: true })
        expect(await on.client.testKey()).toBe("unavailable")
      }
      expect(other.seen).toEqual([])
    } finally {
      await other.close()
    }
  })

  it("gives the result of a test in words of its own", async () => {
    on = await withOtx()
    const secret = "text of the other side"
    const cases: [number, unknown, string][] = [
      [401, { detail: secret }, "rejected"], [403, secret, "rejected"], [429, secret, "limited"], [500, secret, "unavailable"], [404, { username: secret }, "invalid"], [200, "<html>", "invalid"], [200, { username: 1 }, "invalid"], [200, { username: `${secret}<b>\u202e` }, "ok"],
    ]
    for (const [status, body, result] of cases) {
      on.client.setKey(KEY)
      on.otx.reply = json(body, status)
      const answer = await on.client.testKey()
      expect([status, answer]).toEqual([status, result])
    }
    await post({ action: "test" })
    expect([...on.own.sent, ...logged].join("\n")).not.toContain(secret)
    expect(logged.join("\n")).not.toContain(KEY)
  })
})

describe("requests", () => {
  // gc() for this file only, without a flag for the whole test run.
  setFlagsFromString("--expose-gc")
  const gc = runInNewContext("gc") as () => void

  it("end after 15 s although the answer goes on, after a garbage collection too", async () => {
    on = await withOtx()
    on.otx.reply = endless
    fakeClock()
    let result: unknown
    void on.client.lookupIp(pub(77)).then((r) => (result = r))
    while (!on.otx.seen.length) await pause(5)
    await pause(100)
    for (let i = 0; i < 3; i++) {
      gc()
      await pause(5)
    }
    await vi.advanceTimersByTimeAsync(14_900)
    await pause(100)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(100)
    await until(() => result !== undefined, "the end of the request")
    expect(result).toEqual({ kind: "unavailable", answered: false })
  })

  it("end when the answer switches protocols", async () => {
    on = await withOtx()
    on.otx.reply = (req) => void req.socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n")
    let result: unknown
    void on.client.lookupIp(pub(77)).then((r) => (result = r))
    await until(() => result !== undefined, "the end of the request")
    expect(result).toEqual({ kind: "unavailable", answered: false })
    on.otx.reply = json({ username: "example-user" })
    expect(await on.client.testKey()).toBe("ok")
  })

  it("take no more than 4 MiB, and nothing that is no JSON object", async () => {
    on = await withOtx()
    for (const body of [JSON.stringify({ pulse_info: { count: 0, pulses: [] }, more: "x".repeat(5 * 1024 * 1024) }), "[1]", "<html>", ""]) {
      on.otx.reply = json(body)
      expect(await on.client.lookupIp(pub(77)), body.slice(0, 40)).toEqual({ kind: "answer", status: 200, body: null })
    }
  })

  it("find a closed port and a broken connection unavailable, and say nothing about them", async () => {
    on = await withOtx()
    on.otx.reply = (req) => req.socket.destroy()
    expect(await on.client.lookupIp(pub(77))).toEqual({ kind: "unavailable", answered: false })
    await on.otx.close()
    expect(await on.client.lookupIp(pub(77))).toEqual({ kind: "unavailable", answered: false })
    expect(logged.join("\n")).not.toContain(pub(77))
    on.otx.close = async () => {}
  })

  it("in a production build go to OTX over IPv4 and HTTPS, whatever the switch for the stand-in says", async () => {
    on = await withOtx()
    vi.stubEnv("NODE_ENV", "production")
    const plain = vi.spyOn(http, "request")
    const secure = vi.spyOn(https, "request").mockImplementation(() => {
      throw new Error("not sent by a test")
    })
    // The examples are no public addresses then, so the sensor's isn't one either.
    expect(on.client.gate().problems).toEqual(["sensor_unlisted"])
    expect(await on.client.lookupIp(pub(77))).toEqual({ kind: "refused" })
    expect(secure).not.toHaveBeenCalled()
    on.saveLists({ maskOnlyIps: ["9.9.9.0/24"] })
    expect(await on.client.lookupIp("8.8.8.8")).toEqual({ kind: "unavailable", answered: false })
    expect(await on.client.testKey()).toBe("unavailable")
    expect(secure.mock.calls.map((c) => String(c[0]))).toEqual(["https://otx.alienvault.com/api/v1/indicators/IPv4/8.8.8.8/general", "https://otx.alienvault.com/api/v1/users/me"])
    for (const [, options] of secure.mock.calls) expect(options).toMatchObject({ method: "GET", family: 4, agent: false, rejectUnauthorized: true })
    expect(plain).not.toHaveBeenCalled()
    expect(on.otx.seen).toEqual([])

    vi.stubEnv("DASHBOARD_DEV_MOCK_OTX", "1")
    const { GET } = await import("@/app/api/dev/mock-otx/[...path]/route")
    const ask = () => GET(new NextRequest("http://localhost/api/dev/mock-otx/api/v1/users/me", { headers: { "x-otx-api-key": KEY } }), { params: Promise.resolve({ path: ["api", "v1", "users", "me"] }) })
    expect((await ask()).status).toBe(404)
    vi.stubEnv("NODE_ENV", "development")
    expect((await ask()).status).toBe(200)
  })

  it("are made in one place", () => {
    const files = (fs.readdirSync("src", { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
    const users = (what: RegExp) => files.filter((f) => what.test(fs.readFileSync(path.join("src", f), "utf8"))).sort()
    const client = "lib/server/otx/client.ts"
    // The other two are a sentence on the page that says where addresses go.
    expect(users(/alienvault\.com/i)).toEqual(["components/otx-card.tsx", "lib/i18n/en/otx.ts", client])
    expect(users(/https?:\/\/[^"\s]*alienvault/i)).toEqual([client])
    expect(users(/X-OTX-API-KEY/i)).toEqual(["app/api/dev/mock-otx/[...path]/route.ts", client])
    expect(users(/\breadKey\b/)).toEqual([client, "lib/server/otx/store.ts"])
    expect(users(/otx\.key|\bKEY_FILE\b.*otx/)).toEqual(["lib/server/otx/store.ts", "lib/server/purge-stores.ts"])
    expect(users(/DASHBOARD_DEV_OTX_URL/)).toEqual(["app/api/dev/mock-otx/[...path]/route.ts", client])
    // Every request in it is the one in `send`, which nothing else can call.
    const code = fs.readFileSync(path.join("src", client), "utf8")
    expect(code.match(/\.request\(/g)).toHaveLength(1)
    expect(code).not.toMatch(/\bfetch\(|export (?:async )?function send\b|export \{/)
    // Itself, the lookups of an address and of a file, a new pulse, what has only IDs in it, and the test of the key.
    expect(code.match(/\bsend\(/g)).toHaveLength(6)
  })
})
