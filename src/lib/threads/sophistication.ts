// How much skill or effort a session shows: 0 to 100, the sum of the parts below. A HEURISTIC
// to sort by. It is not evidence, and nothing should be blocked because of it: a copied
// one-liner can score, and a careful attacker who does little scores low.
//
// This is only for sessions without gideon's own `Sophistication`, which counts instead.
// Unlike the interest score (./score), repeating the same thing gives nothing here.
// The page shows this same table, so what it explains is what is computed.
import { isAnnotation } from "@/lib/analysis"
import type { GideonEvent } from "@/lib/types"
import { driverWeight, skillLevel, type SessionDriver, type SessionSkill } from "./automation-report"
import { points, type ScorePart } from "./score"
import { stagesIn } from "./stages"

/** What the commands of a session show; kept per session. */
export interface CommandFacts {
  /** Different programs run, counted up to MAX_PROGRAMS. */
  programs: number
  /** Different ways of hiding (HIDING) that were used. */
  hiding: number
}
export interface SkillFacts extends CommandFacts {
  /** Different ATT&CK and ATLAS techniques the analyst named, sub-techniques under their parent. */
  techniques: number
  /** Different stages reached, without the first and the analyst's verdict. */
  stages: number
  /** 0 to 1: how likely someone (or a model) chose the next step by what they saw. */
  adaptive: number
  canaries: number
}

export const SKILL_PARTS: readonly ScorePart<SkillFacts>[] = [
  { key: "techniques", label: "不同的 ATT&CK 技术", max: 25, full: 6, value: (f) => f.techniques },
  { key: "adaptive", label: "操作者会随机应变（人或 AI）", max: 20, full: 1, value: (f) => f.adaptive, linear: true },
  { key: "programs", label: "不同的程序", max: 20, full: 15, value: (f) => f.programs },
  { key: "stages", label: "不同的阶段", max: 15, full: 6, value: (f) => f.stages, linear: true },
  { key: "hiding", label: "隐藏痕迹或内容的方式", max: 15, full: 2, value: (f) => f.hiding, linear: true },
  { key: "canaries", label: "诱饵令牌使用", max: 5, full: 1, value: (f) => f.canaries, linear: true },
]

/** Read per session, and of each command. */
export const MAX_COMMANDS = 500
const MAX_TEXT = 2000
const MAX_PROGRAMS = 15
const HIDING = [
  /\bhistory\s+-c\b|\bunset\s+HISTFILE\b|\bHIST(?:FILE|SIZE|FILESIZE)=/, // no history
  /\b(?:rm|shred|truncate)\b[^;|&\n]{0,200}(?:\/var\/log\b|_history\b)/, // logs removed
  /\bbase64\s+(?:-d|-D|--decode)\b|\bxxd\s+-r\b/, // encoded content
  /\bchattr\s+\+i\b|\btouch\s+-[rt]\b/, // files protected, or given a false date
]
const PREFIX = /^(?:sudo|nohup|time|command|exec|busybox)$/

/** The programs a shell line runs, by name. */
function programsIn(line: string): string[] {
  return line.split(/[;|&\n]+/, 64).flatMap((part) => {
    const words = part.trim().split(/\s+/, 4)
    const word = words.find((w, i) => i === words.length - 1 || !PREFIX.test(w)) ?? ""
    const name = word.replace(/^.*\//, "").toLowerCase()
    return /^[a-z][\w.+-]{0,40}$/.test(name) ? [name] : []
  })
}

export function commandFacts(log: readonly GideonEvent[]): CommandFacts {
  const programs = new Set<string>()
  const hiding = new Set<number>()
  let read = 0
  for (const e of log) {
    // Requests aren't command lines, and gideon names MCP calls itself.
    if (!e.Command || typeof e.Command !== "string" || isAnnotation(e) || !["SSH", "TELNET"].includes(e.Protocol)) continue
    if (++read > MAX_COMMANDS) break
    const line = e.Command.slice(0, MAX_TEXT)
    if (programs.size < MAX_PROGRAMS) for (const p of programsIn(line)) programs.add(p)
    HIDING.forEach((r, i) => void (!hiding.has(i) && r.test(line) && hiding.add(i)))
  }
  return { programs: Math.min(MAX_PROGRAMS, programs.size), hiding: hiding.size }
}

export const skillFacts = (c: CommandFacts, s: { techniques: readonly string[]; mask: number; driver: Pick<SessionDriver, "id" | "confidence" | "percent">; canaries: number }): SkillFacts => ({
  ...c,
  // The parent of T1059.004 is T1059, that of AML.T0051.000 is AML.T0051.
  techniques: new Set(s.techniques.map((id) => id.replace(/\.\d{3}$/, ""))).size,
  stages: stagesIn(s.mask).filter((x) => x !== "connect" && x !== "verdict").length,
  adaptive: s.driver.id === "human" || s.driver.id === "llm_agent" ? driverWeight(s.driver) : 0,
  canaries: s.canaries,
})

export function sophistication(f: SkillFacts): SessionSkill {
  const score = Math.round(points(SKILL_PARTS, f))
  return { level: skillLevel(score), score, source: "dashboard", reasons: [] }
}
