import {
  NOT_PROMPT_BAIT,
  THRESHOLD_OPS,
  WINDOWS,
  type AlertRule,
  type Condition,
  type Evaluation,
  type GroupCount,
} from "@/lib/alerts/types"
import { CANARY_MSG } from "@/lib/canary"
import type { GideonEvent } from "@/lib/types"
import { loadEvents } from "../events"
import { instant, loki, LOKI_URL, SEL, type Streams } from "../loki"
import { st } from "@/lib/server/lang"

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
/** LogQL double-quoted string literal (Go strconv syntax; JSON escaping is compatible). */
const lit = (s: string) => JSON.stringify(s)

/**
 * LogQL label matchers are fully anchored, so "contains"/"regex" are wrapped in
 * `.*…*` with (?s) to behave like an unanchored search across newlines.
 */
function labelFilter(label: string, c: Condition): string {
  switch (c.op) {
    case "eq":
      return `| ${label} = ${lit(c.value)}`
    case "neq":
      return `| ${label} != ${lit(c.value)}`
    case "contains":
      return `| ${label} =~ ${lit(`(?is).*${escapeRe(c.value)}.*`)}`
    case "not_contains":
      return `| ${label} !~ ${lit(`(?is).*${escapeRe(c.value)}.*`)}`
    case "regex":
      return `| ${label} =~ ${lit(`(?s).*(?:${c.value}).*`)}`
    case "not_regex":
      return `| ${label} !~ ${lit(`(?s).*(?:${c.value}).*`)}`
    case "not_empty":
      return `| ${label} != ""`
  }
}

/** Log pipeline selecting the rule's events (shared by count and sample queries). */
function pipeline(rule: AlertRule) {
  const extract = rule.conditions.map((c, i) => `c${i}="event.${c.field}"`)
  if (rule.groupBy) extract.push(`g="event.${rule.groupBy}"`)
  if (!extract.length) return SEL
  return `${SEL} | json ${extract.join(", ")} ${rule.conditions.map((c, i) => labelFilter(`c${i}`, c)).join(" ")}`.trim()
}

export function validateRule(rule: AlertRule): string | null {
  if (rule.groupBy && (rule.thresholdOp === "lt" || rule.thresholdOp === "lte")) {
    return st("分组规则不支持「少于」阈值：没有事件的分组不会出现在结果里")
  }
  for (const c of rule.conditions) {
    if (c.op === "regex" || c.op === "not_regex") {
      try {
        new RegExp(c.value)
      } catch (e) {
        return st("正则无效：{error}", { error: (e as Error).message })
      }
    }
  }
  return null
}

const cmp = (rule: AlertRule) => THRESHOLD_OPS.find((o) => o.value === rule.thresholdOp)!.fn
const windowMs = (rule: AlertRule) => WINDOWS.find((w) => w.value === rule.window)!.ms

async function evaluateLoki(rule: AlertRule, preview: boolean): Promise<Evaluation> {
  const inner = `count_over_time(${pipeline(rule)} [${rule.window}])`
  let query: string
  if (!rule.groupBy) query = `sum(${inner})`
  else if (preview) query = `topk(20, sum by (g) (${inner}))`
  else {
    // Let Loki drop groups below the threshold instead of shipping every IP back.
    const op = rule.thresholdOp === "gt" ? ">" : ">="
    query = `sum by (g) (${inner}) ${op} ${rule.threshold}`
  }
  const result = await instant(query)
  const groups: GroupCount[] = rule.groupBy
    ? result.map((r) => ({ key: r.metric.g ?? "", count: Number(r.value[1]) })).sort((a, b) => b.count - a.count)
    : [{ key: "", count: Number(result[0]?.value[1] ?? 0) }]
  const ok = cmp(rule)
  return { query, groups, firing: groups.filter((g) => ok(g.count, rule.threshold)) }
}

/** A field as text; `Canary.Type` is a path. */
const valueOf = (e: Partial<GideonEvent>, field: string) =>
  String(field.split(".").reduce<unknown>((v, key) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>)[key] : undefined), e) ?? "")

function matches(e: Partial<GideonEvent>, c: Condition): boolean {
  const v = valueOf(e, c.field)
  switch (c.op) {
    case "eq":
      return v === c.value
    case "neq":
      return v !== c.value
    case "contains":
      return v.toLowerCase().includes(c.value.toLowerCase())
    case "not_contains":
      return !v.toLowerCase().includes(c.value.toLowerCase())
    case "regex":
      return new RegExp(c.value, "s").test(v)
    case "not_regex":
      return !new RegExp(c.value, "s").test(v)
    case "not_empty":
      return v !== ""
  }
}

async function selectFromFile(rule: AlertRule) {
  const { events } = await loadEvents()
  const since = Date.now() - windowMs(rule)
  return events.filter((e) => Date.parse(e.DateTime) >= since && rule.conditions.every((c) => matches(e, c)))
}

async function evaluateFile(rule: AlertRule): Promise<Evaluation> {
  const selected = await selectFromFile(rule)
  let groups: GroupCount[]
  if (rule.groupBy) {
    const m = new Map<string, number>()
    for (const e of selected) {
      const k = valueOf(e, rule.groupBy)
      m.set(k, (m.get(k) ?? 0) + 1)
    }
    groups = [...m].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count)
  } else groups = [{ key: "", count: selected.length }]
  const ok = cmp(rule)
  return { groups: groups.slice(0, 20), firing: groups.filter((g) => ok(g.count, rule.threshold)) }
}

/** Evaluates a rule now. `preview` returns the top groups even when below threshold. */
export async function evaluateRule(rule: AlertRule, preview = false): Promise<Evaluation> {
  const invalid = validateRule(rule)
  if (invalid) return { groups: [], firing: [], error: invalid }
  try {
    return LOKI_URL ? await evaluateLoki(rule, preview) : await evaluateFile(rule)
  } catch (e) {
    return { groups: [], firing: [], error: (e as Error).message }
  }
}

/** Groups that fired, with the rule as it should be reported for them. */
export interface Part {
  rule: AlertRule
  firing: GroupCount[]
  promptBait: boolean
}

/**
 * gideon never rates prompt bait critical, so a critical rule about any used canary, such as
 * one saved from an older preset, warns where nothing but prompt bait makes it fire. A rule
 * that names the canary type itself keeps the level it was given.
 */
export async function byLevel(rule: AlertRule, firing: GroupCount[]): Promise<Part[]> {
  const whole = [{ rule, firing, promptBait: false }]
  const aboutCanaries = rule.conditions.some((c) => c.field === "Msg" && ["eq", "contains", "regex"].includes(c.op) && matches({ Msg: CANARY_MSG }, c))
  const atLeast = rule.thresholdOp === "gte" || rule.thresholdOp === "gt"
  if (!firing.length || rule.severity !== "critical" || !atLeast || !aboutCanaries || rule.conditions.some((c) => c.field === "Canary.Type")) return whole
  const others = await evaluateRule({ ...rule, conditions: [...rule.conditions, NOT_PROMPT_BAIT] })
  if (others.error) return whole
  const critical = new Set(others.firing.map((g) => g.key))
  return [
    { rule, firing: firing.filter((g) => critical.has(g.key)), promptBait: false },
    { rule: { ...rule, severity: "warning" as const }, firing: firing.filter((g) => !critical.has(g.key)), promptBait: true },
  ].filter((p) => p.firing.length)
}

/** A few matching events to give the notification context. */
export async function sampleEvents(rule: AlertRule, firing: GroupCount[], limit = 5): Promise<GideonEvent[]> {
  const keys = rule.groupBy ? firing.slice(0, 10).map((g) => g.key) : []
  try {
    if (LOKI_URL) {
      let q = pipeline(rule)
      if (keys.length) q += ` | g =~ ${lit(keys.map(escapeRe).join("|"))}`
      const now = Date.now()
      const streams = await loki<Streams>("/loki/api/v1/query_range", {
        query: q,
        start: String((now - windowMs(rule)) * 1e6),
        end: String(now * 1e6),
        limit: String(limit),
        direction: "backward",
      })
      return streams
        .flatMap((s) => s.values)
        .sort((a, b) => (a[0] < b[0] ? 1 : -1))
        .slice(0, limit)
        .flatMap(([, line]) => {
          try {
            return [JSON.parse(line).event as GideonEvent]
          } catch {
            return []
          }
        })
    }
    const selected = await selectFromFile(rule)
    const set = new Set(keys)
    return selected
      .filter((e) => !rule.groupBy || set.has(valueOf(e, rule.groupBy)))
      .slice(0, limit)
  } catch {
    return []
  }
}
