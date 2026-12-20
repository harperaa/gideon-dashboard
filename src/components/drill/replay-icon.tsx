"use client"

import { PlayIcon } from "lucide-react"
import { useLocale, useT } from "@/components/i18n"
import { cn } from "cn"

/**
 * The session-replay play icon, with the session's conversation turns (inputs plus
 * responses, see lib/turns) as a small count beside it. No count when it is 0 or unknown.
 */
export function ReplayIcon({ turns, className }: { turns?: number; className?: string }) {
  const t = useT()
  const locale = useLocale()
  const n = typeof turns === "number" && Number.isFinite(turns) && turns > 0 ? Math.floor(turns) : 0
  const label = n === 1 ? t("1 轮对话") : t("{n} 轮对话", { n: n.toLocaleString(locale) })
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <PlayIcon className={cn("size-2.5", className)} />
      {n > 0 && (
        <span
          title={label}
          className="inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-chart-1/15 px-1 font-mono text-[9px] leading-none font-semibold tabular-nums text-chart-1"
        >
          <span aria-hidden>{n > 999 ? "999+" : n}</span>
          <span className="sr-only">{label}</span>
        </span>
      )}
    </span>
  )
}
