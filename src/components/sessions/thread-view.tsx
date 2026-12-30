"use client"

import { useMemo, useState } from "react"
import { MaximizeIcon, UserSearchIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react"
import { EnrichmentView } from "@/components/analysis"
import { useDrill } from "@/components/drill/drill"
import { Fact, GeoLine } from "@/components/drill/parts"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { KnownLine, useKnown } from "@/components/opencti"
import { PulseCount, usePulses } from "@/components/otx"
import { Printable } from "@/components/printable"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { enrichmentOf } from "@/lib/analysis"
import { api, useApi } from "@/lib/fetcher"
import { dateTime, duration } from "@/lib/format"
import { valueItem } from "@/lib/notebook/items"
import type { WithKnown } from "@/lib/opencti"
import type { WithPulses } from "@/lib/otx"
import type { Sort } from "@/lib/sort"
import { isOff, THREAD_DEFAULT_SORT, threadParams, type Mark, type Step, type Thread, type ThreadFilter, type ThreadPage, type ThreadsOff } from "@/lib/threads/types"
import { RankedTable } from "./ranked"
import { ScoreBar, ScoreHelp } from "./score"
import { StageLegend, StageTrack } from "./stages"
import { Findings, LoginLinks, Shared, Steps } from "./steps"
import { Swimlane } from "./swimlane"
import { ZoomStrip } from "./zoom-strip"

/** Shorter than this, the lanes don't zoom in any further. */
const MIN_SPAN = 10_000

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  )
}

/** Everything one source IP did, across services. `filter.from` / `to` are the zoom. */
export function ThreadView({ filter, onZoom, off }: {
  filter: ThreadFilter & { ip: string }
  onZoom: (range: { from: number; to: number } | null) => void
  off: React.ReactNode
}) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const dt = useMemo(() => dateTime(locale), [locale])
  const [sort, setSort] = useState<Sort>(THREAD_DEFAULT_SORT)
  const { data, error } = useApi<(Thread & WithPulses & WithKnown) | ThreadsOff>(`/api/threads/attacker?${threadParams(filter)}`, 30_000)
  const pulses = usePulses(data && !isOff(data) ? data.otx : undefined)
  const known = useKnown(data && !isOff(data) ? data.opencti : undefined)

  if (data && isOff(data)) return off
  if (error && !data) return <p role="alert" className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>
  if (!data) return <div className="space-y-3"><Skeleton className="h-32" /><Skeleton className="h-64" /></div>
  const { totals } = data
  if (!totals)
    return (
      <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
        <span className="font-mono"><Printable text={data.ip} /></span> ·{t("所选范围和筛选条件下没有事件")}
      </p>
    )

  const enrichment = enrichmentOf({ Enrichment: data.enrichment })
  const zoomed = !!(filter.from || filter.to)
  const span = data.to - data.from
  const zoom = (from: number, to: number) => {
    const half = Math.max(MIN_SPAN, to - from) / 2
    const mid = (from + to) / 2
    const next = { from: Math.round(mid - half), to: Math.round(mid + half) }
    onZoom(next.from <= totals.start && next.to >= totals.end ? null : next)
  }
  // The session, and on top of it the event where the stage was first reached.
  const openMark = async (session: string, mark: Mark) => {
    drill.openSession(session)
    const query = threadParams({ ...filter, from: mark.at, to: mark.at + 1000 })
    query.set("session", session)
    query.set("only", mark.stage)
    const found = await api<ThreadPage<Step> | ThreadsOff>(`/api/threads/events?${query}&pageSize=10`).catch(() => null)
    if (found && !isOff(found) && found.items.length) drill.openEvent(found.items[0].event)
  }
  const facts: [string, string][] = [
    [t("会话数"), totals.sessions.toLocaleString(locale)], [t("服务数"), totals.services.toLocaleString(locale)], [t("事件"), totals.events.toLocaleString(locale)],
    [t("命令数"), totals.commands.toLocaleString(locale)], [t("尝试的凭据"), totals.credentials.toLocaleString(locale)], [t("上传的文件"), totals.uploads.toLocaleString(locale)],
    [t("诱饵令牌使用"), totals.canaries.toLocaleString(locale)], [t("诱饵读取"), totals.baitReads.toLocaleString(locale)],
  ]

  return (
    <>
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-1">
            <h2 className="font-mono text-lg font-semibold break-all"><Printable text={data.ip} /></h2>
            <AddToInvestigation item={valueItem("ip", data.ip, { time: new Date(totals.end).toISOString() })} />
          </div>
          <PulseCount pulses={pulses(data.ip)} />
          <KnownLine known={known(data.ip)} />
          <ScoreBar score={data.score} />
          <ScoreHelp totals={totals} />
          <StageTrack mask={totals.mask} />
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => drill.openIp(data.ip)}><UserSearchIcon /> {t("攻击者画像")}</Button>
        </div>
        <GeoLine geo={data.geo} />
        <p className="text-xs tabular-nums text-muted-foreground">
          {dt.format(totals.start)} → {dt.format(totals.end)} · {t("活跃 {d}", { d: duration(totals.end - totals.start) })}
        </p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
          {facts.map(([label, value]) => <Fact key={label} label={label} value={value} />)}
        </div>
        {enrichment && <EnrichmentView enrichment={enrichment} />}
      </section>

      <Panel title={t("时间线")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StageLegend />
          <div className="flex gap-1">
            <Button size="icon-sm" variant="outline" aria-label={t("放大")} disabled={span <= MIN_SPAN} onClick={() => zoom(data.from + span / 4, data.to - span / 4)}><ZoomInIcon /></Button>
            <Button size="icon-sm" variant="outline" aria-label={t("缩小")} disabled={!zoomed} onClick={() => zoom(data.from - span / 2, data.to + span / 2)}><ZoomOutIcon /></Button>
            <Button size="sm" variant="outline" disabled={!zoomed} onClick={() => onZoom(null)}><MaximizeIcon /> {t("显示全部")}</Button>
          </div>
        </div>
        <Swimlane thread={data} onSession={drill.openSession} onMark={(id, m) => void openMark(id, m)} onZoom={zoom} />
        {data.moreLanes > 0 && <p className="text-xs text-muted-foreground">{t("还有 {n} 个服务未显示，请按服务筛选", { n: data.moreLanes })}</p>}
        {data.histogram && <ZoomStrip hist={data.histogram} from={data.from} to={data.to} onZoom={onZoom} />}
        <p className="text-xs text-muted-foreground">{t("没有会话 ID 的 HTTP 和 MCP 请求按时间归为会话：{n} 分钟内没有请求即结束。", { n: data.gapMinutes })}</p>
      </Panel>

      {data.links.length > 0 && (
        <Panel title={t("登录 → shell")}>
          <LoginLinks ip={data.ip} links={data.links} more={data.moreLinks} />
        </Panel>
      )}
      <Findings filter={filter} />
      <Panel title={zoomed ? t("所选时间内的会话") : t("会话数")}>
        <RankedTable view="sessions" filter={filter} sort={sort} onSort={setSort} />
      </Panel>
      <Panel title={t("逐步事件")}>
        <Steps filter={filter} />
      </Panel>
      <Shared key={filter.ip} ip={filter.ip} />
    </>
  )
}
