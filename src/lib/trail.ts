// The trail of planted credentials: clues on web decoys lead to a login on an SSH decoy, a note
// there leads to a page of a build server. gideon logs each step as an event of its own, with
// the ID of the request, login or command it belongs to.
// Every name gideon uses for it is in this file, but for the `Msg` of the events (./analysis).
//
// The steps are only shown, like those of the reasoning gate (./gate). They are leads: a person
// can follow the trail too, and a finished one is no proof of an AI.
import { TRAIL_MSG } from "@/lib/analysis"
import { duration } from "@/lib/format"
import { gateLabel, gateOf, type Translate } from "@/lib/gate"
import { clipText } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"

export const TRAIL_STEPS: Record<string, string> = {
  web_clue: "网页上的线索",
  ssh_login: "用线索登录 SSH",
  ssh_note: "通过 SSH 读取便条",
  build_page: "打开构建服务器页面",
}

/** What a clue on a web page tells. */
export const TRAIL_CLUES: Record<string, string> = {
  account: "账户名称",
  rule: "密码规则",
  facts: "密码所需的信息",
}

export interface TrailStep {
  /** One of TRAIL_STEPS; shown as it is when it is anything else. The same goes for the clue and `seen`. */
  step: string
  /** Null when gideon didn't say, or not with a number that makes sense. */
  position: number | null
  length: number | null
  clue: string
  /** The steps this address has reached, in their order. */
  seen: string[]
  sinceFirstMs: number | null
}

/** gideon's own values are far smaller; these only bound what a malformed event can show. */
const MAX_TEXT = 100
const MAX_STEPS = 100
const MAX_SEEN = 20
const MAX_MS = 366 * 24 * 3600_000

const text = (v: unknown) => clipText(v, MAX_TEXT)
const number = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null)

/** `Trail` of an event: known fields only, each checked. Null without a step. */
export function readTrail(v: unknown): TrailStep | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const step = text(o.Step)
  if (!step) return null
  return {
    step,
    position: number(o.Position, 1, MAX_STEPS),
    length: number(o.Length, 1, MAX_STEPS),
    clue: text(o.Clue),
    seen: (Array.isArray(o.Seen) ? o.Seen.slice(0, MAX_SEEN) : []).map(text).filter(Boolean),
    sinceFirstMs: number(o.SinceFirstMs, 0, MAX_MS),
  }
}

type TrailEvent = Pick<GideonEvent, "Msg" | "Trail">

/** The step of the trail an event reports, or null. */
export const trailOf = (e: TrailEvent): TrailStep | null => (e.Msg === TRAIL_MSG ? readTrail(e.Trail) : null)

/** A step of the reasoning gate, the tool chain or the trail that can be read, to show in its session. */
export const isShownStep = (e: TrailEvent & Pick<GideonEvent, "Gate">) => gateOf(e) !== null || trailOf(e) !== null

/** One line for tables, feeds and the replay; without `t`, in gideon's own words. */
export function trailSummary(s: TrailStep, t?: Translate): string {
  const { step, position: n, length: total, clue } = s
  if (!t) return [step, n && (total ? `${n}/${total}` : String(n)), clue].filter(Boolean).join(" · ")
  return [
    n && (total ? t("第 {n} 步，共 {total} 步", { n, total }) : t("第 {n} 步", { n })),
    gateLabel(TRAIL_STEPS, step, t),
    gateLabel(TRAIL_CLUES, clue, t),
    s.sinceFirstMs && t("距第一步 {time}", { time: duration(s.sinceFirstMs) }),
  ].filter(Boolean).join(" · ")
}

/** Text for the global search. */
export function trailText(e: TrailEvent): string[] {
  const s = trailOf(e)
  return s ? [s.step, s.clue].filter(Boolean) : []
}
