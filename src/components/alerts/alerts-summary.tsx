"use client"

import { useMemo } from "react"
import { AlertOctagonIcon, AlertTriangleIcon, BellRingIcon, InfoIcon, ListChecksIcon } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import type { AlertsConfig, HistoryEntry, Severity } from "@/lib/alerts/types"
import { cn } from "cn"

const DAY = 86400_000
const DAYS = 14
const SEV_ORDER: Severity[] = ["critical", "warning", "info"]
export const SEV_COLOR: Record<Severity, string> = {
  critical: "var(--sev-critical)",
  warning: "var(--sev-warning)",
  info: "var(--sev-info)",
}
const SEV_LABEL: Record<Severity, string> = { critical: "严重", warning: "警告", info: "提示" }

/** Alerts of the last 24 h by severity, and per local day for the last DAYS days. */
function summarize(history: HistoryEntry[], now = Date.now()) {
  const last24: Record<Severity, number> = { critical: 0, warning: 0, info: 0 }
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const start = today.getTime() - (DAYS - 1) * DAY
  const days = Array.from({ length: DAYS }, (_, i) => ({ t: start + i * DAY, critical: 0, warning: 0, info: 0 }))
  for (const h of history) {
    const at = Date.parse(h.at)
    if (now - at < DAY) last24[h.severity]++
    const i = Math.floor((at - start) / DAY)
    if (i >= 0 && i < DAYS) days[i][h.severity]++
  }
  const max = Math.max(1, ...days.map((d) => d.critical + d.warning + d.info))
  return { last24, days, max }
}

/** Tiles for the last 24 h plus a 14-day stacked bar chart of fired alerts by severity. */
export function AlertsSummary({
  history,
  config,
  firing,
  severity,
  onSeverity,
}: {
  history: HistoryEntry[]
  config: AlertsConfig
  firing: number
  severity: Severity | null
  onSeverity: (s: Severity | null) => void
}) {
  const t = useT()
  const locale = useLocale()
  // Recomputed whenever the history is refetched (every 30 s), which also moves "now".
  const { last24, days, max } = useMemo(() => summarize(history), [history])
  const dayFmt = useMemo(() => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }), [locale])
  const enabled = config.rules.filter((r) => r.enabled).length

  const tiles = [
    { sev: "critical" as const, icon: AlertOctagonIcon },
    { sev: "warning" as const, icon: AlertTriangleIcon },
    { sev: "info" as const, icon: InfoIcon },
  ]
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="grid grid-cols-2 gap-3">
        {tiles.map(({ sev, icon: Icon }) => (
          <button
            key={sev}
            type="button"
            onClick={() => onSeverity(severity === sev ? null : sev)}
            aria-pressed={severity === sev}
            className={cn(
              "flex flex-col gap-1 rounded-xl bg-card p-4 text-left ring-1 ring-foreground/10 transition-all hover:ring-foreground/25",
              severity === sev && "ring-2 ring-foreground/40",
            )}
          >
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Icon className="size-3.5" style={{ color: SEV_COLOR[sev] }} />
              {t(SEV_LABEL[sev])} · {t("24 小时")}
            </span>
            <span className="text-2xl font-semibold tabular-nums">{last24[sev].toLocaleString(locale)}</span>
          </button>
        ))}
        <div className="flex flex-col gap-1 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ListChecksIcon className="size-3.5" />
            {t("启用的规则")}
          </span>
          <span className="flex items-baseline gap-2 text-2xl font-semibold tabular-nums">
            {enabled}
            <span className="text-sm font-normal text-muted-foreground">/ {config.rules.length}</span>
            {firing > 0 && (
              <span className="inline-flex items-center gap-1 text-xs font-medium" style={{ color: SEV_COLOR.critical }}>
                <BellRingIcon className="size-3" />
                {t("触发中（{n}）", { n: firing })}
              </span>
            )}
          </span>
        </div>
      </div>
      <Card size="sm" className="min-w-0">
        <CardHeader>
          <CardTitle>{t("告警趋势")}</CardTitle>
          <CardDescription>{t("最近 14 天每天触发的告警（按级别）")}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex h-28 items-end gap-1.5">
            {days.map((d) => {
              const total = d.critical + d.warning + d.info
              return (
                <div
                  key={d.t}
                  className="flex h-full flex-1 flex-col justify-end gap-[2px]"
                  title={`${dayFmt.format(new Date(d.t))}: ${SEV_ORDER.map((s) => `${t(SEV_LABEL[s])} ${d[s]}`).join(", ")}`}
                >
                  {SEV_ORDER.filter((s) => d[s] > 0 && (!severity || severity === s)).map((s) => (
                    <span
                      key={s}
                      className="w-full rounded-[3px]"
                      style={{ height: `${(d[s] / max) * 100}%`, minHeight: 3, background: SEV_COLOR[s] }}
                    />
                  ))}
                  {total === 0 && <span className="h-px w-full bg-border" />}
                </div>
              )
            })}
          </div>
          <div className="mt-1.5 flex justify-between text-[10px] text-muted-foreground tabular-nums">
            <span>{dayFmt.format(new Date(days[0].t))}</span>
            <span className="flex gap-3">
              {SEV_ORDER.map((s) => (
                <span key={s} className="flex items-center gap-1">
                  <span className="size-2 rounded-[2px]" style={{ background: SEV_COLOR[s] }} />
                  {t(SEV_LABEL[s])}
                </span>
              ))}
            </span>
            <span>{dayFmt.format(new Date(days[DAYS - 1].t))}</span>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
