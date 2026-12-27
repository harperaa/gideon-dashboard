// The default "interest" score of an attacker or a session: 0 to 100, the sum of the parts
// below. The page shows this same table, so what it explains is what is computed.
import { ATTACK_STAGES, stageRank } from "./stages"

/** What a list row counts, for one session or summed over an attacker's sessions. */
export interface Totals {
  sessions: number
  services: number
  /** What the client did; canary uses and analyses gideon logged about it don't count. */
  events: number
  commands: number
  credentials: number
  /** Captured files, and commands with download URLs. */
  uploads: number
  canaries: number
  baitReads: number
  /** Epoch ms of the first and last event. */
  start: number
  end: number
  /** Stages reached (see stages.ts). */
  mask: number
}

export interface ScorePart<T = Totals> {
  key: string
  /** i18n key. */
  label: string
  /** Most points this part gives. */
  max: number
  /** The count that gives them all. */
  full: number
  value: (t: T) => number
  /** Points grow in equal steps instead of slowing down (logarithm). */
  linear?: boolean
}

const HOUR = 3600_000

export const SCORE_PARTS: readonly ScorePart[] = [
  { key: "stage", label: "最远阶段", max: 28, full: ATTACK_STAGES.length - 1, value: (t) => stageRank(t.mask), linear: true },
  { key: "canaries", label: "诱饵令牌使用", max: 18, full: 3, value: (t) => t.canaries },
  { key: "uploads", label: "上传的文件", max: 16, full: 7, value: (t) => t.uploads },
  { key: "commands", label: "命令数", max: 12, full: 63, value: (t) => t.commands },
  { key: "baitReads", label: "诱饵读取", max: 10, full: 7, value: (t) => t.baitReads },
  { key: "services", label: "其他服务", max: 7, full: 3, value: (t) => t.services - 1 },
  { key: "events", label: "事件", max: 3, full: 1023, value: (t) => t.events },
  { key: "credentials", label: "尝试的凭据", max: 2, full: 255, value: (t) => t.credentials },
  { key: "sessions", label: "其他会话", max: 2, full: 63, value: (t) => t.sessions - 1 },
  { key: "duration", label: "时长（小时）", max: 2, full: 23, value: (t) => (t.end - t.start) / HOUR },
]

/** The points one part gives. */
export function partPoints<T>(p: ScorePart<T>, t: T): number {
  const v = Math.max(0, p.value(t))
  return p.max * Math.min(1, p.linear ? v / p.full : Math.log2(1 + v) / Math.log2(1 + p.full))
}

/** The points of all parts, to one decimal. */
export function points<T>(parts: readonly ScorePart<T>[], t: T): number {
  let sum = 0
  for (const p of parts) sum += partPoints(p, t)
  return Math.round(sum * 10) / 10
}

export const interest = (t: Totals): number => points(SCORE_PARTS, t)
