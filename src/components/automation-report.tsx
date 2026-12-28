"use client"

import { DriverIcon } from "@/components/driver-icon"
import { HoverCard } from "@/components/hover-card"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { PopoverTitle } from "@/components/ui/popover"
import { clipText } from "@/lib/mask-ref"
import { valueItem } from "@/lib/notebook/items"
import type { Snapshot } from "@/lib/notebook/types"
import { printable } from "@/lib/printable"
import { DRIVERS, driverOfReport, MAX_DRIVER, MAX_REASON, REASONS, SKILL_REASONS, type Level, type Report, type SessionDriver, type SessionSkill, type Source, type Timing } from "@/lib/threads/automation-report"
import { SIGNALS } from "@/lib/threads/signals"

// Who drove a session and how skilled they were, whose estimate that is, and what it is based
// on. Codes the dashboard doesn't know are shown as text.

export const LEVEL_LABELS: Record<Level, string> = { high: "高置信度", medium: "中等置信度", low: "低置信度" }
const SKILL_LABELS: Record<Level, string> = { high: "高", medium: "中", low: "低" }
export const SOURCE_LABELS: Record<Source, string> = {
  gideon: "启发式估计 · 来自 gideon",
  dashboard: "启发式估计 · 仪表盘估计（gideon 没有给出）",
}
export const ESTIMATE = "启发式估计"
export const NOT_EVIDENCE = "操作者和熟练程度是用于排序的启发式判断：不是证据，也不能用于封锁。"
const CARD_NOTE = "启发式估计，不是证据。不要用它来封锁或归因。"

const BADGE = "cursor-help rounded-4xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
const CARD = "w-80 space-y-2 text-left font-sans text-xs whitespace-normal"

/** `skill`: reasons for the sophistication, with the weight of each. */
function Reasons({ codes, seen, skill }: { codes: readonly string[]; seen?: { snapshot?: Snapshot }; skill?: boolean }) {
  if (!codes.length) return null
  return (
    <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
      {codes.map((code, i) => <li key={i}><ReasonLabel code={code} />{skill && <Points code={code} />}{seen && <> <AddToInvestigation item={valueItem("automation_reason", code, seen.snapshot)} /></>}</li>)}
    </ul>
  )
}

/** What a reason does to gideon's score, in words; nothing for a code without a known weight. */
function Points({ code }: { code: string }) {
  const t = useT()
  if (!Object.hasOwn(SKILL_REASONS, code)) return null
  const [n, less] = SKILL_REASONS[code].points
  const text = less ? t("加 {n} 分或减 {less} 分", { n, less: -less }) : n > 0 ? t("加 {n} 分", { n }) : t("减 {n} 分", { n: -n })
  return <> <span data-slot="reason-points" className="font-medium whitespace-nowrap text-foreground tabular-nums">({text})</span></>
}

/** The end of both cards: whose sessions a row's estimate is from, and what it must not be used for. */
function CardNotes({ highest }: { highest?: boolean }) {
  const t = useT()
  return (
    <div className="space-y-1 border-t pt-2 text-[11px] text-muted-foreground">
      {highest && <p>{t("此攻击者各会话中的最高者")}</p>}
      <p className="font-medium text-foreground">{t(CARD_NOTE)}</p>
    </div>
  )
}

/** The driver of a session with its confidence; hover or focus shows whose estimate it is and why. `highest`: of several sessions. */
export function DriverBadge({ driver: d, highest }: { driver: SessionDriver; highest?: boolean }) {
  const t = useT()
  const confidence = d.percent !== null ? `${d.percent}%` : d.confidence ? t(LEVEL_LABELS[d.confidence]) : ""
  const heuristic = `(${t(ESTIMATE)})`
  const own = clipText(d.name, MAX_DRIVER)
  const name = own ? <Printable text={own} /> : t(DRIVERS[d.id])
  return (
    <HoverCard
      slot="driver-trigger"
      cardSlot="driver-card"
      name={[own ? printable(own) : t(DRIVERS[d.id]), confidence, heuristic].filter(Boolean).join(" ")}
      className={BADGE}
      cardClassName={CARD}
      card={<>
        <PopoverTitle className="flex flex-wrap items-center gap-1.5 text-sm break-words">
          <DriverIcon id={d.id} className="size-4" /> {name} <span className="font-normal tabular-nums">{confidence}</span>
        </PopoverTitle>
        <p>{t(SOURCE_LABELS[d.source])}</p>
        {d.id === "unknown" && d.source === "dashboard" && <p className="text-muted-foreground">{t("没有足够的迹象。没有 gideon 的估计时，仪表盘只能识别语言模型。")}</p>}
        <Reasons codes={d.reasons} />
        {d.timing && <TimingLine timing={d.timing} />}
        <CardNotes highest={highest} />
      </>}
    >
      <Badge data-slot="driver-badge" data-driver={d.id} data-source={d.source} variant={d.id === "llm_agent" ? "secondary" : "outline"} className="max-w-60">
        <DriverIcon id={d.id} />
        <span className={d.id === "unknown" && !own ? "text-muted-foreground" : "truncate"}>{name}</span>
        {confidence && <span className="font-normal tabular-nums">{confidence}</span>}
      </Badge>
    </HoverCard>
  )
}

/** How skilled a session looks: a level and 0 to 100. `named`: where no heading says what it is. */
export function SkillBadge({ skill: s, named, highest }: { skill: SessionSkill; named?: boolean; highest?: boolean }) {
  const t = useT()
  const title = t("熟练程度")
  const level = t(SKILL_LABELS[s.level])
  return (
    <HoverCard
      slot="skill-trigger"
      cardSlot="skill-card"
      name={`${title}: ${level} ${s.score} / 100 (${t(ESTIMATE)})`}
      className={BADGE}
      cardClassName={CARD}
      card={<>
        <PopoverTitle className="text-sm">{title}: {level} <span className="font-normal tabular-nums">{s.score} / 100</span></PopoverTitle>
        <p>{t(SOURCE_LABELS[s.source])}</p>
        <Reasons codes={s.reasons} skill />
        <CardNotes highest={highest} />
      </>}
    >
      <Badge data-slot="skill-badge" data-level={s.level} data-source={s.source} variant={s.level === "high" ? "secondary" : "outline"}>
        {named && <span className="font-normal text-muted-foreground">{title}</span>}
        <span>{level}</span> <span className="font-normal tabular-nums">{s.score}</span>
      </Badge>
    </HoverCard>
  )
}

/** A reason code of gideon's: its name, and what it means. For a sign of the dashboard's own, the name. */
export function ReasonLabel({ code: whole }: { code: string }) {
  const t = useT()
  const code = clipText(whole, MAX_REASON)
  const known = [REASONS, SKILL_REASONS].find((of) => Object.hasOwn(of, code))?.[code]
  const own = Object.hasOwn(SIGNALS, code) ? SIGNALS[code as keyof typeof SIGNALS] : null
  return (
    <span data-slot="reason-label" data-code={code} className="break-words">
      {known ? <><span className="font-medium text-foreground">{t(known.label)}</span>: {t(known.about)}</> : own ? <span className="font-medium text-foreground">{t(own.label)}</span> : <Printable text={code} />}
    </span>
  )
}

/** Who gideon thinks drove the session, how sure it is and why. `seen`: where, for the "+" beside each reason. */
export function ReportView({ report: r, timing, seen }: { report: Report; timing?: Timing | null; seen?: Snapshot }) {
  const t = useT()
  return (
    <div data-slot="automation-report" className="space-y-1.5">
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <DriverBadge driver={driverOfReport(r, timing)} /> {t(SOURCE_LABELS.gideon)}
      </p>
      <Reasons codes={r.reasons} seen={{ snapshot: seen }} />
    </div>
  )
}

/** How skilled gideon thinks they were, and why. */
export function SkillView({ skill }: { skill: SessionSkill }) {
  const t = useT()
  return (
    <div data-slot="sophistication-report" className="space-y-1.5">
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <SkillBadge skill={skill} /> {t(SOURCE_LABELS[skill.source])}
      </p>
      <Reasons codes={skill.reasons} skill />
    </div>
  )
}

export function TimingLine({ timing }: { timing: Timing }) {
  const t = useT()
  const locale = useLocale()
  const s = (ms: number) => (ms / 1000).toLocaleString(locale, { maximumFractionDigits: 1 })
  const n = (x: number) => x.toLocaleString(locale)
  const { commands, gaps, spread, p90Ms, minMs, maxMs, backspaces, corrections } = timing
  const parts = [
    commands !== undefined && t("{n} 条命令", { n: n(commands) }),
    // Without a gap, gideon sends zeros.
    ...(gaps === 0
      ? [t("命令太少，无法衡量间隔")]
      : [
          t("输入间隔：中位数 {median} 秒，共 {n} 个间隔", { median: s(timing.medianMs), n: n(gaps) }),
          spread?.kind === "iqr" && t("中间一半相差 {spread} 秒", { spread: s(spread.ms) }),
          spread?.kind === "stdDev" && t("标准差 {spread} 秒", { spread: s(spread.ms) }),
          p90Ms !== undefined && t("90% 不超过 {p90} 秒", { p90: s(p90Ms) }),
          minMs !== undefined && maxMs !== undefined && t("最短 {min} 秒，最长 {max} 秒", { min: s(minMs), max: s(maxMs) }),
        ]),
    backspaces !== undefined && t("退格 {n} 次", { n: n(backspaces) }),
    corrections !== undefined && t("更正 {n} 次", { n: n(corrections) }),
  ]
  return (
    <p data-slot="timing" className="text-xs text-muted-foreground tabular-nums">
      {parts.filter(Boolean).join(" · ")}
      {timing.reported && <> ({t("由 gideon 测量")})</>}
    </p>
  )
}
