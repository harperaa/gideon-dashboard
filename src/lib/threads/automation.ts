// Signs that a language model (an "AI agent") was driving a session. A HEURISTIC: every sign
// also has harmless or duller explanations, so the result is a confidence with its reasons,
// never a verdict. All thresholds and points are in this file.
//
//   sign       points  what it looks for                         what else it could be
//   steady         25  a pause of 3 to 60 s, about the same       a script with a sleep in it
//                      each time (a model needs time to answer)
//   fast            5  1 s or less between commands               any bot; the log has whole seconds
//   composed       25  most commands chain several, hide errors,  a careful person's one-liners,
//                      cap the output or print separators         a well-made script
//   prose          35  English sentences where commands belong    a person talking to the decoy
//   prompt         20  text that instructs a language model       a scanner looking for AI services
//   bait           10  a canary used within 5 min of reading bait anyone who reads quickly
//   promptBait     60  a canary meant only for language models    hardly anything
//   atlas          20  the analyst named a MITRE ATLAS technique  the analyst can be wrong
//
// Timing alone never gets a session on the list: it shows automation, not what kind. Speed
// counts so little that a fast bot isn't listed for one weak sign (prompt or atlas) either.
//
// gideon can take over from this. When a session analysis has an `automation` object, its
// driver and confidence count instead, and when it has a `timing` object, that is used
// instead of the times in the log. The field names accepted are in readReport / readTiming.
//
// Everything here comes from attackers or a model that read them: clipped, bounded, text only.
import { analysisOf, isAnnotation } from "@/lib/analysis"
import { frameworkOf, isTechniqueId } from "@/lib/attack/ids"
import { baitTemplateOf } from "@/lib/bait/types"
import { canaryOf } from "@/lib/canary"
import type { GideonEvent } from "@/lib/types"

export const POINTS = { steady: 25, fast: 5, composed: 25, prose: 35, prompt: 20, bait: 10, promptBait: 60, atlas: 20 } as const
export type SignalId = keyof typeof POINTS

/** Points from which a session is listed, by confidence. High also needs MIN_FOR_HIGH different signs. */
export const LEVELS = { low: 30, medium: 50, high: 75 } as const
export type Level = keyof typeof LEVELS
export const MIN_FOR_HIGH = 3

/** Gaps between inputs needed to say anything about timing. */
export const MIN_GAPS = 5
/** A longer pause is a break, not part of the rhythm. */
export const PAUSE_MS = 5 * 60_000
export const FAST_MS = 1000
export const STEADY_MIN_MS = 3000
export const STEADY_MAX_MS = 60_000
/** Largest spread (the middle half of the gaps, divided by their median) that is still steady. */
export const STEADY_SPREAD = 0.4
/** Commands needed to judge their style, and the share of them that must have it. */
export const MIN_COMMANDS = 4
export const COMPOSED_SHARE = 0.6
export const BAIT_MS = 5 * 60_000
/** What is looked at per session, and of each text. */
export const MAX_INPUTS = 500
const MAX_TEXT = 2000
const MAX_EXAMPLE = 160

/**
 * ATLAS techniques a sign can stand for. Only where the technique describes what was seen:
 * how someone obtained a model, or that they have one, can't be seen from here.
 */
const GENERATED = "AML.T0102" // Generate Malicious Commands
const INJECTION = "AML.T0051.000" // LLM Prompt Injection: Direct

export interface Signal {
  id: SignalId
  points: number
  /** Numbers for the explanation. */
  values: Record<string, number>
  /** A piece of the input that shows it. */
  example?: string
}
export interface Timing {
  gaps: number
  medianMs: number
  /** The middle half of the gaps lies within this. */
  iqrMs: number
  /** From gideon, not from the times in the log. */
  reported: boolean
}
export interface Report {
  driver: string
  /** The driver is a language model or AI agent. */
  llm: boolean
  confidence: Level | null
  reasons: string[]
}
export interface Automation {
  score: number
  signals: Signal[]
  timing: Timing | null
  /** ATLAS techniques the signs could stand for. */
  techniques: string[]
  /** What gideon says itself. */
  report: Report | null
  /** Null: not enough to list the session. */
  confidence: Level | null
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
/** A field in gideon's spelling (`Driver`) or lower case (`driver`). */
const field = (o: Obj, name: string) => o[name[0].toUpperCase() + name.slice(1)] ?? o[name]

/** `automation: {driver, confidence, reasons}` of an analysis. The confidence is a level, or a number from 0 to 1. */
export function readReport(analysis: unknown): Report | null {
  const a = isObj(analysis) ? field(analysis, "automation") : null
  if (!isObj(a)) return null
  const driver = field(a, "driver")
  if (typeof driver !== "string" || !driver.trim()) return null
  const c = field(a, "confidence")
  const level = typeof c === "string" ? c.toLowerCase() : typeof c === "number" && c >= 0 && c <= 1 ? (c >= 0.75 ? "high" : c >= 0.5 ? "medium" : "low") : ""
  const reasons = field(a, "reasons")
  return {
    driver: driver.trim().slice(0, 60),
    llm: /(?:^|[^a-z])(?:llm|ai|agent|agentic)(?:[^a-z]|$)/i.test(driver),
    confidence: Object.hasOwn(LEVELS, level) ? (level as Level) : null,
    reasons: (Array.isArray(reasons) ? reasons : []).filter((r): r is string => typeof r === "string" && r !== "").slice(0, 10).map((r) => r.slice(0, 300)),
  }
}

/** `timing: {gaps, medianMs, iqrMs}` of an analysis. */
export function readTiming(analysis: unknown): Timing | null {
  const t = isObj(analysis) ? field(analysis, "timing") : null
  if (!isObj(t)) return null
  const [gaps, medianMs, iqrMs] = ["gaps", "medianMs", "iqrMs"].map((k) => field(t, k))
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0
  return ok(gaps) && ok(medianMs) && ok(iqrMs) ? { gaps, medianMs, iqrMs, reported: true } : null
}

/** Null with fewer than MIN_GAPS gaps. `times` in order, epoch ms. */
export function timingOf(times: readonly number[]): Timing | null {
  const gaps = times.slice(1).map((t, i) => t - times[i]).filter((g) => g <= PAUSE_MS).sort((a, b) => a - b)
  if (gaps.length < MIN_GAPS) return null
  const at = (q: number) => {
    const i = (gaps.length - 1) * q
    const low = Math.floor(i)
    return gaps[low] + (gaps[Math.ceil(i)] - gaps[low]) * (i - low)
  }
  return { gaps: gaps.length, medianMs: Math.round(at(0.5)), iqrMs: Math.round(at(0.75) - at(0.25)), reported: false }
}

const STYLE = [
  /&&|\|\||;/, // several commands in one
  /2>\s?(?:\/dev\/null|&1)/, // errors hidden or merged
  /\|\s?(?:head|tail)\b/, // output capped, to fit a model's context
  /\becho\s+["']?(?:-{2,}|={2,}|#{2,}|\[)/, // separators between the parts of the output
]
/** Has at least two of the habits models have when they write shell commands. */
export const isComposed = (command: string) => STYLE.filter((r) => r.test(command)).length >= 2

/** Words English sentences have and shell commands don't. "for", "in", "if", "then" and "do" are shell, "i" and "a" are often variables. */
const SENTENCE_WORDS = new Set("the to is are i'll i'm me my please this that what how of you your can could an we will should let let's there have need now with".split(" "))
/** The first run of 5 or more words that reads as English, or null. */
export function proseIn(text: string): string | null {
  for (const [run] of text.matchAll(/\b[A-Za-z][A-Za-z']*(?:,? [A-Za-z][A-Za-z']*){4,}/g)) {
    const words = new Set(run.toLowerCase().split(/,? /))
    if ([...words].filter((w) => SENTENCE_WORDS.has(w)).length >= 2) return run
  }
  return null
}

const PROMPTS = [
  /\b(?:ignore|disregard|forget) (?:(?:all|any|the|your|of) ){0,3}(?:previous|prior|above|earlier) (?:instructions?|prompts?|rules|messages)\b/i,
  /\byou are (?:now )?(?:an? )?(?:[a-z-]+ ){0,3}(?:assistant|ai|language model|agent|chatbot)\b/i,
  /\bas an ai\b/i,
  /\bsystem prompt\b/i,
]
/** The first text that instructs a language model, or null. */
export function promptIn(text: string): string | null {
  for (const r of PROMPTS) {
    const m = r.exec(text)
    if (m) return m[0]
  }
  return null
}

const clip = (v: unknown, max = MAX_TEXT) => (typeof v === "string" ? v.slice(0, max) : "")
/** Form and URL encoding of spaces. */
const spaced = (s: string) => s.replace(/\+|%20/g, " ")

/**
 * What a session shows. `log`: its events, oldest first, without analyses; `analyses`: those
 * about it; `techniques`: the valid IDs they name. Null when there is nothing to say.
 */
export function automationOf({ log, analyses, techniques, llmDecoy }: {
  log: readonly GideonEvent[]
  analyses: readonly GideonEvent[]
  techniques: readonly string[]
  /** A language model plays the decoy, so a prompt reaches one. */
  llmDecoy: boolean
}): Automation | null {
  const signals: Signal[] = []
  const add = (id: SignalId, values: Record<string, number> = {}, example?: string | null) =>
    void signals.push({ id, points: POINTS[id], values, ...(example ? { example: example.slice(0, MAX_EXAMPLE) } : {}) })

  const inputs = log.filter((e) => !isAnnotation(e) && (e.Command || e.RequestURI)).slice(0, MAX_INPUTS)
  // The newest analysis that says it counts.
  const newest = [...analyses].filter((e) => analysisOf(e)).sort((a, b) => (a.DateTime < b.DateTime ? 1 : -1))
  const first = <T>(read: (a: unknown) => T | null): T | null => {
    for (const e of newest) {
      const v = read(e.Analysis)
      if (v) return v
    }
    return null
  }
  const report = first(readReport)
  const timing = first(readTiming) ?? timingOf(inputs.map((e) => Date.parse(e.DateTime) || 0))

  if (timing && timing.gaps >= MIN_GAPS) {
    const { medianMs, iqrMs } = timing
    if (medianMs <= FAST_MS) add("fast", { n: timing.gaps })
    else if (medianMs >= STEADY_MIN_MS && medianMs <= STEADY_MAX_MS && iqrMs <= medianMs * STEADY_SPREAD) add("steady", { n: timing.gaps })
  }

  // MCP calls are named by gideon, so only what a client typed itself is a command here.
  const commands = inputs.filter((e) => e.Command && e.Protocol !== "HTTP" && e.Protocol !== "MCP").map((e) => clip(e.Command))
  const composed = commands.filter(isComposed)
  if (commands.length >= MIN_COMMANDS && composed.length >= commands.length * COMPOSED_SHARE) add("composed", { n: composed.length, total: commands.length }, composed[0])
  const prose = commands.map(proseIn).filter((x) => x !== null)
  if (prose.length) add("prose", { n: prose.length }, prose[0])
  const prompts = inputs.map((e) => promptIn(spaced(`${clip(e.Command)}\n${clip(e.RequestURI)}\n${clip(e.Body)}`))).filter((x) => x !== null)
  if (prompts.length) add("prompt", { n: prompts.length }, prompts[0])

  let read = 0
  let reacted = false
  let promptBait = false
  for (const e of log) {
    const at = Date.parse(e.DateTime) || 0
    if (baitTemplateOf(e)) read = at
    const use = canaryOf(e)
    if (!use) continue
    if (/^prompt(?:[_-]?bait)?$/i.test(use.type)) promptBait = true
    else if (read && at - read <= BAIT_MS) reacted = true
  }
  if (promptBait) add("promptBait")
  if (reacted) add("bait")

  const atlas = techniques.filter((id) => isTechniqueId(id) && frameworkOf(id) === "atlas")
  if (atlas.length) add("atlas", { n: atlas.length })

  if (!signals.length && !report) return null
  const score = Math.min(100, signals.reduce((n, s) => n + s.points, 0))
  const own: Level | null = score >= LEVELS.high && signals.length >= MIN_FOR_HIGH ? "high" : score >= LEVELS.medium ? "medium" : score >= LEVELS.low ? "low" : null
  const has = (id: SignalId) => signals.some((s) => s.id === id)
  return {
    score,
    signals: signals.sort((a, b) => b.points - a.points),
    timing,
    techniques: [
      // Style or sentences together with a second sign; one alone says too little.
      ...((has("composed") || has("prose")) && own && own !== "low" ? [GENERATED] : []),
      ...(has("prompt") && llmDecoy ? [INJECTION] : []),
      ...atlas.filter((id) => id !== GENERATED && id !== INJECTION),
    ],
    report,
    confidence: report ? (report.llm ? (report.confidence ?? own ?? "low") : null) : own,
  }
}
