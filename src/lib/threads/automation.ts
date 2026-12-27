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
//   promptBait     60  did what a planted instruction says (a     hardly anything
//                      canary of type prompt_bait, action echo)
//   atlas          20  the analyst named a MITRE ATLAS technique  the analyst can be wrong
//
// Timing alone never gets a session on the list: it shows automation, not what kind. Speed
// counts so little that a fast bot isn't listed for one weak sign (prompt or atlas) either.
//
// This is only for sessions gideon says nothing about, as older versions do. When a session
// analysis has `Automation`, its driver, confidence and reasons count and none of the signs
// above are looked for; when it has `Timing`, that is used instead of the times in the log.
// One thing outweighs gideon's driver: a session that echoed prompt bait is always listed, and
// before all others. Any other use of prompt bait, where its token only came back (in an opened
// address, a header, a login), is a lead, for crawlers, scanners and copied text do that too:
// it is no sign here and changes nothing.
//
// Everything here comes from attackers or a model that read them: clipped, bounded, text only.
import { isAnnotation } from "@/lib/analysis"
import { frameworkOf, isTechniqueId } from "@/lib/attack/ids"
import { baitTemplateOf } from "@/lib/bait/types"
import { canaryOf, PROMPT_BAIT, PROMPT_ECHO } from "@/lib/canary"
import type { GideonEvent } from "@/lib/types"
import { driverOfReport, readReport, readTiming, type Level, type Report, type SessionDriver, type Timing } from "./automation-report"

export const POINTS = { steady: 25, fast: 5, composed: 25, prose: 35, prompt: 20, bait: 10, promptBait: 60, atlas: 20 } as const
export type SignalId = keyof typeof POINTS

/** Points from which a session is listed, by confidence. High also needs MIN_FOR_HIGH different signs. */
export const LEVELS = { low: 30, medium: 50, high: 75 } as const satisfies Record<Level, number>
export const MIN_FOR_HIGH = 3

/** Gaps between inputs needed to say anything about timing. */
export const MIN_GAPS = 5
/** A longer pause is a break, not part of the rhythm. */
export const PAUSE_MS = 5 * 60_000
export const FAST_MS = 1000
export const STEADY_MIN_MS = 3000
export const STEADY_MAX_MS = 60_000
/**
 * Largest spread, divided by the median, that is still steady. By how it was measured: the
 * middle half of the gaps (from the log), gideon's standard deviation, or, without one, its
 * 90th percentile minus the median. About equally strict: in a normal distribution these are
 * 1.35, 1 and 1.28 standard deviations.
 */
export const STEADY_SPREAD = { iqr: 0.4, stdDev: 0.3, p90: 0.4 } as const
/** Commands needed to judge their style, and the share of them that must have it. */
export const MIN_COMMANDS = 4
export const COMPOSED_SHARE = 0.6
export const BAIT_MS = 5 * 60_000
/** What is looked at per session, and of each text. */
export const MAX_INPUTS = 500
const MAX_TEXT = 2000
const MAX_EXAMPLE = 160
const MAX_BAIT_HITS = 5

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
  /** Of promptBait: what the client did with which planted text. */
  hits?: BaitHit[]
}
export interface BaitHit {
  /** The canary's; "" when it is too long to be one. */
  id: string
  action: string
  where: string
  label: string
}
export interface Automation {
  /** Points of the signs; says nothing when gideon has a view. */
  score: number
  signals: Signal[]
  timing: Timing | null
  /** ATLAS techniques the analyst named, and without gideon's view those the signs could stand for. */
  techniques: string[]
  /** What gideon says itself. */
  report: Report | null
  /** Null: not enough to list the session. */
  confidence: Level | null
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
  return { gaps: gaps.length, medianMs: Math.round(at(0.5)), spread: { kind: "iqr", ms: Math.round(at(0.75) - at(0.25)) }, reported: false }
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

/** What the newest analysis that has it says. */
export function newestOf<T>(analyses: readonly GideonEvent[], read: (analysis: unknown) => T | null): T | null {
  let found: T | null = null
  let at = ""
  for (const e of analyses) {
    if (found && e.DateTime < at) continue
    const v = read(e.Analysis)
    if (v) [found, at] = [v, e.DateTime]
  }
  return found
}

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
  const report = newestOf(analyses, readReport)
  const timing = newestOf(analyses, readTiming) ??timingOf(inputs.map((e) => Date.parse(e.DateTime) || 0))

  if (!report && timing && timing.gaps >= MIN_GAPS) {
    const { medianMs, spread } = timing
    if (medianMs <= FAST_MS) add("fast", { n: timing.gaps })
    else if (medianMs >= STEADY_MIN_MS && medianMs <= STEADY_MAX_MS && spread && spread.ms <= medianMs * STEADY_SPREAD[spread.kind]) add("steady", { n: timing.gaps })
  }

  if (!report) {
    // MCP calls are named by gideon, so only what a client typed itself is a command here.
    const commands = inputs.filter((e) => e.Command && e.Protocol !== "HTTP" && e.Protocol !== "MCP").map((e) => clip(e.Command))
    const composed = commands.filter(isComposed)
    if (commands.length >= MIN_COMMANDS && composed.length >= commands.length * COMPOSED_SHARE) add("composed", { n: composed.length, total: commands.length }, composed[0])
    const prose = commands.map(proseIn).filter((x) => x !== null)
    if (prose.length) add("prose", { n: prose.length }, prose[0])
    const prompts = inputs.map((e) => promptIn(spaced(`${clip(e.Command)}\n${clip(e.RequestURI)}\n${clip(e.Body)}`))).filter((x) => x !== null)
    if (prompts.length) add("prompt", { n: prompts.length }, prompts[0])
  }

  let read = 0
  let reacted = false
  const hits: BaitHit[] = []
  for (const e of log) {
    const at = Date.parse(e.DateTime) || 0
    if (baitTemplateOf(e)) read = at
    const use = canaryOf(e)
    if (!use) continue
    if (use.type === PROMPT_BAIT) {
      if (use.action === PROMPT_ECHO) hits.push({ id: use.id.length <= MAX_EXAMPLE ? use.id : "", action: use.action, where: clip(use.where, MAX_EXAMPLE), label: clip(use.label || use.id, MAX_EXAMPLE) })
    } else if (read && at - read <= BAIT_MS) reacted = true
  }
  if (hits.length) signals.push({ id: "promptBait", points: POINTS.promptBait, values: { n: hits.length }, hits: hits.slice(0, MAX_BAIT_HITS) })
  if (reacted && !report) add("bait")

  const atlas = techniques.filter((id) => isTechniqueId(id) && frameworkOf(id) === "atlas")
  if (atlas.length && !report) add("atlas", { n: atlas.length })

  if (!signals.length && !report) return null
  const score = Math.min(100, signals.reduce((n, s) => n + s.points, 0))
  const own: Level | null = score >= LEVELS.high && signals.length >= MIN_FOR_HIGH ? "high" : score >= LEVELS.medium ? "medium" : score >= LEVELS.low ? "low" : null
  const has = (id: SignalId) => signals.some((s) => s.id === id)
  return {
    score,
    signals: signals.sort((a, b) => b.points - a.points),
    timing,
    techniques: [...new Set([
      // Style or sentences together with a second sign; one alone says too little.
      ...((has("composed") || has("prose")) && own && own !== "low" ? [GENERATED] : []),
      ...(has("prompt") && llmDecoy ? [INJECTION] : []),
      ...atlas,
    ])],
    report,
    confidence: report?.llm ? (report.confidence ?? own ?? "low") : report && !hits.length ? null : own,
  }
}

/** It echoed prompt bait, the strongest evidence there is: such a session comes before all others. */
export const tookPromptBait = (a: Automation) => a.signals.some((s) => s.id === "promptBait")

/**
 * Who drove the session. An echo of prompt bait outweighs another driver gideon names. Without gideon's
 * view this only recognises a language model, and everything else is unknown. The percentage
 * is then the points, below those of "high" when there are too few different signs for that.
 */
export function driverOf(a: Automation | null): SessionDriver {
  if (a?.report && (a.report.llm || !tookPromptBait(a))) return driverOfReport(a.report, a.timing)
  const { confidence = null, timing = null } = a ?? {}
  const own = { confidence, source: "dashboard" as const, timing, reasons: confidence ? a!.signals.map((s) => s.id) : [] }
  return confidence ? { ...own, id: "llm_agent", percent: confidence === "high" ? a!.score : Math.min(a!.score, LEVELS.high - 1) } : { ...own, id: "unknown", percent: null }
}
