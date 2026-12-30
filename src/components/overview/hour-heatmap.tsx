"use client"

import { useMemo } from "react"
import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import { LoadedFrom } from "@/components/overview/loaded-from"
import { eventsHref } from "@/lib/filters"
import { loadedPart } from "@/lib/loaded"
import { cn } from "cn"

const HOUR = 3600_000
/** An hour that nothing is known about: hatched, unlike the plain colour of a real 0. */
const UNKNOWN = "rounded-[3px] bg-[repeating-linear-gradient(135deg,var(--muted-foreground)_0_1px,transparent_1px_4px)] opacity-40 ring-1 ring-muted-foreground/50 ring-inset"

/**
 * Hour-by-day activity of the last 7 days (local time); each cell links to that hour's events.
 * `dataFrom`: see StatsExtra. The hours before it say so and link to nothing.
 */
export function HourHeatmap({ hourly, start, dataFrom }: { hourly: number[]; start: number; dataFrom: number | null }) {
  const t = useT()
  const noData = t("未加载数据")
  const locale = useLocale()
  const { rows, max } = useMemo(() => {
    const byDay = new Map<string, { label: string; cells: ({ from: number; to: number; count: number } | null)[] }>()
    const dayFmt = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric" })
    let max = 1
    hourly.forEach((count, i) => {
      const at = start + i * HOUR
      const d = new Date(at)
      const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
      let row = byDay.get(k)
      if (!row) byDay.set(k, (row = { label: dayFmt.format(d), cells: Array(24).fill(null) }))
      // When the clocks go back, an hour comes twice and has one cell for both.
      const cell = (row.cells[d.getHours()] ??= { from: at, to: at, count: 0 })
      cell.to = at + HOUR
      cell.count += count
      max = Math.max(max, cell.count)
    })
    return { rows: [...byDay.values()], max }
  }, [hourly, start, locale])
  const hourFmt = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }), [locale])
  const swatch = <span aria-hidden className={cn("mr-1.5 inline-block size-3 align-[-2px]", UNKNOWN)} />

  return (
    <Card size="sm" className="min-w-0">
      <CardHeader>
        <CardTitle>{t("活动热力图")}</CardTitle>
        <CardDescription>{t("最近 7 天每小时事件数（本地时间）")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-1">
        <div className="grid grid-cols-[3.5rem_repeat(24,minmax(0,1fr))] gap-[3px]">
          {rows.map((r) => (
            <div key={r.label} className="contents">
              <div className="truncate pr-1 text-[10px] leading-5 text-muted-foreground">{r.label}</div>
              {r.cells.map((c, h) => {
                if (!c) return <div key={h} className="h-5" />
                const time = hourFmt.format(new Date(c.from))
                const loaded = loadedPart(c.from, c.to, dataFrom)
                if (loaded === "none") return <div key={h} data-slot="no-data" title={`${time}: ${noData}`} className={cn("h-5", UNKNOWN)} />
                const n = c.count.toLocaleString(locale)
                const count = loaded === "part" ? t("{n}（仅部分加载）", { n }) : n
                return (
                  <Link
                    key={h}
                    href={eventsHref({ from: c.from, to: c.to, range: "all" })}
                    title={`${time}: ${count}`}
                    className="h-5 rounded-[3px] ring-foreground/40 transition-shadow hover:ring-1"
                    // Square-root scale so one burst does not wash out the rest of the week.
                    style={{ background: `color-mix(in oklab, var(--chart-1) ${c.count ? Math.round(10 + Math.sqrt(c.count / max) * 90) : 0}%, var(--muted))` }}
                  />
                )
              })}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-[3.5rem_repeat(24,minmax(0,1fr))] gap-[3px] text-[9px] text-muted-foreground tabular-nums">
          <div />
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="text-center">{h % 6 === 0 ? String(h).padStart(2, "0") : ""}</div>
          ))}
        </div>
        {dataFrom === null ? (
          <p data-slot="nothing-loaded" className="text-xs text-muted-foreground">{swatch}{noData}</p>
        ) : (
          loadedPart(start, start + HOUR, dataFrom) === "none" && <LoadedFrom at={dataFrom}>{swatch}</LoadedFrom>
        )}
      </CardContent>
    </Card>
  )
}
