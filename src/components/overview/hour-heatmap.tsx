"use client"

import { useMemo } from "react"
import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import { eventsHref } from "@/lib/filters"

const HOUR = 3600_000

/** Hour-by-day activity of the last 7 days (local time); each cell links to that hour's events. */
export function HourHeatmap({ hourly, start }: { hourly: number[]; start: number }) {
  const t = useT()
  const locale = useLocale()
  const { rows, max } = useMemo(() => {
    const byDay = new Map<string, { label: string; cells: ({ t: number; count: number } | null)[] }>()
    const dayFmt = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric" })
    let max = 1
    hourly.forEach((count, i) => {
      const at = start + i * HOUR
      const d = new Date(at)
      const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
      let row = byDay.get(k)
      if (!row) byDay.set(k, (row = { label: dayFmt.format(d), cells: Array(24).fill(null) }))
      row.cells[d.getHours()] = { t: at, count }
      max = Math.max(max, count)
    })
    return { rows: [...byDay.values()], max }
  }, [hourly, start, locale])
  const hourFmt = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }), [locale])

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
              {r.cells.map((c, h) =>
                c ? (
                  <Link
                    key={h}
                    href={eventsHref({ from: c.t, to: c.t + HOUR, range: "all" })}
                    title={`${hourFmt.format(new Date(c.t))}: ${c.count.toLocaleString(locale)}`}
                    className="h-5 rounded-[3px] ring-foreground/40 transition-shadow hover:ring-1"
                    // Square-root scale so one burst does not wash out the rest of the week.
                    style={{ background: `color-mix(in oklab, var(--chart-1) ${c.count ? Math.round(10 + Math.sqrt(c.count / max) * 90) : 0}%, var(--muted))` }}
                  />
                ) : (
                  <div key={h} className="h-5" />
                ),
              )}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-[3.5rem_repeat(24,minmax(0,1fr))] gap-[3px] text-[9px] text-muted-foreground tabular-nums">
          <div />
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="text-center">{h % 6 === 0 ? String(h).padStart(2, "0") : ""}</div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
