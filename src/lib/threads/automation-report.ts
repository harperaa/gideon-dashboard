// What gideon says about who drove a session: `Automation` and `Timing` of a session analysis.
// A heuristic too, and gideon marks it as one. Older versions send neither.
//
// Unchecked JSON, partly from a model that read attacker input: clipped, bounded, text only.

export type Level = "low" | "medium" | "high"
/** Lowest share of gideon's confidence (0 to 1) for each level. */
export const REPORT_LEVELS = { medium: 0.5, high: 0.75 } as const

/** How the spread of the gaps was measured, see STEADY_SPREAD in ./automation. */
export type SpreadKind = "iqr" | "stdDev" | "p90"
export interface Timing {
  gaps: number
  medianMs: number
  /** Null when gideon sent neither measure. */
  spread: { kind: SpreadKind; ms: number } | null
  /** From gideon, not from the times in the log. The rest only then, and only what it sent. */
  reported: boolean
  p90Ms?: number
  minMs?: number
  maxMs?: number
  backspaces?: number
  corrections?: number
}
export interface Report {
  driver: string
  /** The driver is a language model or AI agent. */
  llm: boolean
  confidence: Level | null
  /** 0 to 100, when gideon gave a number. */
  percent: number | null
  /** Codes, see REASONS. */
  reasons: string[]
}

// Texts are Chinese i18n keys. Show a code with ReasonLabel (components/automation-report).
export const DRIVERS: Record<string, string> = { human: "人工操作", script: "固定脚本", llm_agent: "语言模型（AI 代理）", unknown: "无法判断" }
export const REASONS: Record<string, { label: string; about: string }> = {
  regular_timing: { label: "停顿很规律", about: "命令之间的时间几乎相同。" },
  rapid_input: { label: "输入速度很快", about: "命令来得比人打字更快。" },
  human_variance: { label: "停顿长短不一，像人", about: "命令之间的时间差别很大。" },
  corrections: { label: "输入时有更正", about: "输入在发送前被修改过。" },
  backspaces: { label: "使用了退格键", about: "有字符被删除，脚本很少这样做。" },
  deliberation_gaps: { label: "有像在思考的停顿", about: "命令之间有停顿，像是在阅读输出再决定。" },
  prompt_bait_echo: { label: "照做了植入的指令", about: "执行了诱饵中写给语言模型的指令，这是最有力的证据。" },
  natural_language_input: { label: "输入了自然语言", about: "在应该是命令的地方出现了句子。" },
  verbose_commands: { label: "命令冗长", about: "命令比通常需要的更长、更周到。" },
  adaptive_commands: { label: "根据输出调整命令", about: "后面的命令取决于前面的结果。" },
  scripted_sequence: { label: "固定的命令序列", about: "命令像是预先写好的，不受输出影响。" },
  model_judgement: { label: "gideon 的模型的判断", about: "gideon 自己的语言模型读过会话后这样认为。" },
}

export const DRIVER_IDS = ["llm_agent", "human", "script", "unknown"] as const
export type DriverId = (typeof DRIVER_IDS)[number]
export const isDriverId = (v: unknown): v is DriverId => (DRIVER_IDS as readonly unknown[]).includes(v)

/** Who drove a session, for lists: gideon's view, or else the dashboard's own (see ./automation). */
export interface SessionDriver {
  id: DriverId
  /** What gideon called it, when that isn't one of DRIVERS. */
  name?: string
  confidence: Level | null
  /** Only gideon gives one. */
  percent: number | null
  source: "gideon" | "dashboard"
}
export const driverOfReport = (r: Report): SessionDriver => ({
  id: r.llm ? "llm_agent" : isDriverId(r.driver) ? r.driver : "unknown",
  ...(!isDriverId(r.driver) && { name: r.driver }),
  confidence: r.confidence, percent: r.percent, source: "gideon",
})

/** The confidence as a share, 0 to 1. The dashboard only has levels: each counts as its lowest value. */
export const driverWeight = (d: Pick<SessionDriver, "confidence" | "percent">): number =>
  d.percent !== null ? d.percent / 100 : d.confidence === "high" ? REPORT_LEVELS.high : d.confidence === "medium" ? REPORT_LEVELS.medium : d.confidence === "low" ? 0.25 : 0
/** For sorting: language models first, then people, scripts and unknown, each by confidence. */
export const driverRank = (d: SessionDriver): number => (DRIVER_IDS.length - DRIVER_IDS.indexOf(d.id)) * 10 + driverWeight(d)

const RANK: Record<Level, number> = { low: 0, medium: 1, high: 2 }
export const atLeast = (c: Level | null, min: Level) => c !== null && RANK[c] >= RANK[min]
export const isLevel = (v: unknown): v is Level => typeof v === "string" && Object.hasOwn(RANK, v)

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
/** A field in gideon's spelling (`Driver`) or lower case (`driver`). */
const field = (o: Obj, name: string) => o[name[0].toUpperCase() + name.slice(1)] ?? o[name]

const MAX_REASONS = 20
/** `Automation: {Driver, Confidence, Reasons?, Heuristic}` of an analysis. The confidence is a number from 0 to 1, or a level. */
export function readReport(analysis: unknown): Report | null {
  const a = isObj(analysis) ? field(analysis, "automation") : null
  if (!isObj(a)) return null
  const driver = field(a, "driver")
  if (typeof driver !== "string" || !driver.trim()) return null
  const c = field(a, "confidence")
  const share = typeof c === "number" && c >= 0 && c <= 1 ? c : null
  const level = typeof c === "string" ? c.toLowerCase() : share === null ? "" : share >= REPORT_LEVELS.high ? "high" : share >= REPORT_LEVELS.medium ? "medium" : "low"
  const reasons = field(a, "reasons")
  return {
    driver: driver.trim().slice(0, 60),
    llm: /(?:^|[^a-z])(?:llm|ai|agent|agentic)(?:[^a-z]|$)/i.test(driver),
    confidence: isLevel(level) ? level : null,
    percent: share === null ? null : Math.round(share * 100),
    reasons: (Array.isArray(reasons) ? reasons : []).filter((r): r is string => typeof r === "string" && r !== "").slice(0, MAX_REASONS).map((r) => r.slice(0, 300)),
  }
}

/**
 * `Timing: {Commands, GapMedianMs, GapP90Ms, GapStdDevMs, GapMinMs, GapMaxMs, Backspaces?,
 * Corrections?, InputTraces?}` of an analysis: SSH and Telnet sessions with a command. The
 * gaps are 0 with fewer than 2 commands. InputTraces only says that gideon kept the keys.
 */
export function readTiming(analysis: unknown): Timing | null {
  const t = isObj(analysis) ? field(analysis, "timing") : null
  if (!isObj(t)) return null
  const num = (name: string) => {
    const v = field(t, name)
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined
  }
  const [commands, medianMs, p90Ms, stdDev, minMs, maxMs, backspaces, corrections] =
    ["commands", "gapMedianMs", "gapP90Ms", "gapStdDevMs", "gapMinMs", "gapMaxMs", "backspaces", "corrections"].map(num)
  if (commands === undefined || medianMs === undefined) return null
  return {
    gaps: Math.max(0, commands - 1),
    medianMs,
    spread: stdDev !== undefined ? { kind: "stdDev", ms: stdDev } : p90Ms !== undefined ? { kind: "p90", ms: Math.max(0, p90Ms - medianMs) } : null,
    reported: true,
    ...(p90Ms !== undefined && { p90Ms }),
    ...(minMs !== undefined && { minMs }),
    ...(maxMs !== undefined && { maxMs }),
    ...(backspaces !== undefined && { backspaces }),
    ...(corrections !== undefined && { corrections }),
  }
}
