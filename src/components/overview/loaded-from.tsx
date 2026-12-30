"use client"

import type { ReactNode } from "react"
import { useLocale, useT } from "@/components/i18n"

/** Says since when events are loaded. Not why: it can be a limit, a rotation, a purge or a new log. */
export function LoadedFrom({ at, children }: { at: number; children?: ReactNode }) {
  const t = useT()
  const locale = useLocale()
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at)
  return (
    <p data-slot="loaded-from" className="text-xs text-muted-foreground">
      {children}
      {t("已加载 {time} 起的事件。更早的事件不会在此显示。", { time })}
    </p>
  )
}
