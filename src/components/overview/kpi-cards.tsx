"use client"

import Link from "next/link"
import { ActivityIcon, ArrowDownRightIcon, ArrowUpRightIcon, GlobeIcon, KeyRoundIcon, TerminalIcon, UsersIcon } from "lucide-react"
import { useLocale, useT } from "@/components/i18n"
import { LlmTag } from "@/components/protocol-badge"
import { useSearchQuery } from "@/components/search"
import { compact, delta } from "@/lib/format"
import { loadedPart } from "@/lib/loaded"
import type { Stats, TotalsKey } from "@/lib/types"
import { cn } from "cn"

/**
 * Tiny area sparkline (one series, no axes); purely decorative next to the number. `unknown`: so
 * many values at the start are left out, and their place stays empty.
 */
export function Sparkline({ values, unknown = 0, color = "var(--chart-1)", className }: { values: number[]; unknown?: number; color?: string; className?: string }) {
  if (values.length < 2) return null
  const w = 120
  const h = 32
  const max = Math.max(1, ...values)
  const x = (i: number) => ((i / (values.length - 1)) * w).toFixed(1)
  const y = (v: number) => (h - 2 - (v / max) * (h - 4)).toFixed(1)
  const points = values.map((v, i) => `${x(i)},${y(v)}`).slice(unknown)
  const line = `M${points.join("L")}`
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={cn("h-8 w-full overflow-visible", className)} aria-hidden>
      {points.length > 1 && (
        <>
          <path d={`${line}L${w},${h}L${x(unknown)},${h}Z`} fill={color} opacity={0.12} />
          <path d={line} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </>
      )}
    </svg>
  )
}

const ITEMS: { key: TotalsKey; label: string; icon: typeof ActivityIcon; params?: Record<string, string> }[] = [
  { key: "events", label: "事件总数", icon: ActivityIcon },
  { key: "uniqueIps", label: "攻击来源 IP", icon: GlobeIcon },
  { key: "credentials", label: "登录尝试", icon: KeyRoundIcon, params: { q: "Login Attempt" } },
  { key: "commands", label: "执行命令", icon: TerminalIcon, params: { status: "Interaction" } },
  { key: "sessions", label: "交互会话", icon: UsersIcon, params: { status: "Start" } },
]

export function KpiCards({ stats }: { stats: Stats }) {
  const t = useT()
  const locale = useLocale()
  const q = useSearchQuery()
  const extra = stats.extra
  const noChange = t("上一周期的数据未全部加载，因此无法比较")
  /** Points of the timeline, and so of the sparklines, that nothing is known about. */
  const unknown = stats.timeline.filter((r, i, all) => loadedPart(Number(r.t), Number(all[i + 1]?.t ?? Infinity), extra?.dataFrom) === "none").length
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      {ITEMS.map((i) => {
        const value = stats.totals[i.key]
        const d = delta(value, extra?.prevTotals?.[i.key])
        const up = d !== null && d > 0
        // A tile's own `q` would replace the global search, so it is dropped while one is active.
        const { q: tileQ, ...params } = i.params ?? {}
        const href = `/events?${new URLSearchParams({ ...params, ...(tileQ && !q ? { q: tileQ } : {}), range: stats.range })}`
        return (
          <Link
            key={i.key}
            href={href}
            className="group relative flex flex-col gap-2 overflow-hidden rounded-xl bg-card p-4 ring-1 ring-foreground/10 transition-all hover:-translate-y-px hover:ring-foreground/25 hover:shadow-sm"
          >
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="flex size-6 items-center justify-center rounded-md bg-muted text-foreground/70">
                <i.icon className="size-3.5" />
              </span>
              {t(i.label)}
            </div>
            <div className="flex items-end justify-between gap-2">
              <div className="text-2xl font-semibold tracking-tight tabular-nums" title={value.toLocaleString(locale)}>
                {value >= 100_000 ? compact(value, locale) : value.toLocaleString(locale)}
              </div>
              {d !== null && (
                <span
                  className={cn(
                    "mb-1 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums",
                    up ? "bg-chart-2/12 text-chart-2" : "bg-chart-1/12 text-chart-1",
                  )}
                  title={t("对比上一周期：{n}", { n: (extra?.prevTotals?.[i.key] ?? 0).toLocaleString(locale) })}
                >
                  {up ? <ArrowUpRightIcon className="size-3" /> : <ArrowDownRightIcon className="size-3" />}
                  {Math.abs(d * 100) >= 1000 ? ">999" : Math.abs(d * 100).toFixed(0)}%
                </span>
              )}
              {extra?.prevTotals === null && (
                <span data-slot="no-change" className="mb-1 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  <span aria-hidden>–</span>
                  <span className="sr-only">{noChange}</span>
                </span>
              )}
            </div>
            {!!extra?.llmTotals?.[i.key] && (
              <div className="-mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground" title={t("LLM 驱动的服务")}>
                <LlmTag />
                <span className="tabular-nums">
                  {extra.llmTotals[i.key].toLocaleString(locale)} · {Math.round((extra.llmTotals[i.key] / (value || 1)) * 100)}%
                </span>
              </div>
            )}
            {extra && <Sparkline values={extra.spark[i.key]} unknown={unknown} className="-mx-1 -mb-1" />}
          </Link>
        )
      })}
      {extra?.prevTotals === null && (
        // Each tile says it to screen readers already.
        <p data-slot="no-change-note" aria-hidden className="col-span-full text-xs text-muted-foreground">– {noChange}</p>
      )}
    </div>
  )
}
