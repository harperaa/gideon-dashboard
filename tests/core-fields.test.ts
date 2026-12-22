import { describe, expect, it } from "vitest"
import { CORE_FORM, coreProblems, FORM_KEYS, setSetting, trimLists } from "@/lib/core-fields"

/** Every core setting in gideon's configuration reference, except persona.* and bait.* (see their tests). */
const REFERENCE = `
logging.debug logging.debugReportCaller logging.logDisableTimestamp logging.logsPath
tracings.rabbit-mq.enabled tracings.rabbit-mq.uri
tracings.liveEvents.enabled tracings.liveEvents.listenAddress tracings.liveEvents.bearerToken
prometheus.enabled prometheus.path prometheus.port
gideon-cloud.enabled gideon-cloud.uri gideon-cloud.auth-token gideon-cloud.pollingIntervalSeconds
artifacts.enabled artifacts.directory artifacts.minBodyBytes artifacts.maxArtifactBytes artifacts.maxTotalBytes
artifacts.rateLimitRequests artifacts.rateLimitWindowSeconds artifacts.queueSize
analyst.enabled analyst.provider analyst.host analyst.model analyst.apiKey analyst.reportsDirectory
analyst.detonationReportsDirectory analyst.maxInteractions analyst.idleTimeoutSeconds analyst.maxAnalysesPerMinute
analyst.sourceCooldownSeconds analyst.queueSize analyst.maxPromptBytes analyst.maxResponseTokens
analyst.chat.enabled analyst.chat.listenAddress analyst.chat.bearerToken analyst.chat.requestsPerMinute
enrichment.enabled enrichment.asnDatabase enrichment.reverseDNS enrichment.cacheTTLSeconds
enrichment.lookupsPerMinute enrichment.queueSize
detonation.enabled detonation.runner detonation.wrapperPath detonation.reportsDirectory detonation.outputDirectory
detonation.networkMode detonation.timeoutSeconds detonation.maxConcurrent detonation.maxPerHour
detonation.maxOutputBytes detonation.maxReportsBytes detonation.auto.enabled detonation.auto.mimeTypes
detonation.auto.maxPerHour detonation.api.enabled detonation.api.listenAddress detonation.api.bearerToken
detonation.api.requestsPerMinute
mcp-deploy.enabled mcp-deploy.auth-token
`
  .trim()
  .split(/\s+/)

const SECRETS = REFERENCE.filter((k) => /token$|apiKey$|\.uri$/i.test(k) && k !== "gideon-cloud.uri")

const paths = (core: unknown) => coreProblems(core).map((p) => p.path)
const problem = (path: string, value: unknown) => {
  const enabled = CORE_FORM.reduce<object>((c, s) => (s.fields[0].kind === "switch" ? setSetting(c, s.fields[0].path, true) : c), {})
  return paths(setSetting(enabled, path, value))
}

describe("core form", () => {
  it("has a field for every setting of the reference, and none for a secret", () => {
    expect([...FORM_KEYS].sort()).toEqual(REFERENCE.filter((k) => !SECRETS.includes(k)).sort())
    const readOnly = CORE_FORM.flatMap((s) => s.fields).flatMap((f) => (f.kind === "secret" ? [f.path] : []))
    expect(["tracings.rabbit-mq.uri", ...readOnly].sort()).toEqual([...SECRETS].sort())
  })

  it.each([
    ["artifacts.maxArtifactBytes", 1, 67_108_864],
    ["artifacts.queueSize", 1, 10_000],
    ["analyst.maxPromptBytes", 1024, 262_144],
    ["analyst.maxResponseTokens", 1, 32_768],
    ["analyst.chat.requestsPerMinute", 1, 10_000],
    ["enrichment.cacheTTLSeconds", 1, 2_592_000],
    ["detonation.timeoutSeconds", 5, 600],
    ["detonation.maxConcurrent", 1, 8],
  ])("%s accepts %i to %i", (path, min, max) => {
    for (const ok of [min, max, 0, undefined]) expect(problem(path, ok), String(ok)).toEqual([])
    for (const bad of [min - 1 || -1, max + 1, min + 0.5, "5"]) expect(problem(path, bad), String(bad)).toEqual([path])
  })

  it("checks addresses, URLs, choices and MIME types", () => {
    const address = "tracings.liveEvents.listenAddress"
    for (const ok of ["127.0.0.1:2113", ":2113", "[::1]:2113", "localhost:1"]) expect(problem(address, ok), ok).toEqual([])
    for (const bad of ["127.0.0.1", "127.0.0.1:0", "127.0.0.1:65536", "::1:2113"]) expect(problem(address, bad), bad).toEqual([address])
    expect(problem("analyst.host", "${GIDEON_ANALYST_HOST}")).toEqual([])
    expect(problem("analyst.host", "https://model.example.com/v1")).toEqual([])
    expect(problem("analyst.host", "model.example.com")).toEqual(["analyst.host"])
    expect(problem("analyst.provider", "other")).toEqual(["analyst.provider"])
    expect(problem("detonation.auto.mimeTypes", ["text/x-shellscript", ""])).toEqual([])
    expect(problem("detonation.auto.mimeTypes", ["Text/Plain"])).toEqual(["detonation.auto.mimeTypes"])
    expect(problem("artifacts.maxTotalBytes", 1024)).toEqual(["artifacts.maxTotalBytes"])
  })

  it("checks a disabled feature only for numbers gideon could not read", () => {
    expect(paths({ analyst: { enabled: false, maxPromptBytes: 1, host: "x" } })).toEqual([])
    expect(paths({ analyst: { enabled: false, maxPromptBytes: "many" } })).toEqual(["analyst.maxPromptBytes"])
    expect(paths(undefined)).toEqual([])
  })

  it("drops blank lines from lists and keeps an empty list", () => {
    const list = (mimeTypes: string[]) => trimLists({ detonation: { auto: { mimeTypes } } }).detonation.auto.mimeTypes
    expect(list([" text/plain ", ""])).toEqual(["text/plain"])
    expect(list([])).toEqual([])
    expect(trimLists({ logging: {} })).toEqual({ logging: {} })
  })
})
