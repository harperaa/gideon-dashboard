"use client"

import Link from "next/link"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { Printable } from "@/components/printable"
import { SortHeader, useSort } from "@/components/sortable"
import type { ItemInput } from "@/lib/notebook/types"
import { printable } from "@/lib/printable"
import type { Sort, SortColumns } from "@/lib/sort"
import type { Counted } from "@/lib/types"
import { cn } from "cn"

export interface RankListProps {
  items: Counted[]
  /** Header of the key column (e.g. "IP", "Command"). */
  keyLabel?: string
  /** How keys sort: "ip" for addresses, text otherwise. */
  keyType?: "text" | "ip"
  color?: string
  colorFor?: (key: string) => string
  /** Link target for an item (always an /events URL with encoded params). */
  hrefFor?: (key: string) => string
  /** Click handler (e.g. open a drill-down) used instead of a link. */
  onSelect?: (key: string) => void
  /** Extra content shown before the label (e.g. a country code). */
  prefixFor?: (key: string) => React.ReactNode
  /** What a key is in an investigation: adds a "+" to each row. */
  itemFor?: (key: string) => ItemInput
  /** Called when a link is followed (e.g. to close a drawer). */
  onNavigate?: () => void
  empty?: string
  mono?: boolean
  showShare?: boolean
  className?: string
}

const COUNT_COLUMN = { type: "number", value: (i: Counted) => i.count } as const
const RANK_COLUMNS: Record<"text" | "ip", SortColumns<Counted>> = {
  text: { key: { type: "text", value: (i) => i.key }, count: COUNT_COLUMN },
  ip: { key: { type: "ip", value: (i) => i.key }, count: COUNT_COLUMN },
}
/** Ranked lists come most frequent first. */
const RANK_DEFAULT: Sort = { key: "count", dir: "desc" }

/**
 * Ranked horizontal bars: label + proportional bar + value. Values are always
 * printed as text, so identity/magnitude never depend on colour alone. The column
 * headers sort the list (ARIA table roles: rows of cells, like a small table).
 */
export function RankList({
  items,
  keyLabel,
  keyType = "text",
  color = "var(--chart-1)",
  colorFor,
  hrefFor,
  onSelect,
  prefixFor,
  itemFor,
  onNavigate,
  empty,
  mono = true,
  showShare = false,
  className,
}: RankListProps) {
  const t = useT()
  const locale = useLocale()
  const { rows, sort, onSort } = useSort(items, RANK_COLUMNS[keyType], RANK_DEFAULT)
  const max = Math.max(1, ...items.map((i) => i.count))
  const sum = items.reduce((s, i) => s + i.count, 0) || 1
  if (items.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{empty ?? t("暂无数据")}</p>
  return (
    <div role="table" aria-label={keyLabel}>
      <div role="row" className="mb-0.5 flex h-6 items-center gap-3 px-2 text-[11px] text-muted-foreground">
        <SortHeader as="div" column="key" sort={sort} onSort={onSort} className="min-w-0 flex-1">
          {keyLabel ?? t("名称")}
        </SortHeader>
        {showShare && (
          <div role="columnheader" className="hidden shrink-0 sm:block">
            {t("占比")}
          </div>
        )}
        <SortHeader as="div" column="count" sort={sort} onSort={onSort} align="right" className="shrink-0">
          {t("次数")}
        </SortHeader>
      </div>
      <div role="rowgroup" className={cn("space-y-0.5", className)}>
        {rows.map((item) => {
          const text = printable(item.label ? `${item.key} · ${item.label}` : item.key)
          const label = (
            <span className={cn("relative z-10 flex min-w-0 items-center gap-1.5 text-xs", mono && "font-mono")} title={text}>
              {prefixFor?.(item.key)}
              <span className="truncate">
                <Printable text={item.key} />
              </span>
              {item.label && <span className="truncate font-sans text-muted-foreground">{item.label}</span>}
            </span>
          )
          const interactive = !!(hrefFor || onSelect)
          return (
            <div
              role="row"
              key={item.key}
              className={cn(
                "group relative flex h-7 items-center gap-3 rounded-md px-2 transition-colors",
                interactive && "hover:bg-muted/70",
              )}
            >
              <span
                className="absolute inset-y-1 left-0 rounded-r-[4px] opacity-20 transition-opacity group-hover:opacity-35"
                style={{ width: `${(item.count / max) * 100}%`, background: colorFor?.(item.key) ?? color }}
                aria-hidden
              />
              <span role="cell" className="min-w-0 flex-1 truncate">
                {hrefFor ? (
                  <Link href={hrefFor(item.key)} onClick={onNavigate} className="block truncate after:absolute after:inset-0 hover:underline">
                    {label}
                  </Link>
                ) : onSelect ? (
                  <button type="button" onClick={() => onSelect(item.key)} className="block w-full truncate text-left after:absolute after:inset-0 hover:underline">
                    {label}
                  </button>
                ) : (
                  label
                )}
              </span>
              {showShare && (
                <span role="cell" className="relative z-10 hidden text-[11px] tabular-nums text-muted-foreground/70 sm:inline">
                  {Math.round((item.count / sum) * 100)}%
                </span>
              )}
              <span role="cell" className="relative z-10 flex items-center gap-1.5 text-xs font-medium tabular-nums">
                {itemFor && <AddToInvestigation item={itemFor(item.key)} />}
                {item.count.toLocaleString(locale)}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function BarList({
  title,
  description,
  action,
  className,
  ...rest
}: RankListProps & { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <Card size="sm" className={cn("min-w-0", className)}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent>
        <RankList {...rest} />
      </CardContent>
    </Card>
  )
}
