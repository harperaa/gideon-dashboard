"use client"

import Link from "next/link"
import { TriangleAlertIcon } from "lucide-react"
import { AttackChips } from "@/components/attack"
import { DriverBadge, LEVEL_LABELS, ReportView, SkillBadge, SOURCE_LABELS, TimingLine } from "@/components/automation-report"
import { useDrill } from "@/components/drill/drill"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { Printable } from "@/components/printable"
import { LokiOff } from "@/components/sessions/loki-off"
import { ServiceName } from "@/components/sessions/ranked"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { CANARY_ACTIONS, CANARY_WHERE, canaryLabel, PROMPT_BAIT } from "@/lib/canary"
import { useApi } from "@/lib/fetcher"
import { dateTime, duration } from "@/lib/format"
import { canaryItem, sessionItem, valueItem } from "@/lib/notebook/items"
import type { Snapshot } from "@/lib/notebook/types"
import type { Signal } from "@/lib/threads/automation"
import { SIGNALS } from "@/lib/threads/signals"
import { isOff, threadHref, threadParams, type AutomatedSession, type AutomatedSessions, type ThreadFilter, type ThreadsOff } from "@/lib/threads/types"
import { cn } from "cn"

/** `points`: they count, because gideon has no view of its own. */
function SignalRow({ signal: s, points, seen }: { signal: Signal; points: boolean; seen: Snapshot }) {
  const t = useT()
  const { label, text, but } = SIGNALS[s.id]
  return (
    <li className={cn("grid gap-2 text-sm", points && "grid-cols-[2.5rem_minmax(0,1fr)]")}>
      {points && <span className="font-mono text-xs leading-5 tabular-nums text-muted-foreground">+{s.points}</span>}
      <div>
        <span className="font-medium">{t(label)}</span>
        <p className="text-xs text-muted-foreground">{t(text, s.values)} {t(but)}</p>
        {s.example && <code className="mt-0.5 block rounded bg-muted/50 px-1.5 py-0.5 text-xs break-all"><Printable text={s.example} /></code>}
        {s.hits && (
          <ul className="mt-1 space-y-1 text-xs">
            {s.hits.map((h, i) => (
              <li key={i} className="rounded bg-muted/50 px-1.5 py-0.5 break-words">
                {[canaryLabel(CANARY_ACTIONS, h.action, t), canaryLabel(CANARY_WHERE, h.where, t), h.label].filter(Boolean).map((x, k) => <span key={k}>{k > 0 && " · "}<Printable text={x} /></span>)}{" "}
                <AddToInvestigation item={canaryItem({ ...h, type: PROMPT_BAIT }, seen)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  )
}

function SessionCard({ session: s }: { session: AutomatedSession }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const { confidence, score, signals, timing, techniques, report } = s.automation
  const session = sessionItem({ ...s, protocol: s.service.kind, service: s.service.name })
  const { time, ip, protocol, service } = session.snapshot!
  const seen = { time, ip, protocol, service }
  const percent = report?.percent == null ? "" : ` · ${report.percent}%`
  return (
    <article className="space-y-3 rounded-xl border bg-card p-4">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Badge variant={confidence === "high" ? "default" : confidence === "medium" ? "secondary" : "outline"}>{t(LEVEL_LABELS[confidence])}{report?.llm && percent}</Badge>
        <Link href={threadHref(s.ip)} title={t("打开攻击者线索")} className="font-mono text-xs font-medium hover:underline"><Printable text={s.ip} /></Link>
        <AddToInvestigation item={valueItem("ip", s.ip, seen)} className="-ml-2" />
        <ServiceName service={s.service} />
        <span className="text-xs text-muted-foreground tabular-nums">{dateTime(locale).format(s.start)} · {duration(s.end - s.start)}</span>
        <SkillBadge skill={s.sophistication} named />
        <span className="ml-auto flex items-center gap-1">
          <ItemActions item={session} />
          <Button size="sm" variant="outline" onClick={() => drill.openSession(s.id)}>{t("会话回放")}</Button>
        </span>
      </header>
      {report ? <ReportView report={report} timing={timing} seen={seen} /> : <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><DriverBadge driver={s.driver} /> {t(SOURCE_LABELS.dashboard)}</p>}
      {report && !report.llm && <p className="text-xs text-muted-foreground">{t("gideon 认为操作者不是语言模型。因为它执行了植入的指令，仍列在这里。")}</p>}
      {signals.length > 0 && <ul className="space-y-2">{signals.map((x) => <SignalRow key={x.id} signal={x} points={!report} seen={seen} />)}</ul>}
      {timing && <TimingLine timing={timing} />}
      {(!report || techniques.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {!report && <span className="tabular-nums">{t("迹象总分 {n} / 100", { n: score })}</span>}
          {techniques.length > 0 && <><span>{t("可能对应的 ATLAS 技术")}</span><AttackChips ids={techniques} max={6} /></>}
        </div>
      )}
    </article>
  )
}

/** Sessions that a language model may have driven: a heuristic, and labelled as one. */
export function AutomationView({ filter }: { filter: ThreadFilter }) {
  const t = useT()
  const locale = useLocale()
  const { data, error } = useApi<AutomatedSessions | ThreadsOff>(`/api/threads/automation?${threadParams(filter)}`, 30_000)
  if (data && isOff(data)) return <LokiOff />
  const n = (x: number) => x.toLocaleString(locale)
  return (
    <div className="space-y-3">
      <div role="note" className="flex gap-3 rounded-xl border border-dashed p-4 text-sm">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <div className="space-y-1">
          <p className="font-medium">{t("启发式判断，不是结论")}</p>
          <p className="max-w-prose text-muted-foreground">
            {t("优先采用 gideon 对操作者的判断。gideon 没有给出时，仪表盘自己根据节奏、命令写法和文字寻找迹象。两者都可能出错，也会漏掉隐藏得好的攻击者。请先阅读会话，再下判断。")}{" "}
            <Link href="/docs#concept-llm-attackers" className="underline underline-offset-2 hover:text-foreground">{t("如何判断")}</Link>
          </p>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
      {!data && !error && <div className="h-40 animate-pulse rounded-xl border bg-card" />}
      {data && (
        <>
          <p className="text-sm text-muted-foreground">
            {t("{total} 个会话中有 {n} 个显示出迹象：高 {high}，中 {medium}，低 {low}。", { total: n(data.sessions), n: n(data.total), high: n(data.levels.high), medium: n(data.levels.medium), low: n(data.levels.low) })}{" "}
            {data.reported > 0 ? t("gideon 自己判断了 {n} 个会话的操作者，这些会话采用它的判断。", { n: n(data.reported) }) : t("此版本的 gideon 没有自己的判断，全部迹象由仪表盘计算。")}
          </p>
          {data.gate > 0 && (
            <p className="text-sm">
              <Link href={`/sessions?${threadParams({ ...filter, gate: true })}&view=sessions`} className="font-medium underline underline-offset-2">
                {t("{n} 个会话通过了推理关卡（强）", { n: n(data.gate) })}
              </Link>
            </p>
          )}
          {data.items.length === 0 && <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{t("所选时间内没有会话显示出足够的迹象")}</p>}
          {data.items.map((s) => <SessionCard key={`${s.ip} ${s.id}`} session={s} />)}
          {data.total > data.items.length && <p className="text-xs text-muted-foreground">{t("仅显示前 {n} 个，请缩短时间范围", { n: n(data.items.length) })}</p>}
        </>
      )}
    </div>
  )
}
