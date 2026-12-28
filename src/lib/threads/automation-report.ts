// What gideon says about who drove a session and how skilled they were: `Automation`, `Timing`
// and `Sophistication` of a session analysis. Heuristics too, and gideon marks them as such.
// Older versions send none of them.
//
// Unchecked JSON, partly from a model that read attacker input: bounded, and text only. The
// texts are whole here, for the server reads them before listed values are masked. The page
// shortens them with clipText.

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
  commands?: number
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
export const DRIVERS: Record<string, string> = { human: "人工", script: "自动化", llm_agent: "AI 代理", unknown: "未知" }
export const REASONS: Record<string, { label: string; about: string }> = {
  regular_timing: { label: "停顿很规律", about: "命令之间的时间几乎相同。" },
  rapid_input: { label: "输入速度很快", about: "命令来得比人打字更快。" },
  human_variance: { label: "停顿长短不一，像人", about: "命令之间的时间差别很大。" },
  corrections: { label: "输入时有更正", about: "输入在发送前被修改过。" },
  backspaces: { label: "使用了退格键", about: "有字符被删除，脚本很少这样做。" },
  deliberation_gaps: { label: "有像在思考的停顿", about: "命令之间有停顿，像是在阅读输出再决定。" },
  prompt_bait_echo: { label: "照做了植入的指令", about: "执行了诱饵中写给语言模型的指令，这是最有力的证据。" },
  prompt_bait_fetch: { label: "诱饵中的令牌再次出现", about: "诱饵中植入的令牌又出现了，例如在打开的地址、请求头或登录中。爬虫、扫描器和复制的文字也会这样：这只是线索，不能证明是语言模型。" },
  natural_language_input: { label: "输入了自然语言", about: "在应该是命令的地方出现了句子。" },
  verbose_commands: { label: "命令冗长", about: "命令比通常需要的更长、更周到。" },
  adaptive_commands: { label: "根据输出调整命令", about: "后面的命令取决于前面的结果。" },
  scripted_sequence: { label: "固定的命令序列", about: "命令像是预先写好的，不受输出影响。" },
  model_judgement: { label: "gideon 的模型的判断", about: "gideon 自己的语言模型读过会话后这样认为。" },
  reasoning_gate_passed: { label: "通过了推理关卡", about: "连续快速答对了不同类型的题目。这是语言模型的有力证据，但并不确定。" },
  tool_chain_completed: { label: "完成了 MCP 工具链", about: "连续快速答对了 MCP 工具给出的不同类型的题目。这是语言模型的有力证据，但并不确定。" },
  reasoning_gate_lead: { label: "在推理关卡答对一题", about: "只是线索，人也能做到。它不改变操作者。" },
}
/**
 * Codes of `Sophistication`. `points`: gideon's weight for each, of the 100 the score is shown
 * out of (0.25 is 25 here); its model can judge either way. For explaining only: the score is
 * always gideon's own number, never added up from these.
 */
export const SKILL_REASONS: Record<string, { label: string; about: string; points: readonly number[] }> = {
  evasion: { label: "掩盖行踪", about: "删除了日志或历史记录，或关闭了防护。", points: [25] },
  persistence: { label: "设法保留访问权限", about: "留下了以后还能进入的途径，例如计划任务或密钥。", points: [25] },
  multi_stage_chain: { label: "多个阶段相连", about: "各个步骤前后衔接，后一步利用前一步的结果。", points: [25] },
  custom_payload: { label: "自制载荷", about: "载荷不像常见的现成工具。", points: [20] },
  obfuscation: { label: "混淆内容", about: "命令或载荷经过编码或伪装。", points: [15] },
  error_recovery: { label: "出错后换了办法", about: "命令失败后尝试了别的做法。", points: [15] },
  many_tactics: { label: "战术多样", about: "分析中有许多不同的 ATT&CK 战术。", points: [10] },
  many_techniques: { label: "技术多样", about: "分析中有许多不同的 ATT&CK 技术。", points: [5] },
  adaptive_commands: { ...REASONS.adaptive_commands, points: [5] },
  commodity_payload: { label: "现成载荷", about: "载荷是广泛流传的常见工具，说明技巧不高。", points: [-10] },
  single_command: { label: "只有一条命令", about: "会话太短，看不出多少技巧。", points: [-15] },
  commodity_sequence: { label: "常见的命令组合", about: "许多机器人都会按这个顺序运行这些命令。", points: [-20] },
  model_judgement: { ...REASONS.model_judgement, points: [10, -15] },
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
  /** 0 to 100; null when gideon gave only a level, or nobody has a view. */
  percent: number | null
  source: Source
  /** gideon's codes, or the dashboard's own signs (SignalId in ./automation). */
  reasons: string[]
  timing: Timing | null
}
export type Source = "gideon" | "dashboard"
export const driverOfReport = (r: Report, timing: Timing | null = null): SessionDriver => ({
  id: r.llm ? "llm_agent" : isDriverId(r.driver) ? r.driver : "unknown",
  ...(!isDriverId(r.driver) && { name: r.driver }),
  confidence: r.confidence, percent: r.percent, source: "gideon", reasons: r.reasons, timing,
})

/** The confidence as a share, 0 to 1. A level without a number counts as its lowest value. */
export const driverWeight = (d: Pick<SessionDriver, "confidence" | "percent">): number =>
  d.percent !== null ? d.percent / 100 : d.confidence === "high" ? REPORT_LEVELS.high : d.confidence === "medium" ? REPORT_LEVELS.medium : d.confidence === "low" ? 0.25 : 0
/** For sorting: language models first, then people, scripts and unknown, each by confidence. */
export const driverRank = (d: SessionDriver): number => (DRIVER_IDS.length - DRIVER_IDS.indexOf(d.id)) * 10 + driverWeight(d)

const isLevel = (v: unknown): v is Level => v === "low" || v === "medium" || v === "high"

/** How skilled a session looks: gideon's view, or else the dashboard's own (see ./sophistication). */
export interface SessionSkill {
  level: Level
  /** 0 to 100, whole. */
  score: number
  source: Source
  /** gideon's codes, see SKILL_REASONS. */
  reasons: string[]
}
/** Lowest score of each level. */
export const SKILL_LEVELS = { medium: 34, high: 67 } as const
export const skillLevel = (score: number): Level => (score >= SKILL_LEVELS.high ? "high" : score >= SKILL_LEVELS.medium ? "medium" : "low")

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
/** A field in gideon's spelling (`Driver`) or lower case (`driver`). */
const field = (o: Obj, name: string) => o[name[0].toUpperCase() + name.slice(1)] ?? o[name]

const MAX_REASONS = 20
/** Characters the page shows of a reason and of a driver's name. */
export const MAX_REASON = 300
export const MAX_DRIVER = 60
const readReasons = (v: unknown) => (Array.isArray(v) ? v : []).filter((r): r is string => typeof r === "string" && r !== "").slice(0, MAX_REASONS)
const readShare = (v: unknown) => (typeof v === "number" && v >= 0 && v <= 1 ? v : null)

/** `Sophistication: {Level, Score, Reasons?, Heuristic}` of an analysis. Null without a score from 0 to 1. */
export function readSophistication(analysis: unknown): SessionSkill | null {
  const s = isObj(analysis) ? field(analysis, "sophistication") : null
  if (!isObj(s)) return null
  const share = readShare(field(s, "score"))
  if (share === null) return null
  const score = Math.round(share * 100)
  const level = field(s, "level")
  return { level: isLevel(level) ? level : skillLevel(score), score, source: "gideon", reasons: readReasons(field(s, "reasons")) }
}

/** `Automation: {Driver, Confidence, Reasons?, Heuristic}` of an analysis. The confidence is a number from 0 to 1, or a level. */
export function readReport(analysis: unknown): Report | null {
  const a = isObj(analysis) ? field(analysis, "automation") : null
  if (!isObj(a)) return null
  const driver = field(a, "driver")
  if (typeof driver !== "string" || !driver.trim()) return null
  const c = field(a, "confidence")
  const share = readShare(c)
  const level = typeof c === "string" ? c.toLowerCase() : share === null ? "" : share >= REPORT_LEVELS.high ? "high" : share >= REPORT_LEVELS.medium ? "medium" : "low"
  return {
    driver: driver.trim(),
    llm: /(?:^|[^a-z])(?:llm|ai|agent|agentic)(?:[^a-z]|$)/i.test(driver),
    confidence: isLevel(level) ? level : null,
    percent: share === null ? null : Math.round(share * 100),
    reasons: readReasons(field(a, "reasons")),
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
    commands,
    ...(p90Ms !== undefined && { p90Ms }),
    ...(minMs !== undefined && { minMs }),
    ...(maxMs !== undefined && { maxMs }),
    ...(backspaces !== undefined && { backspaces }),
    ...(corrections !== undefined && { corrections }),
  }
}
