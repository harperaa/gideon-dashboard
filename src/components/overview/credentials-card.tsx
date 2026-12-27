"use client"

import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { SortHeader, useSort } from "@/components/sortable"
import { eventsHref } from "@/lib/filters"
import { credentialItem } from "@/lib/notebook/items"
import type { Sort, SortColumns } from "@/lib/sort"
import type { CredentialCount } from "@/lib/types"

const COLUMNS: SortColumns<CredentialCount> = {
  user: { type: "text", value: (c) => c.user },
  password: { type: "text", value: (c) => c.password },
  count: { type: "number", value: (c) => c.count },
}
/** The pairs come most tried first. */
const DEFAULT_SORT: Sort = { key: "count", dir: "desc" }

/** Most tried username / password pairs; each row opens the matching events. */
export function CredentialsCard({ items, range }: { items: CredentialCount[]; range: string }) {
  const t = useT()
  const locale = useLocale()
  const { rows, sort, onSort } = useSort(items, COLUMNS, DEFAULT_SORT)
  const max = Math.max(1, ...items.map((i) => i.count))
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader>
        <CardTitle>{t("Top 凭据组合")}</CardTitle>
        <CardDescription>{t("用户名 / 密码")}</CardDescription>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("暂无数据")}</p>
        ) : (
          <div role="table" aria-label={t("用户名 / 密码")}>
            <div role="row" className="mb-0.5 flex h-6 items-center gap-2 px-2 text-[11px] text-muted-foreground">
              <SortHeader as="div" column="user" sort={sort} onSort={onSort} className="min-w-0 flex-1">
                {t("用户名")}
              </SortHeader>
              <SortHeader as="div" column="password" sort={sort} onSort={onSort} className="min-w-0 flex-1">
                {t("密码")}
              </SortHeader>
              <SortHeader as="div" column="count" sort={sort} onSort={onSort} align="right" className="shrink-0">
                {t("次数")}
              </SortHeader>
            </div>
            <div role="rowgroup" className="space-y-0.5">
              {rows.map((c) => (
                <div role="row" key={`${c.user}\0${c.password}`} className="group relative flex h-7 items-center gap-2 rounded-md px-2 hover:bg-muted/70">
                  <span
                    className="absolute inset-y-1 left-0 rounded-r-[4px] bg-chart-4 opacity-20 group-hover:opacity-35"
                    style={{ width: `${(c.count / max) * 100}%` }}
                    aria-hidden
                  />
                  {/* The link covers the whole row; the password cell lets clicks through to it. */}
                  <span role="cell" className="min-w-0 flex-1 truncate font-mono text-xs">
                    <Link
                      href={eventsHref({ user: c.user, password: c.password, range })}
                      className="block truncate after:absolute after:inset-0 hover:underline"
                      title={`${c.user} / ${c.password}`}
                    >
                      <span className="relative z-10">{c.user || "—"}</span>
                    </Link>
                  </span>
                  <span role="cell" className="pointer-events-none relative z-10 min-w-0 flex-1 truncate font-mono text-xs">
                    {c.password}
                  </span>
                  <span role="cell" className="relative z-10 flex items-center gap-1.5 text-xs font-medium tabular-nums">
                    <AddToInvestigation item={credentialItem(c.user, c.password)} />
                    {c.count.toLocaleString(locale)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
