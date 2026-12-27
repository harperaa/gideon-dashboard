import { beforeEach, describe, expect, it, vi } from "vitest"
import { RULE_PRESETS, type AlertRule, type HistoryEntry } from "@/lib/alerts/types"
import type { GideonEvent } from "@/lib/types"
import { A, B, canary, iso, newestFirst } from "./thread-events"

// Prompt bait never alerts as critical, and never hides a use that should.
const log = vi.hoisted(() => ({ events: [] as unknown[], history: [] as unknown[] }))
vi.mock("@/lib/server/events", () => ({ loadEvents: async () => ({ events: log.events, source: "log", file: "x" }) }))
vi.mock("@/lib/server/loki", async (original) => ({ ...(await original<typeof import("@/lib/server/loki")>()), LOKI_URL: "" }))
vi.mock("@/lib/server/alerts/store", () => ({ appendHistory: async (h: unknown) => void log.history.push(h), readAlertsConfig: async () => ({ rules: [], channels: [] }), readHistory: async () => [] }))

import { runRule } from "@/lib/server/alerts/engine"

const [USED, BAIT] = RULE_PRESETS.map((p) => p.rule)
let id = 0
const rule = (r: Omit<AlertRule, "id" | "channels">, more: Partial<AlertRule> = {}): AlertRule => ({ ...r, id: `rule-${id++}`, channels: [], ...more })
/** As saved from the preset before it left out prompt bait. */
const saved = (more: Partial<AlertRule> = {}) => rule(USED, { conditions: [{ field: "Msg", op: "eq", value: "Canary triggered" }], ...more })

const ordinary = (SourceIp: string) => canary({ SourceIp, DateTime: iso(Date.now() - 1000) })
const bait = (SourceIp: string) => canary({ SourceIp, DateTime: iso(Date.now() - 2000), Severity: "high", Canary: { CanaryID: "note", Type: "prompt_bait", Where: "command", Action: "echo" } })
const set = (...events: GideonEvent[]) => void (log.events = newestFirst(events))
const run = async (r: AlertRule) => {
  log.history = []
  await runRule(r, [])
  return (log.history as HistoryEntry[]).map((h) => [h.severity, h.groups.map((g) => g.key)])
}

beforeEach(() => set())

describe("alerts for used canaries", () => {
  it("have separate presets", async () => {
    set(bait(A), bait(A), ordinary(B))
    expect(await run(rule(USED))).toEqual([["critical", [B]]])
    expect(await run(rule(BAIT))).toEqual([["warning", [A]]])
  })
  it("call no opened address proof, for the preset is for every action", () => {
    expect(BAIT.name).toBe("触发了提示词诱饵")
    expect(BAIT).toMatchObject({ severity: "warning", cooldownMinutes: 30, threshold: 1 })
  })
  it("only warn where prompt bait alone fires a critical rule", async () => {
    set(bait(A), bait(A), ordinary(B), bait(B))
    expect(await run(saved())).toEqual([["critical", [B]], ["warning", [A]]])
    set(bait(A), ordinary(A))
    expect(await run(saved({ threshold: 2 }))).toEqual([["warning", [A]]])
  })
  it("still turn critical after such a warning", async () => {
    const r = saved()
    set(bait(A))
    expect(await run(r)).toEqual([["warning", [A]]])
    expect(await run(r)).toEqual([]) // cooldown
    set(bait(A), ordinary(A))
    expect(await run(r)).toEqual([["critical", [A]]])
  })
  it("keep the level of a rule that names the type, or is not about canaries", async () => {
    set(bait(A))
    expect(await run(saved({ conditions: [{ field: "Canary.Type", op: "eq", value: "prompt_bait" }, { field: "Msg", op: "eq", value: "Canary triggered" }] }))).toEqual([["critical", [A]]])
    expect(await run(saved({ conditions: [] }))).toEqual([["critical", [A]]])
    expect(await run(saved({ severity: "info" }))).toEqual([["info", [A]]])
  })
})
