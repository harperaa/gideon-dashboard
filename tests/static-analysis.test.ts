import { describe, expect, it } from "vitest"
import { annotationText } from "@/lib/analysis"
import { analysisSortValue } from "@/lib/analysis-list"
import { readArtifact } from "@/lib/artifacts"
import { toLiveEvent } from "@/lib/live"
import { buildMatcher } from "@/lib/purge/core"
import { describeFile, MAX_IOCS, MAX_STRING_CHARS, MAX_STRINGS, riskLevel, staticOf, staticScore } from "@/lib/static-analysis"
import type { GideonEvent } from "@/lib/types"
import { evilEvent, JS_URL, SCRIPT } from "./payloads"

// The `Static` object of an artifact-analysis event: untrusted, so checked field by field.

const SHA = "ab".repeat(32)
const FULL = {
  fileType: "ELF 64-bit", mimeType: "application/x-elf", size: 2048,
  sha256: SHA, sha1: "cd".repeat(20), md5: "ef".repeat(16), ssdeep: "3:AbC+/d:EfG",
  entropy: 6.5, strings: ["/bin/sh", "chmod"], stringsTotal: 40,
  iocs: { urls: ["hxxp://files[.]example[.]net/"], ips: ["192[.]0[.]2[.]1"], domains: ["example[.]test"], keywords: ["crontab"] },
  riskScore: 72, riskReasons: ["Downloads a file"],
}

describe("staticOf", () => {
  it("reads every field of the contract", () => {
    const s = staticOf({ Static: FULL })!
    const all = (items: string[], total = items.length) => ({ items, total })
    const { stringsTotal, iocs, ...rest } = FULL
    expect(s).toEqual({
      ...rest,
      strings: all(FULL.strings, stringsTotal),
      iocs: { urls: all(iocs.urls), ips: all(iocs.ips), domains: all(iocs.domains), keywords: all(iocs.keywords) },
      riskReasons: all(FULL.riskReasons),
    })
  })

  it("finds the fields in another case, as gideon writes other event fields", () => {
    expect(staticOf({ Static: { FileType: "x", SHA1: "CD".repeat(20), IOCs: { URLs: ["u"], IPs: ["i"] }, RiskScore: 5 } })).toMatchObject({
      fileType: "x", sha1: "cd".repeat(20), riskScore: 5, iocs: { urls: { items: ["u"] }, ips: { items: ["i"] } },
    })
  })

  it("is null when missing, malformed or without anything to show", () => {
    for (const v of [undefined, null, "x", 1, true, [], [FULL], {}, { other: 1 }, { stringsTotal: 9 }]) expect(staticOf({ Static: v })).toBeNull()
    expect(
      staticOf({
        Static: {
          fileType: {}, mimeType: 5, size: -1, sha256: JS_URL, sha1: SHA, md5: "zz".repeat(16), ssdeep: SCRIPT, entropy: 9, strings: "abc", stringsTotal: "9",
          iocs: [{ type: "url", value: "x" }], riskScore: "72", riskReasons: { a: 1 },
        },
      }),
    ).toBeNull()
  })

  it("leaves out only the parts that are wrong", () => {
    const s = staticOf({ Static: { ...FULL, size: NaN, entropy: "6", riskScore: 101, strings: [1, null, "", {}, "ok"], stringsTotal: -4, iocs: { urls: [["x"], "u"], ips: "x" } } })!
    expect(s).toMatchObject({ size: null, entropy: null, riskScore: null, md5: FULL.md5, strings: { items: ["ok"], total: 1 } })
    expect(s.iocs).toMatchObject({ urls: { items: ["u"], total: 1 }, ips: { items: [], total: 0 }, domains: { items: [] } })
    for (const riskScore of [-1, Infinity, null]) expect(staticOf({ Static: { ...FULL, riskScore } })!.riskScore).toBeNull()
  })

  it("isn't confused by prototype keys", () => {
    expect(staticOf({ Static: JSON.parse('{"__proto__":{"riskScore":90},"constructor":"x"}') })).toBeNull()
  })

  it("caps the lists and the texts, and keeps the totals", () => {
    const s = staticOf({
      Static: {
        fileType: "f".repeat(10_000),
        strings: Array.from({ length: 20_000 }, () => "s".repeat(5_000)),
        stringsTotal: 7, // fewer than were sent
        iocs: { urls: Array.from({ length: 3_000 }, (_, i) => `u${i}`) },
        riskReasons: Array.from({ length: 3_000 }, () => "r".repeat(5_000)),
      },
    })!
    expect(s.strings.items).toHaveLength(MAX_STRINGS)
    expect(s.strings.total).toBe(20_000)
    expect(Math.max(...s.strings.items.map((x) => x.length))).toBe(MAX_STRING_CHARS)
    expect(s.strings.items[0].endsWith("…")).toBe(true)
    expect([s.iocs.urls.items.length, s.iocs.urls.total]).toEqual([MAX_IOCS, 3_000])
    expect(s.riskReasons.items).toHaveLength(20)
    expect(s.fileType).toHaveLength(300)
    expect([MAX_STRINGS, MAX_STRING_CHARS]).toEqual([500, 200])
  })

  it("never cuts a character in half", () => {
    const [cut] = staticOf({ Static: { strings: ["x".repeat(198) + "😀😀"] } })!.strings.items
    expect(cut).toBe("x".repeat(198) + "…")
    expect(staticOf({ Static: { strings: ["y".repeat(200)] } })!.strings.items[0]).toBe("y".repeat(200))
  })
})

describe("static analysis elsewhere", () => {
  it("rates the score and sorts by it, without a score as empty", () => {
    expect([0, 24, 25, 74, 75, 100].map(riskLevel)).toEqual(["low", "low", "medium", "medium", "high", "high"])
    expect(staticScore({ Static: { riskScore: 71.6 } })).toBe(72)
    expect(analysisSortValue("score", evilEvent({ Static: FULL }))).toBe(72)
    for (const Static of [undefined, "x", { riskScore: "5" }]) expect(analysisSortValue("score", evilEvent({ Static }))).toBeNull()
  })

  it("completes what the event says about the file, never replaces it", () => {
    const s = staticOf({ Static: FULL })!
    const own = readArtifact({ SHA256: "11".repeat(32), MD5: "22".repeat(16), Size: 5, Source: "http_body", Stored: true })
    expect(describeFile(own, s)).toMatchObject({ sha256: "11".repeat(32), md5: "22".repeat(16), size: 5, source: "http_body", stored: true, sha1: FULL.sha1, ssdeep: FULL.ssdeep, mimeType: FULL.mimeType })
    expect(describeFile(null, s)).toMatchObject({ sha256: SHA, size: 2048, stored: null })
  })

  it("is kept in live events, found by the search and covered by the purge", () => {
    const e = evilEvent({ Msg: "Artifact analysis", Static: { ...FULL, strings: ["needle-in-strings"] } })
    const live = toLiveEvent(e)
    expect(live?.event.Static).toEqual(e.Static)
    expect(live).not.toHaveProperty("extra")
    expect(toLiveEvent({ ...e, Static: "x" })?.event).not.toHaveProperty("Static")
    expect(annotationText(e)).toEqual(expect.arrayContaining(["example[.]test", FULL.sha1, "crontab"]))
    const ids = { ips: [], usernames: [], userAgents: [], strings: ["needle-in-strings"] }
    expect(buildMatcher(ids).match(e as unknown as Parameters<ReturnType<typeof buildMatcher>["match"]>[0])).toEqual(["strings"])
    expect(buildMatcher(ids).match({ ...e, Static: undefined } as unknown as GideonEvent & Record<string, unknown>)).toEqual([])
  })
})
