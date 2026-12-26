"use client"

import { useState } from "react"
import { ChevronDownIcon, XIcon } from "lucide-react"
import { AttackLabel } from "@/components/attack"
import { useLocale, useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { frameworkOf } from "@/lib/attack/ids"
import { useApi } from "@/lib/fetcher"
import { isOff, threadParams, type FacetItem, type TechniqueFacets, type ThreadFilter, type ThreadsOff, type ThreadView } from "@/lib/threads/types"
import { cn } from "cn"

const toggled = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])

/**
 * Filters the list by ATT&CK and ATLAS tactic and technique, as the analyses of the sessions
 * name them. Only what occurs is offered, each with the number of sessions it would leave.
 * Several tactics (or techniques) mean any of them; a tactic and a technique mean both.
 */
export function AttackFilter({ filter, view, onChange }: { filter: ThreadFilter; view: ThreadView; onChange: (patch: { tactic?: string | null; technique?: string | null }) => void }) {
  const t = useT()
  const locale = useLocale()
  const query = threadParams(filter)
  query.set("view", view)
  const { data } = useApi<TechniqueFacets | ThreadsOff>(`/api/threads/techniques?${query}`, 15_000)
  if (!data || isOff(data)) return null

  const tactics = filter.tactics ?? []
  const techniques = filter.techniques ?? []
  const n = (count: number) => count.toLocaleString(locale)
  const setTechniques = (ids: string[]) => onChange({ technique: ids.join(",") || null })
  return (
    <section aria-label={t("ATT&CK 筛选")} data-slot="attack-filter" className="space-y-2 rounded-xl border bg-card px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-medium text-muted-foreground">{t("战术")}</span>
        {data.tactics.map((x) => {
          const on = tactics.includes(x.id)
          return (
            <button
              key={x.id}
              type="button"
              aria-pressed={on}
              title={x.id}
              onClick={() => onChange({ tactic: toggled(tactics, x.id).join(",") || null })}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                on && "border-primary bg-primary text-primary-foreground hover:bg-primary/85",
              )}
            >
              {/* The spaces are for screen readers. */}
              {frameworkOf(x.id) === "atlas" && <span className="text-[10px] opacity-70">ATLAS</span>}{" "}
              <span lang="en">{x.name || x.id}</span>{" "}
              <span className="tabular-nums opacity-70">{n(x.count)}</span>
            </button>
          )
        })}
        {data.techniques.length > 0 && <TechniqueMenu items={data.techniques} chosen={techniques} onChange={setTechniques} />}
        {data.techniques.length === 0 && <span className="text-xs text-muted-foreground">{t("所选会话的分析中没有 ATT&CK 技术")}</span>}
      </div>
      {techniques.length > 0 && (
        <ul className="flex flex-wrap items-center gap-1.5">
          {techniques.map((id) => (
            <li key={id} className="inline-flex h-7 items-center gap-1 rounded-full border border-primary/40 bg-primary/5 pr-1 pl-2.5">
              <AttackLabel id={id} />
              <button
                type="button"
                aria-label={t("移除 {name}", { name: id })}
                onClick={() => setTechniques(toggled(techniques, id))}
                className="rounded-full p-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <XIcon className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-muted-foreground">
        {t("{total} 个会话中有 {n} 个经过分析。没有分析的会话不计入以上数量，选择战术或技术后也不会列出。", { total: n(data.sessions), n: n(data.analysed) })}
      </p>
    </section>
  )
}

function TechniqueMenu({ items, chosen, onChange }: { items: FacetItem[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const t = useT()
  const locale = useLocale()
  const [search, setSearch] = useState("")
  const q = search.trim().toLowerCase()
  const found = q ? items.filter((x) => `${x.id} ${x.name}`.toLowerCase().includes(q)) : items
  return (
    <Popover onOpenChange={(open) => open && setSearch("")}>
      <PopoverTrigger render={<Button variant="outline" size="sm" className="h-7 rounded-full" />}>
        {t("技术")} <span className="text-muted-foreground tabular-nums">{chosen.length > 0 ? `${chosen.length} / ${items.length}` : items.length}</span>
        <ChevronDownIcon />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 space-y-2">
        <PopoverTitle className="sr-only">{t("ATT&CK 技术")}</PopoverTitle>
        <Input type="search" value={search} maxLength={100} onChange={(e) => setSearch(e.target.value)} aria-label={t("搜索技术编号或名称")} placeholder={t("搜索技术编号或名称")} />
        {found.length === 0 && <p className="px-1 text-xs text-muted-foreground">{t("没有匹配的技术")}</p>}
        <ul className="max-h-72 overflow-y-auto">
          {found.map((x) => (
            // The ID is a label of its own, next to the checkbox and not in it.
            <li key={x.id} className="flex items-start gap-2 rounded-md px-1 py-1 text-xs hover:bg-muted">
              <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                <input type="checkbox" checked={chosen.includes(x.id)} onChange={() => onChange(toggled(chosen, x.id))} aria-label={`${x.id} ${x.name}`.trim()} className="mt-0.5 size-3.5 shrink-0 accent-primary" />
                <span lang="en" className="min-w-0 flex-1 break-words">{x.name || "–"}</span>
              </label>
              <AttackLabel id={x.id} />
              <span className="w-8 shrink-0 text-right text-muted-foreground tabular-nums">{x.count.toLocaleString(locale)}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
