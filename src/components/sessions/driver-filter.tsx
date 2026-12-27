"use client"

import { useState } from "react"
import { DriverIcon } from "@/components/driver-icon"
import { useLocale, useT } from "@/components/i18n"
import { useApi } from "@/lib/fetcher"
import { DRIVERS, type DriverId } from "@/lib/threads/automation-report"
import { isOff, threadParams, type DriverCounts, type ThreadFilter, type ThreadsOff, type ThreadView } from "@/lib/threads/types"
import { FilterChip, toggled } from "./filter-chip"

const CHIPS: DriverId[] = ["human", "script", "llm_agent", "unknown"]

/**
 * Filters the list by who drove the sessions, each driver with the number of sessions it
 * would leave, and by how sure that is. Several drivers mean any of them.
 */
export function DriverFilter({ filter, view, onChange }: { filter: ThreadFilter; view: ThreadView; onChange: (patch: { driver?: string | null; confidence?: string | null }) => void }) {
  const t = useT()
  const locale = useLocale()
  const query = threadParams({ ...filter, drivers: undefined })
  query.set("view", view)
  const { data } = useApi<DriverCounts | ThreadsOff>(`/api/threads/drivers?${query}`, 15_000)
  if (data && isOff(data)) return null
  const chosen = filter.drivers ?? []
  return (
    <section aria-label={t("操作者筛选")} data-slot="driver-filter" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-card px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-medium text-muted-foreground">{t("操作者")}</span>
        {CHIPS.map((id) => (
          <FilterChip key={id} on={chosen.includes(id)} onToggle={() => onChange({ driver: toggled(chosen, id).join(",") || null })}>
            <DriverIcon id={id} className={chosen.includes(id) ? "text-current" : undefined} /> <span>{t(DRIVERS[id])}</span>{" "}
            {data && <span className="tabular-nums opacity-70">{data.counts[id].toLocaleString(locale)}</span>}
          </FilterChip>
        ))}
      </div>
      <ConfidenceSlider value={filter.confidence ?? 0} onChange={(v) => onChange({ confidence: v ? String(v) : null })} />
    </section>
  )
}

/** Moves freely, and filters when it is let go. */
function ConfidenceSlider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const t = useT()
  const [draft, setDraft] = useState(value)
  const [from, setFrom] = useState(value)
  if (from !== value) {
    // The URL changed.
    setFrom(value)
    setDraft(value)
  }
  const commit = () => draft !== value && onChange(draft)
  const text = draft ? t("至少 {n}%", { n: draft }) : t("任意置信度")
  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="font-medium text-muted-foreground">{t("最低置信度")}</span>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={draft}
        aria-valuetext={text}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="h-7 w-36 cursor-pointer accent-primary"
      />
      <span className="min-w-24 tabular-nums">{text}</span>
    </label>
  )
}
