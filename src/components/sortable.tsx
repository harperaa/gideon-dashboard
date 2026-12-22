"use client"

import { useMemo, useState } from "react"
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from "lucide-react"
import { useLocale } from "@/components/i18n"
import { TableHead } from "@/components/ui/table"
import { nextSort, sortByColumn, type Sort, type SortColumns } from "@/lib/sort"
import { cn } from "cn"

/**
 * Client-side sorting for a fully loaded list. Until a header is clicked the rows keep
 * the order they came in; `defaultSort` only says which column that order already is,
 * so its header shows the arrow.
 */
export function useSort<T>(rows: readonly T[] | null | undefined, columns: SortColumns<T>, defaultSort: Sort | null = null) {
  const locale = useLocale()
  const [sort, setSort] = useState<Sort | null>(null)
  const active = sort ?? defaultSort
  const sorted = useMemo(() => (rows ? sortByColumn(rows, columns, sort, locale) : []), [rows, columns, sort, locale])
  const onSort = (key: string) => {
    if (Object.hasOwn(columns, key)) setSort(nextSort(active, key, columns[key].type))
  }
  return { rows: sorted, sort: active, onSort }
}

export interface SortHeaderProps {
  /** Column name passed to `onSort`. */
  column: string
  /** The active sort (or the default one), for the arrow and aria-sort. */
  sort: Sort | null | undefined
  onSort: (column: string) => void
  children: React.ReactNode
  /** "th" in a table; "div" (role=columnheader) in a list laid out with ARIA table roles. */
  as?: "th" | "div"
  align?: "left" | "right"
  className?: string
}

/**
 * A click-to-sort column header: the label is a button, the active column shows an
 * arrow and carries aria-sort.
 */
export function SortHeader({ column, sort, onSort, children, as = "th", align = "left", className }: SortHeaderProps) {
  const active = sort?.key === column ? sort.dir : null
  const Icon = active === "asc" ? ArrowUpIcon : active === "desc" ? ArrowDownIcon : ChevronsUpDownIcon
  const button = (
    <button
      type="button"
      onClick={() => onSort(column)}
      className={cn(
        "-mx-1 inline-flex items-center gap-1 rounded-sm px-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
        align === "right" && "flex-row-reverse",
        // A list's flexible column may shrink its label; a table header keeps it whole.
        as === "div" && "max-w-full",
        active && "text-foreground",
      )}
    >
      <span className={as === "div" ? "truncate" : undefined}>{children}</span>
      <Icon className={cn("size-3 shrink-0", !active && "opacity-40")} aria-hidden />
    </button>
  )
  const ariaSort = active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined
  const alignClass = align === "right" ? "text-right" : "text-left"
  if (as === "div")
    return (
      <div role="columnheader" aria-sort={ariaSort} className={cn(alignClass, className)}>
        {button}
      </div>
    )
  return (
    <TableHead aria-sort={ariaSort} className={cn(alignClass, className)}>
      {button}
    </TableHead>
  )
}
