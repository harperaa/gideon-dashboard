"use client"

import Link from "next/link"
import { AttackLabel, RevokedIds, useCatalogue } from "@/components/attack"
import { useLocale, useT } from "@/components/i18n"
import { frameworkOf, type Framework } from "@/lib/attack/ids"
import { threadParams, type FacetItem, type TechniqueFacets, type ThreadFilter } from "@/lib/threads/types"

/** One hue, further from the surface = more sessions. The count is always printed too. */
const SHADES = [8, 18, 30, 42, 55]
const shade = (level: number) => ({ backgroundColor: `color-mix(in oklab, var(--chart-1) ${SHADES[level]}%, var(--card))` })
/** 0 to 4, on a log scale: a few techniques are in most sessions, and the rest should still differ. */
export const levelOf = (count: number, max: number) => (max <= 1 ? 0 : Math.min(SHADES.length - 1, Math.floor((Math.log(count) / Math.log(max)) * (SHADES.length - 1) + 1e-9)))

/**
 * The techniques the analyses name, by tactic, coloured by the number of sessions. Every
 * tactic has a column, also an empty one; a technique is in the column of each of its
 * tactics. Cells and column heads link to those sessions.
 */
export function AttackMatrix({ framework, data, filter }: { framework: Framework; data: TechniqueFacets; filter: ThreadFilter }) {
  const t = useT()
  const locale = useLocale()
  const catalogue = useCatalogue()
  if (!catalogue) return <div className="h-64 animate-pulse rounded-xl border bg-card" />

  const { name, version, notice, tactics } = catalogue.FRAMEWORKS[framework]
  const mine = data.techniques.filter((x) => frameworkOf(x.id) === framework)
  const known = mine.filter((x) => catalogue.findTechnique(x.id))
  const unknown = mine.filter((x) => !catalogue.findTechnique(x.id))
  const columns = tactics.map((tactic) => ({
    ...tactic,
    count: data.tactics.find((x) => x.id === tactic.id)?.count ?? 0,
    cells: known.filter((x) => catalogue.findTechnique(x.id)!.tactics.some((y) => y.id === tactic.id)),
  }))
  const max = Math.max(0, ...known.map((x) => x.count))
  const n = (count: number) => count.toLocaleString(locale)
  const href = (choice: Pick<ThreadFilter, "tactics" | "techniques">) => `/sessions?view=sessions&${threadParams({ ...filter, ...choice })}`
  const cell = (x: FacetItem, tactic?: string) => (
    <li key={x.id} style={shade(levelOf(x.count, max))} className="rounded p-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span><AttackLabel id={x.id} /></span>
        <Link href={href({ techniques: [x.id], tactics: tactic ? [tactic] : undefined })} aria-label={t("{name}：{n} 个会话", { name: x.id, n: n(x.count) })} className="rounded font-mono text-xs font-medium tabular-nums underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          {n(x.count)}
        </Link>
      </div>
      {x.name && (
        <Link href={href({ techniques: [x.id], tactics: tactic ? [tactic] : undefined })} tabIndex={-1} lang="en" className="mt-0.5 block text-xs leading-snug break-words hover:underline">
          {x.name}
        </Link>
      )}
      <RevokedIds ids={x.revoked} />
    </li>
  )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <span>{t("{total} 个会话中有 {n} 个经过分析，此处只计入这些会话。", { total: n(data.sessions), n: n(data.analysed) })}</span>
        {max > 1 && (
          <span className="flex items-center gap-1.5">
            {t("会话数")}: 1
            <span aria-hidden className="flex gap-0.5">{SHADES.map((_, i) => <span key={i} style={shade(i)} className="size-3.5 rounded-sm border" />)}</span>
            {n(max)}
          </span>
        )}
      </div>
      {known.length === 0 && <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{t("所选时间内的分析没有提到此框架的技术")}</p>}
      {known.length > 0 && (
        <div role="region" aria-label={name} tabIndex={0} className="overflow-x-auto rounded-xl border bg-card p-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <div className="flex w-max gap-0.5">
            {columns.map((c) => (
              <section key={c.id} aria-label={c.name} className={c.count ? "w-44 shrink-0" : "w-28 shrink-0"}>
                <h2 className="min-h-14 border-b px-1.5 py-1 text-xs font-medium" title={c.id}>
                  {c.count ? <Link lang="en" href={href({ tactics: [c.id] })} className="hover:underline">{c.name}</Link> : <span lang="en" className="text-muted-foreground">{c.name}</span>}
                  <span className="block font-mono font-normal tabular-nums text-muted-foreground">{c.count ? n(c.count) : "–"}</span>
                </h2>
                <ul className="mt-0.5 space-y-0.5">{c.cells.map((x) => cell(x, c.id))}</ul>
              </section>
            ))}
          </div>
        </div>
      )}
      {unknown.length > 0 && (
        <section className="space-y-2 rounded-xl border bg-card p-3">
          <h2 className="text-xs font-medium">{t("不在内置版本中的编号")}</h2>
          <p className="text-xs text-muted-foreground">{t("模型给出的编号有误，或 MITRE 已停用该技术。")}</p>
          <ul className="flex flex-wrap gap-1.5">{unknown.map((x) => cell(x))}</ul>
        </section>
      )}
      <p lang="en" className="text-[11px] text-muted-foreground">{name} v{version}. {notice}</p>
    </div>
  )
}
