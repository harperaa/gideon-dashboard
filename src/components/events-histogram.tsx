"use client"

import { useMemo } from "react"
import { useLocale, useT } from "@/components/i18n"

export interface Histogram {
  start: number
  bucket: number
  counts: number[]
}

/** Matching events over time; clicking a bar narrows the filter to that slice. */
export function EventsHistogram({ hist, onPick }: { hist: Histogram; onPick: (from: number, to: number) => void }) {
  const t = useT()
  const locale = useLocale()
  const max = Math.max(1, ...hist.counts)
  const fmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, hist.bucket >= 86400_000 ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    [locale, hist.bucket],
  )
  const end = hist.start + hist.counts.length * hist.bucket
  return (
    <div className="rounded-xl border bg-card px-3 pt-3 pb-2">
      <div className="flex h-14 items-end gap-px" role="list" aria-label={t("事件分布")}>
        {hist.counts.map((c, i) => {
          const from = hist.start + i * hist.bucket
          return (
            <button
              key={from}
              type="button"
              role="listitem"
              onClick={() => onPick(from, from + hist.bucket)}
              title={`${fmt.format(new Date(from))}: ${c.toLocaleString(locale)}`}
              className="group flex h-full min-w-[2px] flex-1 items-end"
            >
              <span
                className="w-full rounded-t-[2px] bg-chart-1/70 transition-colors group-hover:bg-chart-1"
                style={{ height: c ? `${Math.max(6, (c / max) * 100)}%` : "1px", opacity: c ? 1 : 0.35 }}
              />
            </button>
          )
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular-nums">
        <span>{fmt.format(new Date(hist.start))}</span>
        <span>{t("点击柱形缩小时间范围")}</span>
        <span>{fmt.format(new Date(end))}</span>
      </div>
    </div>
  )
}
