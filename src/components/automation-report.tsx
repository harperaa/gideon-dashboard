"use client"

import { BotIcon, CircleHelpIcon, TerminalIcon, UserIcon } from "lucide-react"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { valueItem } from "@/lib/notebook/items"
import type { Snapshot } from "@/lib/notebook/types"
import { DRIVERS, driverOfReport, REASONS, type DriverId, type Level, type Report, type SessionDriver, type Timing } from "@/lib/threads/automation-report"

// Who drove a session, why gideon thinks so, and the timing it is based on. Codes the
// dashboard doesn't know are shown as text.

export const LEVEL_LABELS: Record<Level, string> = { high: "高置信度", medium: "中等置信度", low: "低置信度" }
export const SOURCE_LABELS: Record<SessionDriver["source"], string> = {
  gideon: "来源：gideon（启发式）",
  dashboard: "来源：仪表盘自己的启发式判断（gideon 没有给出）",
}
const ICONS: Record<DriverId, typeof BotIcon> = { llm_agent: BotIcon, human: UserIcon, script: TerminalIcon, unknown: CircleHelpIcon }

/** The driver of a session with its confidence. A heuristic: the tooltip says whose. */
export function DriverBadge({ driver: d }: { driver: SessionDriver }) {
  const t = useT()
  const Icon = ICONS[d.id]
  return (
    <Badge data-slot="driver-badge" data-driver={d.id} variant={d.id === "llm_agent" ? "secondary" : "outline"} className="max-w-60" title={t(SOURCE_LABELS[d.source])}>
      <Icon aria-hidden />
      <span className="truncate">{d.name ? <Printable text={d.name} /> : t(DRIVERS[d.id])}</span>
      {d.percent !== null ? <span className="font-normal tabular-nums">{d.percent}%</span> : d.confidence && <span className="font-normal">{t(LEVEL_LABELS[d.confidence])}</span>}
    </Badge>
  )
}

/** One of gideon's reason codes: its name, and what it means. */
export function ReasonLabel({ code }: { code: string }) {
  const t = useT()
  const known = Object.hasOwn(REASONS, code) ? REASONS[code] : null
  return (
    <span data-slot="reason-label" data-code={code} className="break-words">
      {known ? <><span className="font-medium text-foreground">{t(known.label)}</span>: {t(known.about)}</> : <Printable text={code} />}
    </span>
  )
}

/** Who gideon thinks drove the session, how sure it is and why. `seen`: where, for the "+" beside each reason. */
export function ReportView({ report: r, seen }: { report: Report; seen?: Snapshot }) {
  const t = useT()
  return (
    <div data-slot="automation-report" className="space-y-1.5">
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <DriverBadge driver={driverOfReport(r)} /> {t(SOURCE_LABELS.gideon)}
      </p>
      {r.reasons.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{r.reasons.map((code, i) => <li key={i}><ReasonLabel code={code} /> <AddToInvestigation item={valueItem("automation_reason", code, seen)} /></li>)}</ul>}
    </div>
  )
}

export function TimingLine({ timing }: { timing: Timing }) {
  const t = useT()
  const locale = useLocale()
  const s = (ms: number) => (ms / 1000).toLocaleString(locale, { maximumFractionDigits: 1 })
  const n = (x: number) => x.toLocaleString(locale)
  const { gaps, spread, p90Ms, minMs, maxMs, backspaces, corrections } = timing
  const parts = [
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
