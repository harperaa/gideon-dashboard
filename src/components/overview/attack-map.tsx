"use client"

import { useMemo, useState } from "react"
import { MapPinOffIcon } from "lucide-react"
import { useDrill } from "@/components/drill/drill"
import { CountryTag } from "@/components/drill/parts"
import { RankList } from "@/components/overview/bar-list"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useLocale, useT } from "@/components/i18n"
import { eventsHref } from "@/lib/filters"
import type { Stats } from "@/lib/types"
import { LAND_DOTS, LAT_BOTTOM, LAT_TOP } from "./world"

const W = 720
const H = (LAT_TOP - LAT_BOTTOM) * 2
const px = (lon: number) => (lon + 180) * 2
const py = (lat: number) => (LAT_TOP - lat) * 2

/** Attack origins on a dot-matrix world map, with top countries / ASNs beside it. */
export function AttackMap({ stats }: { stats: Stats }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const [hover, setHover] = useState<number | null>(null)
  const [tab, setTab] = useState("country")
  const points = useMemo(() => stats.extra?.mapPoints ?? [], [stats.extra])
  const max = Math.max(1, ...points.map((p) => p.count))
  const radius = (c: number) => 2.5 + Math.sqrt(c / max) * 13
  // Draw big bubbles first so small ones stay clickable on top.
  const ordered = useMemo(() => points.map((p, i) => ({ ...p, i })).sort((a, b) => b.count - a.count), [points])
  const hp = hover !== null ? points[hover] : null
  const countries = stats.extra?.countries ?? []
  const asns = stats.extra?.asns ?? []

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("攻击来源地图")}</CardTitle>
        <CardDescription>{t("气泡大小表示事件数；点击查看攻击者画像")}</CardDescription>
        <CardAction>
          <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
            <TabsList>
              <TabsTrigger value="country">{t("国家/地区")}</TabsTrigger>
              <TabsTrigger value="asn">ASN</TabsTrigger>
            </TabsList>
          </Tabs>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="relative">
          <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label={t("攻击来源地图")}>
            <g className="fill-muted-foreground/30">
              {LAND_DOTS.map(([lon, lat]) => (
                <circle key={`${lon},${lat}`} cx={px(lon)} cy={py(lat)} r={2.6} />
              ))}
            </g>
            {ordered.slice(0, 3).map((p) => (
              <circle key={`pulse-${p.ip}`} cx={px(p.lon)} cy={py(p.lat)} r={radius(p.count)} className="map-pulse" fill="none" stroke="var(--chart-8)" strokeWidth={1.5} />
            ))}
            {ordered.map((p) => (
              <circle
                key={p.ip}
                cx={px(p.lon)}
                cy={py(p.lat)}
                r={radius(p.count)}
                fill="var(--chart-8)"
                fillOpacity={hover === p.i ? 0.9 : 0.45}
                stroke="var(--card)"
                strokeWidth={1}
                className="cursor-pointer transition-[fill-opacity]"
                onMouseEnter={() => setHover(p.i)}
                onMouseLeave={() => setHover((h) => (h === p.i ? null : h))}
                onClick={() => drill.openIp(p.ip)}
              />
            ))}
          </svg>
          {hp && (
            <div
              className="pointer-events-none absolute z-10 min-w-40 -translate-x-1/2 -translate-y-full rounded-lg border bg-popover px-3 py-2 text-xs shadow-md"
              style={{ left: `${(px(hp.lon) / W) * 100}%`, top: `calc(${(py(hp.lat) / H) * 100}% - 10px)` }}
            >
              <div className="font-mono font-medium">{hp.ip}</div>
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <CountryTag code={hp.country} />
                {hp.countryName}
                {hp.city && ` · ${hp.city}`}
              </div>
              <div className="mt-1 tabular-nums">{t("{n} 个事件", { n: hp.count.toLocaleString(locale) })}</div>
            </div>
          )}
          {points.length === 0 && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
              <MapPinOffIcon className="size-5" />
              {t("未配置地理信息（DASHBOARD_GEO_FILE）")}
            </div>
          )}
        </div>
        <div className="min-w-0">
          {tab === "country" ? (
            <RankList
              items={countries}
              mono={false}
              showShare
              color="var(--chart-8)"
              hrefFor={(k) => eventsHref({ country: k, range: stats.range })}
              empty={t("暂无数据")}
              className="grid gap-x-6 space-y-0 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-5"
            />
          ) : (
            <RankList
              items={asns}
              showShare
              color="var(--chart-8)"
              hrefFor={(k) => eventsHref({ asn: k, range: stats.range })}
              className="grid gap-x-6 space-y-0 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-5"
            />
          )}
        </div>
      </CardContent>
    </Card>
  )
}
