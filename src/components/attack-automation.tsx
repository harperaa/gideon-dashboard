"use client"

import Link from "next/link"
import { TriangleAlertIcon } from "lucide-react"
import { AttackChips } from "@/components/attack"
import { LEVEL_LABELS, ReportView, SOURCE_LABELS, TimingLine } from "@/components/automation-report"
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
import type { Signal, SignalId } from "@/lib/threads/automation"
import { isOff, threadHref, threadParams, type AutomatedSession, type AutomatedSessions, type ThreadFilter, type ThreadsOff } from "@/lib/threads/types"
import { cn } from "cn"

/** What was seen, and what else it could be. */
const SIGNALS: Record<SignalId, { label: string; text: string; but: string }> = {
  steady: { label: "节奏均匀", text: "每次输入之间的停顿几乎相同，像是在等待模型回答。", but: "带固定等待的脚本也会这样。" },
  fast: { label: "机器速度", text: "大多数输入相隔不超过 1 秒。", but: "任何机器人都会这样。" },
  composed: { label: "命令写法统一", text: "{total} 条命令中有 {n} 条同时使用了串联、隐藏错误、限制输出或分隔线中的至少两种，这是模型常见的写法。", but: "写得仔细的脚本也会这样。" },
  prose: { label: "输入中有句子", text: "{n} 条输入在应该是命令的地方包含英文句子。", but: "也可能是有人在与诱饵对话。" },
  prompt: { label: "类似提示词的文字", text: "{n} 条输入包含给语言模型的指示。", but: "寻找 AI 服务的扫描器也会发送它们。" },
  bait: { label: "很快用上了诱饵", text: "读取诱饵后 5 分钟内使用了诱饵令牌。", but: "阅读速度快的人也能做到。" },
  promptBait: { label: "执行了植入的指令（提示词诱饵）", text: "最有力的证据：{n} 次照做了诱饵中写给语言模型的指令。", but: "几乎没有其他解释。" },
  atlas: { label: "分析员提到 ATLAS", text: "分析员为此会话给出了 {n} 项 ATLAS 技术。", but: "分析员也可能出错。" },
}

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
        <span className="ml-auto flex items-center gap-1">
          <ItemActions item={session} />
          <Button size="sm" variant="outline" onClick={() => drill.openSession(s.id)}>{t("会话回放")}</Button>
        </span>
      </header>
      {report ? <ReportView report={report} seen={seen} /> : <p className="text-xs text-muted-foreground">{t(SOURCE_LABELS.dashboard)}</p>}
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
          {data.items.length === 0 && <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{t("所选时间内没有会话显示出足够的迹象")}</p>}
          {data.items.map((s) => <SessionCard key={`${s.ip} ${s.id}`} session={s} />)}
          {data.total > data.items.length && <p className="text-xs text-muted-foreground">{t("仅显示前 {n} 个，请缩短时间范围", { n: n(data.items.length) })}</p>}
        </>
      )}
    </div>
  )
}
