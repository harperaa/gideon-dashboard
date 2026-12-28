import { describe, expect, it } from "vitest"
import { alertsOf, annotationText } from "@/lib/analysis"
import { analysisSortValue } from "@/lib/analysis-list"
import { readArtifact } from "@/lib/artifacts"
import { toLiveEvent } from "@/lib/live"
import { buildMatcher } from "@/lib/purge/core"
import { describeFile, MAX_IOCS, MAX_RULES, MAX_STRING_CHARS, MAX_STRINGS, parseReport, riskLevel, staticOf, staticScore } from "@/lib/static-analysis"
import type { GideonEvent } from "@/lib/types"
import { evilEvent, JS_URL, SCRIPT } from "./payloads"

// The `Static` object of an artifact-analysis event: untrusted, so checked field by field.

const SHA = "ab".repeat(32)
const FULL = {
  fileType: "ELF 64-bit", mimeType: "application/x-elf", size: 2048,
  sha256: SHA, sha1: "cd".repeat(20), md5: "ef".repeat(16), ssdeep: "3:AbC+/d:EfG",
  entropy: 6.5, strings: ["/bin/sh", "chmod"], stringsTotal: 40,
  iocs: { urls: ["hxxp://files[.]example[.]net/"], ips: ["192[.]0[.]2[.]1"], domains: ["example[.]test"], keywords: ["crontab"] },
  riskScore: 72, riskReasons: ["Downloads a file"], riskFactors: [{ factor: "url", points: 42 }, { factor: "script", points: 30 }],
  analyzedAt: "2026-12-19T11:00:00Z", analyzerVersion: "2",
}

const all = <T>(items: T[], total = items.length) => ({ items, total })

/** As `gideon analyze` stores it. */
const REPORT = {
  schemaVersion: 1, sha256: SHA, md5: "ef".repeat(16), size: 2048, mimeType: "text/x-shellscript", truncated: true, source: "http_body",
  analyzedAt: "2026-12-19T10:00:00Z", status: "complete", bytesAnalyzed: 2048,
  fileType: { type: "script", description: "script text", script: "bash" }, entropy: 4.5,
  strings: ["/bin/sh"], stringsTruncated: true,
  iocs: [
    { type: "url", value: "hxxp://files[.]example[.]net/" }, { type: "ip", value: "192[.]0[.]2[.]1" }, { type: "domain", value: "example[.]test" },
    { type: "wallet", value: "0xabc" }, { type: "mutex", value: "m-1" }, { value: "untyped" }, { type: "url", value: 5 }, { type: "url" }, "x", null,
  ],
  rules: [{ name: "downloader", source: "builtin", description: "Downloads a file", severity: "high", strings: ["$a"] }, { name: "bare" }, { source: "no name" }, 7],
}

describe("the stored report", () => {
  it("groups its flat indicators, and shows its rules and file type object", () => {
    expect(parseReport(REPORT)).toEqual({
      fileType: "script text (bash)", mimeType: "text/x-shellscript", size: 2048, truncated: true, sha256: SHA, sha1: "", md5: REPORT.md5, ssdeep: "", entropy: 4.5,
      strings: all(["/bin/sh"]), moreStrings: true,
      iocs: {
        urls: all(["hxxp://files[.]example[.]net/"]), ips: all(["192[.]0[.]2[.]1"]), domains: all(["example[.]test"]), wallets: all(["0xabc"]),
        emails: all([]), keywords: all([]), other: all(["mutex: m-1", "untyped"]),
      },
      rules: all([{ name: "downloader", severity: "high", description: "Downloads a file" }, { name: "bare", severity: "", description: "" }]),
      riskScore: null, riskReasons: all([]), riskFactors: [], analyzedAt: REPORT.analyzedAt, analyzerVersion: "",
    })
  })

  it("reads each form of the file type", () => {
    const type = (fileType: unknown) => parseReport({ sha256: SHA, fileType })!.fileType
    expect([type({ type: "elf" }), type({ type: "script", description: "bash script", script: "bash" }), type({ script: "sh" }), type("ELF"), type({ type: 5 }), type([])]).toEqual(["elf", "bash script", "sh", "ELF", "", ""])
  })

  it("prefers its Static summary, and keeps the rules and wallets only the report has", () => {
    const s = parseReport({ ...REPORT, Static: { ...FULL, iocs: { ...FULL.iocs, emails: ["ops@example[.]test"] } } })!
    expect(s).toMatchObject({ fileType: FULL.fileType, riskScore: 72, sha1: FULL.sha1, analyzedAt: FULL.analyzedAt, analyzerVersion: "2", moreStrings: false, iocs: { wallets: { items: ["0xabc"] }, emails: { items: ["ops@example[.]test"] }, keywords: { items: ["crontab"] } } })
    expect(s.rules.items).toHaveLength(2)
    expect(parseReport({ ...REPORT, Static: "x" })?.fileType).toBe("script text (bash)")
    for (const v of [null, [], "x", {}]) expect(parseReport(v)).toBeNull()
  })

  it("caps every list", () => {
    const s = parseReport({ iocs: Array.from({ length: 5_000 }, (_, i) => ({ type: "zz", value: `${i}`.repeat(900) })), rules: Array.from({ length: 5_000 }, () => ({ name: "r".repeat(9_000) })) })!
    expect([s.iocs.other.items.length, s.iocs.other.total, s.rules.items.length, s.rules.total]).toEqual([MAX_IOCS, 5_000, MAX_RULES, 5_000])
    expect(Math.max(...s.iocs.other.items.map((x) => x.length))).toBeLessThanOrEqual(1200)
    expect(s.rules.items[0].name).toHaveLength(300)
  })
})

describe("staticOf", () => {
  it("reads every field of the summary", () => {
    const { stringsTotal, iocs, ...rest } = FULL
    expect(staticOf({ Static: FULL })).toEqual({
      ...rest,
      truncated: null, moreStrings: false, rules: all([]),
      strings: all(FULL.strings, stringsTotal),
      iocs: { urls: all(iocs.urls), ips: all(iocs.ips), domains: all(iocs.domains), keywords: all(iocs.keywords), wallets: all([]), emails: all([]), other: all([]) },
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
          iocs: [{ type: "url", value: {} }], rules: [{ name: 5 }], truncated: "yes", riskScore: "72", riskReasons: { a: 1 },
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

  it("keeps only whole score factors, and a time that is one", () => {
    const riskFactors = [{ factor: "ok", points: 5 }, { factor: SCRIPT, points: -3 }, { factor: "half", points: 1.5 }, { factor: "text", points: "9" }, { factor: 5, points: 5 }, { points: 5 }, null, "x", []]
    const s = staticOf({ Static: { ...FULL, riskFactors, analyzedAt: JS_URL, analyzerVersion: { v: 1 } } })!
    expect(s).toMatchObject({ riskFactors: [{ factor: "ok", points: 5 }, { factor: SCRIPT, points: -3 }], analyzedAt: "", analyzerVersion: "" })
    expect(staticOf({ Static: { ...FULL, analyzedAt: "0001-01-01T00:00:00Z" } })!.analyzedAt).toBe("") // unset, as Go writes it
    expect(staticOf({ Static: { ...FULL, riskFactors: "x" } })!.riskFactors).toEqual([])
    expect(staticOf({ Static: { ...FULL, riskFactors: Array(5_000).fill({ factor: "f".repeat(5_000), points: 1 }) } })!.riskFactors).toHaveLength(40)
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
    expect(s.riskReasons.items).toHaveLength(40)
    expect(s.fileType).toHaveLength(300)
    expect([MAX_STRINGS, MAX_STRING_CHARS]).toEqual([500, 256])
  })

  it("never cuts a character in half", () => {
    const [cut] = staticOf({ Static: { strings: ["x".repeat(254) + "😀😀😀"] } })!.strings.items
    expect(cut).toBe("x".repeat(254) + "😀…")
    expect(staticOf({ Static: { strings: ["y".repeat(256)] } })!.strings.items[0]).toBe("y".repeat(256))
  })
})

describe("alertsOf", () => {
  const alert = { rule: "mass_file_changes", severity: "critical", title: "Changed many files", count: 140, firstTs: "2026-12-19T10:00:00Z" }

  it("reads the alerts of a sandbox run, and tolerates wrong ones", () => {
    expect(alertsOf({ Alerts: [alert], MaxSeverity: "high" })).toEqual({ max: "high", alerts: [{ rule: alert.rule, severity: "critical", title: alert.title, count: 140, firstAt: alert.firstTs }] })
    const odd = alertsOf({ Alerts: [{ ...alert, severity: "severe", count: -1, firstTs: "0001-01-01T00:00:00Z" }, { rule: "low_one", severity: "low" }, {}, 5, null] })!
    expect(odd.max).toBe("low") // the highest known one, when gideon names none
    expect(odd.alerts).toEqual([{ rule: alert.rule, severity: null, title: alert.title, count: 1, firstAt: "" }, { rule: "low_one", severity: "low", title: "", count: 1, firstAt: "" }])
    expect(alertsOf({ MaxSeverity: "medium" })).toEqual({ alerts: [], max: "medium" })
    for (const Alerts of [undefined, null, "x", {}, [], [1]]) expect(alertsOf({ Alerts, MaxSeverity: 5 })).toBeNull()
    expect(alertsOf({ Alerts: Array(5_000).fill(alert) })!.alerts).toHaveLength(100)
  })

  it("are kept in live events and found by the search", () => {
    const e = evilEvent({ Msg: "Detonation", Alerts: [alert], MaxSeverity: "critical" })
    const live = toLiveEvent(e)
    expect(live?.event).toMatchObject({ Alerts: [alert], MaxSeverity: "critical" })
    expect(live).not.toHaveProperty("extra")
    expect(annotationText(e)).toEqual(expect.arrayContaining([alert.rule, alert.title]))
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
