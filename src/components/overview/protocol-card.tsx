"use client"

import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import { KindLabel } from "@/components/protocol-badge"
import { SortHeader, useSort } from "@/components/sortable"
import type { Sort, SortColumns } from "@/lib/sort"
import { eventsHref } from "@/lib/filters"
import { protocolColor } from "@/lib/protocols"
import type { Counted } from "@/lib/types"

const COLUMNS: SortColumns<Counted> = {
  protocol: { type: "text", value: (p) => p.key },
  count: { type: "number", value: (p) => p.count },
}
/** Protocols come with the most events first. */
const DEFAULT_SORT: Sort = { key: "count", dir: "desc" }

/** Share of events per protocol: one segmented bar plus a labelled, clickable list (sortable). */
export function ProtocolCard({ protocols, statuses, range }: { protocols: Counted[]; statuses?: Counted[]; range: string }) {
  const t = useT()
  const locale = useLocale()
  const { rows, sort, onSort } = useSort(protocols, COLUMNS, DEFAULT_SORT)
  const total = protocols.reduce((s, p) => s + p.count, 0) || 1
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader>
        <CardTitle>{t("协议分布")}</CardTitle>
        <CardDescription>{t("各协议事件数")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex h-3 gap-[2px] overflow-hidden rounded-full">
          {protocols.map((p) => (
            <Link
              key={p.key}
              href={eventsHref({ protocol: p.key, range })}
              className="h-full transition-opacity first:rounded-l-full last:rounded-r-full hover:opacity-80"
              style={{ width: `${(p.count / total) * 100}%`, background: protocolColor(p.key) }}
              title={`${p.key}: ${p.count.toLocaleString(locale)}`}
            />
          ))}
        </div>
        <div role="table" aria-label={t("协议分布")}>
          <div role="row" className="mb-0.5 flex h-6 items-center gap-2.5 px-2 text-[11px] text-muted-foreground">
            <SortHeader as="div" column="protocol" sort={sort} onSort={onSort} className="min-w-0 flex-1">
              {t("协议")}
            </SortHeader>
            <div role="columnheader">{t("占比")}</div>
            <SortHeader as="div" column="count" sort={sort} onSort={onSort} align="right" className="w-14 shrink-0">
              {t("次数")}
            </SortHeader>
          </div>
          <div role="rowgroup" className="space-y-0.5">
            {rows.map((p) => (
              <div role="row" key={p.key} className="relative flex h-8 items-center gap-2.5 rounded-md px-2 text-sm hover:bg-muted/70">
                <span role="cell" className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: protocolColor(p.key) }} aria-hidden />
                  <Link href={eventsHref({ protocol: p.key, range })} className="min-w-0 flex-1 after:absolute after:inset-0">
                    <KindLabel kind={p.key} className="font-mono text-xs" />
                  </Link>
                </span>
                <span role="cell" className="text-xs text-muted-foreground tabular-nums">{Math.round((p.count / total) * 100)}%</span>
                <span role="cell" className="w-14 text-right text-xs font-medium tabular-nums">{p.count.toLocaleString(locale)}</span>
              </div>
            ))}
          </div>
        </div>
        {statuses && statuses.length > 0 && (
          <div className="flex flex-wrap gap-1.5 border-t pt-3">
            {statuses.map((s) => (
              <Link
                key={s.key}
                href={eventsHref({ status: s.key, range })}
                className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] hover:bg-muted"
              >
                {s.key}
                <span className="text-muted-foreground tabular-nums">{s.count.toLocaleString(locale)}</span>
              </Link>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
