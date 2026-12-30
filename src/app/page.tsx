"use client"

import { useMemo, useState } from "react"
import { RefreshCwIcon } from "lucide-react"
import { useDrill } from "@/components/drill/drill"
import { useLive, useLiveEvents } from "@/components/live"
import { CountryTag } from "@/components/drill/parts"
import { PageHeader } from "@/components/page-header"
import { RangeTabs } from "@/components/range-tabs"
import { AttackMap } from "@/components/overview/attack-map"
import { BarList } from "@/components/overview/bar-list"
import { CredentialsCard } from "@/components/overview/credentials-card"
import { HourHeatmap } from "@/components/overview/hour-heatmap"
import { KpiCards } from "@/components/overview/kpi-cards"
import { LiveFeed } from "@/components/overview/live-feed"
import { LoadedFrom } from "@/components/overview/loaded-from"
import { ProtocolCard } from "@/components/overview/protocol-card"
import { TimelineChart } from "@/components/overview/timeline-chart"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useT } from "@/components/i18n"
import { useApi } from "@/lib/fetcher"
import { useSearchQuery, withSearch } from "@/components/search"
import { eventsHref } from "@/lib/filters"
import { valueItem } from "@/lib/notebook/items"
import type { ItemType } from "@/lib/notebook/types"
import { protocolColor } from "@/lib/protocols"
import { KindLabel } from "@/components/protocol-badge"
import { addLiveTotals, type LiveTotals } from "@/lib/live"
import type { Stats, TotalsKey } from "@/lib/types"

const RANGE_OPTIONS = [
  { value: "1h", label: "1 小时" },
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
]

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[118px] rounded-xl" />)}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-[390px] rounded-xl lg:col-span-2" />
        <Skeleton className="h-[390px] rounded-xl" />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Skeleton className="h-[360px] rounded-xl xl:col-span-2" />
        <Skeleton className="h-[360px] rounded-xl" />
      </div>
    </div>
  )
}

export default function OverviewPage() {
  const t = useT()
  const drill = useDrill()
  const [range, setRange] = useState("24h")
  const q = useSearchQuery()
  const live = useLive()
  // While live events stream, the counts move with every event and the full stats refresh less often.
  const { data: fetched, error, loading, reload } = useApi<Stats>(withSearch(`/api/stats?range=${range}`, q), live ? 60_000 : 15_000)
  const [added, setAdded] = useState<{ base: Stats | null; totals: LiveTotals }>({ base: fetched, totals: {} })
  if (added.base !== fetched) setAdded({ base: fetched, totals: {} })
  useLiveEvents((e) => setAdded((a) => ({ ...a, totals: addLiveTotals(a.totals, e.event) })))
  const data = useMemo(() => {
    if (!fetched || Object.keys(added.totals).length === 0) return fetched
    const totals = { ...fetched.totals }
    for (const [k, n] of Object.entries(added.totals) as [TotalsKey, number][]) totals[k] += n
    return { ...fetched, totals }
  }, [fetched, added.totals])
  const href = (param: string) => (k: string) => eventsHref({ [param]: k, range })
  const item = (type: ItemType) => (k: string) => valueItem(type, k)
  const geo = data?.extra?.geo ?? {}
  const serviceKinds = new Map((data?.extra?.serviceActivity ?? []).map((s) => [s.key, s.kind]))

  return (
    <>
      <PageHeader title={t("概览")} description={live ? t("蜜罐攻击态势，实时更新") : t("蜜罐攻击态势，每 15 秒自动刷新")}>
        {data?.source === "demo" && (
          <Badge variant="secondary" title={t("未找到日志文件 {file}", { file: data.logFile })}>
            {t("演示数据")}
          </Badge>
        )}
        <RangeTabs value={range} onChange={setRange} options={RANGE_OPTIONS} className="hidden sm:inline-flex" />
        <Button variant="outline" size="icon" onClick={reload} aria-label={t("刷新")}>
          <RefreshCwIcon className={loading ? "animate-spin" : ""} />
        </Button>
      </PageHeader>

      <div className="flex flex-col gap-4 p-4 md:p-6">
        <RangeTabs value={range} onChange={setRange} options={RANGE_OPTIONS} className="self-start sm:hidden" />
        {error && <p className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
        {!data ? (
          <OverviewSkeleton />
        ) : (
          <>
            {!!data.extra?.dataFrom && !data.extra.rangeLoaded && <LoadedFrom at={data.extra.dataFrom} />}
            <KpiCards stats={data} />

            <div className="grid gap-4 lg:grid-cols-3">
              <div className="min-w-0 lg:col-span-2">
                <TimelineChart stats={data} />
              </div>
              <ProtocolCard protocols={data.protocols} statuses={data.extra?.statuses} range={range} />
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
              <div className="min-w-0 xl:col-span-2">
                <AttackMap stats={data} />
              </div>
              {/* The feed scrolls inside the map's height instead of stretching the row. */}
              <div className="relative min-h-[420px]">
                <LiveFeed className="xl:absolute xl:inset-0" />
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <BarList
                title={t("Top 攻击者")}
                description={t("点击查看攻击者画像")}
                items={data.topIps}
                keyLabel={t("来源 IP")}
                keyType="ip"
                onSelect={drill.openIp}
                itemFor={item("ip")}
                prefixFor={(ip) => <CountryTag code={geo[ip]?.country} title={geo[ip]?.countryName} />}
                color="var(--chart-8)"
                showShare
              />
              {data.extra ? (
                <CredentialsCard items={data.extra.credentials} range={range} />
              ) : (
                <BarList title={t("Top 密码")} items={data.topPasswords} keyLabel={t("密码")} hrefFor={href("password")} color="var(--chart-4)" />
              )}
              <BarList title={t("Top 命令")} description="SSH / TELNET / TCP / MCP / FTP" items={data.topCommands} keyLabel={t("命令")} hrefFor={href("command")} itemFor={item("command")} color="var(--chart-2)" />
              <BarList title={t("Top 请求路径")} description="HTTP" items={data.topUris} keyLabel={t("请求路径")} hrefFor={href("uri")} itemFor={item("path")} />
              <BarList title={t("命中服务")} description={t("按服务 description 统计")} items={data.services}
                keyLabel={t("服务")}
                hrefFor={href("service")}
                mono={false}
                color="var(--chart-3)"
                colorFor={(k) => (serviceKinds.has(k) ? protocolColor(serviceKinds.get(k) ?? "") : "var(--chart-3)")}
                prefixFor={(k) => (serviceKinds.has(k) ? <KindLabel kind={serviceKinds.get(k) ?? ""} className="w-16 shrink-0 font-mono text-[10px] text-muted-foreground" /> : null)}
                showShare
              />
              {data.extra ? (
                <HourHeatmap hourly={data.extra.hourly} start={data.extra.hourlyStart} dataFrom={data.extra.dataFrom} />
              ) : (
                <BarList title="Top User-Agent" items={data.topUserAgents} keyLabel="User-Agent" hrefFor={href("ua")} itemFor={item("client")} />
              )}
              <BarList title={t("Top 用户名")} items={data.topUsers} keyLabel={t("用户名")} hrefFor={href("user")} color="var(--chart-4)" />
              <BarList title={t("Top 密码")} items={data.topPasswords} keyLabel={t("密码")} hrefFor={href("password")} color="var(--chart-4)" />
              {data.extra && <BarList title="Top User-Agent" items={data.topUserAgents} keyLabel="User-Agent" hrefFor={href("ua")} itemFor={item("client")} />}
            </div>
          </>
        )}
      </div>
    </>
  )
}
