// The reasoning gate: a decoy asks for the answer to a puzzle before it "runs" something.
// gideon logs each step as an event of its own, with the ID of the web request it is about.
// Every name gideon uses for it is in this file, but for the `Msg` of the events (./analysis).
// The tool chain of an MCP decoy uses the same puzzles, with a `Msg` and an action of its own.
//
// The steps are only shown. They are kept out of the sessions' logs (lib/server/threads), so
// they change no count, time or estimate.
import { GATE_MSG, TOOL_CHAIN_MSG } from "@/lib/analysis"
import { clipText } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"

const CORRECT = "correct"
const LEAD = "lead"
const STRONG = "strong"

export const GATE_STEPS: Record<string, string> = {
  shown: "出示了题目",
  [CORRECT]: "回答正确",
  wrong: "回答错误",
  expired: "回答太晚",
  limited: "暂时不再出题",
}

/** What the visitor asked for. Only at these can a pass be strong (see isStrong). */
export const GATE_ACTIONS: Record<string, string> = {
  script_console: "脚本控制台",
  script_text: "脚本控制台（文本输出）",
  build_trigger: "触发构建",
  gateway_login: "AI 网关登录",
  gateway_keys: "AI 网关密钥页面",
  gateway_key_request: "申请 AI 网关密钥",
  notebook_login: "笔记本服务器登录",
  notebook_files: "笔记本服务器文件",
  notebook_terminal: "笔记本服务器终端",
  notebook_command: "笔记本服务器命令",
  tool_chain: "MCP 工具链",
}

/** The kinds of puzzle that are built in. Others are shown by their own name. */
export const GATE_FAMILIES: Record<string, string> = {
  "label-trades": "标签交换",
  "release-fallback": "发布与备用版本",
  "patch-order": "补丁顺序",
  "zone-signing": "区域签名",
  "next-in-line": "下一个轮到谁",
  "duty-calendar": "值班日历",
  "rack-leftovers": "机架剩余项",
}

export interface GateStep {
  /** One of GATE_STEPS; shown as it is when it is anything else. The same goes for the next two. */
  step: string
  action: string
  family: string
  /** Null when gideon didn't say, or not with a number that makes sense. */
  correctInRow: number | null
  /** Different kinds among the latest answers that were all correct and fast. */
  familiesInRow: number | null
  responseMs: number | null
  /** gideon sets it only on a correct answer. */
  fast: boolean
  /** Only on a correct answer. "lead": a person can do this too. "strong": see isStrong. */
  proof: string
}

/** gideon's own values are far smaller; these only bound what a malformed event can show. */
const MAX_TEXT = 100
const MAX_ROW = 1_000_000
const MAX_MS = 24 * 3600_000

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

const text = (v: unknown) => clipText(v, MAX_TEXT)
const number = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null)

/** `Gate` of an event: known fields only, each checked. Null without a step. */
export function readGate(v: unknown): GateStep | null {
  if (!isObj(v)) return null
  const step = text(v.Step)
  if (!step) return null
  return {
    step,
    action: text(v.Action),
    family: text(v.Family),
    correctInRow: number(v.CorrectInRow, MAX_ROW),
    familiesInRow: number(v.FamiliesInRow, MAX_ROW),
    responseMs: number(v.ResponseMs, MAX_MS),
    fast: v.Fast === true,
    proof: step === CORRECT ? text(v.Proof) : "",
  }
}

type GateEvent = Pick<GideonEvent, "Msg" | "Gate">

/** The step of the gate an event reports, or null. */
export const gateOf = (e: GateEvent): GateStep | null => (e.Msg === GATE_MSG || e.Msg === TOOL_CHAIN_MSG ? readGate(e.Gate) : null)

/** Several fast correct answers in a row, to different kinds of puzzle, at an action we know. */
export const isStrong = (g: GateStep) => g.proof === STRONG && Object.hasOwn(GATE_ACTIONS, g.action)
/** Also what gideon calls strong at an action we don't know: what it asks there isn't known either. */
export const isLead = (g: GateStep) => g.proof === LEAD || (g.proof === STRONG && !isStrong(g))
export const isStrongEvent = (e: GateEvent) => {
  const g = gateOf(e)
  return !!g && isStrong(g)
}

export type Translate = (key: string, vars?: Record<string, string | number>) => string

/** The UI text for a known value, else the value. */
export const gateLabel = (map: Record<string, string>, key: string, t: Translate) => (Object.hasOwn(map, key) ? t(map[key]) : key)

const seconds = (ms: number) => String(Math.round(ms / 100) / 10)

/** The time to answer and the row so far, as far as they are known. */
export function gateFacts(g: GateStep, t: Translate): string[] {
  return [
    g.responseMs !== null && t("{n} 秒后回答", { n: seconds(g.responseMs) }),
    g.correctInRow && t("连续答对 {n} 题", { n: g.correctInRow }),
    g.familiesInRow && t("快速答对 {n} 种题型", { n: g.familiesInRow }),
  ].filter((x) => typeof x === "string")
}

/** One line for tables and feeds; without `t`, in gideon's own words. */
export function gateSummary(g: GateStep, t?: Translate): string {
  if (!t) return [g.step, g.action, g.family, g.proof].filter(Boolean).join(" · ")
  return [gateLabel(GATE_STEPS, g.step, t), gateLabel(GATE_ACTIONS, g.action, t), gateLabel(GATE_FAMILIES, g.family, t), ...gateFacts(g, t)].filter(Boolean).join(" · ")
}

/** Text for the global search. */
export function gateText(e: GateEvent): string[] {
  const g = gateOf(e)
  return g ? [g.step, g.action, g.family, g.proof].filter(Boolean) : []
}

/** `events` with the steps among them, by time; both oldest first. Of the same second, a step follows its own request. */
export function withGates(events: readonly GideonEvent[], gates: readonly GideonEvent[]): GideonEvent[] {
  if (!gates.length) return [...events]
  const time = (e: GideonEvent) => Date.parse(e.DateTime) || 0
  const out = [...events]
  for (const g of gates) {
    const at = time(g)
    let i = out.length
    while (i > 0 && time(out[i - 1]) > at) i--
    // Back to its request, if that is of the same second, and behind the steps already there.
    for (let k = i; k > 0 && time(out[k - 1]) === at; k--) {
      if (g.ID && out[k - 1].ID === g.ID) {
        i = k
        break
      }
    }
    out.splice(i, 0, g)
  }
  return out
}
