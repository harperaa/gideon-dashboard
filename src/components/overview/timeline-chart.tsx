"use client"

import { useMemo } from "react"
import { useRouter } from "next/navigation"
import { MousePointerClickIcon } from "lucide-react"
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart"
import { useLocale, useT } from "@/components/i18n"
import { eventsHref } from "@/lib/filters"
import { loadedPart } from "@/lib/loaded"
import { isLlmKind, PROTOCOL_CHART } from "@/lib/protocols"
import type { Stats } from "@/lib/types"

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })

function fmt(range: string, locale: string) {
  const opts: Intl.DateTimeFormatOptions =
    range === "1h" || range === "24h"
      ? { hour: "2-digit", minute: "2-digit" }
      : range === "7d"
        ? { month: "numeric", day: "numeric", hour: "2-digit" }
        : { month: "numeric", day: "numeric" }
  const f = new Intl.DateTimeFormat(locale, opts)
  return (t: number) => f.format(new Date(t))
}

/** Stacked events per protocol over time. Clicking a bucket opens its events. */
export function TimelineChart({ stats }: { stats: Stats }) {
  // Only draw protocols that actually appear, in fixed order (colours stay put).
  const present = Object.keys(PROTOCOL_CHART).filter((p) => stats.timeline.some((r) => (r[p] as number) > 0))
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  const format = useMemo(() => fmt(stats.range, locale), [stats.range, locale])
  const bucket = stats.timeline.length > 1 ? Number(stats.timeline[1].t) - Number(stats.timeline[0].t) : 3600_000
  const dataFrom = stats.extra?.dataFrom
  const isUnknown = (at: number) => loadedPart(at, at + bucket, dataFrom) === "none"
  const label = (at: number) => (loadedPart(at, at + bucket, dataFrom) === "part" ? t("{n}（仅部分加载）", { n: format(at) }) : format(at))
  // Their time alone: the axis keeps the whole range, and nothing is drawn where nothing is known.
  const rows = stats.timeline.map((r) => (isUnknown(Number(r.t)) ? { t: r.t } : r))
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("攻击趋势")}</CardTitle>
        <CardDescription>{t("按协议堆叠的事件数")}</CardDescription>
        <CardAction className="hidden items-center gap-1 text-xs text-muted-foreground sm:flex">
          <MousePointerClickIcon className="size-3.5" />
          {t("点击时间段查看事件")}
        </CardAction>
      </CardHeader>
      <CardContent>
        <ChartContainer config={PROTOCOL_CHART} className="aspect-auto h-[300px] w-full [&_.recharts-surface]:cursor-pointer">
          <AreaChart
            data={rows}
            margin={{ left: -12, right: 8, top: 8 }}
            onClick={(state) => {
              const at = Number(state?.activeLabel)
              if (!Number.isFinite(at) || at <= 0 || isUnknown(at)) return
              router.push(eventsHref({ from: at, to: at + bucket, range: "all" }))
            }}
          >
            <defs>
              {present.map((p) => (
                <linearGradient key={p} id={`fill-${p}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={`var(--color-${p})`} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={`var(--color-${p})`} stopOpacity={0.04} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid vertical={false} strokeOpacity={0.4} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              tickFormatter={format}
              tickLine={false}
              axisLine={false}
              minTickGap={40}
            />
            <YAxis tickLine={false} axisLine={false} allowDecimals={false} width={48} tickFormatter={(v: number) => compact.format(v)} />
            <ChartTooltip
              cursor={{ strokeDasharray: "3 3" }}
              content={<ChartTooltipContent indicator="line" labelFormatter={(_, p) => label(Number(p?.[0]?.payload?.t))} />}
            />
            {present.map((p) => (
              <Area
                key={p}
                dataKey={p}
                type="monotone"
                stackId="a"
                stroke={`var(--color-${p})`}
                strokeWidth={1.5}
                // LLM-backed variants share their base hue: a dashed edge tells them apart.
                strokeDasharray={isLlmKind(p) ? "4 2" : undefined}
                fill={`url(#fill-${p})`}
                isAnimationActive={false}
                activeDot={{ r: 3, strokeWidth: 2, stroke: "var(--card)" }}
              />
            ))}
            {present.length > 1 && <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-3 gap-y-1 whitespace-nowrap" />} />}
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}
