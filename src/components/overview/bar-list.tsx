"use client"

import Link from "next/link"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { printable } from "@/lib/printable"
import type { Counted } from "@/lib/types"
import { cn } from "cn"

export interface RankListProps {
  items: Counted[]
  color?: string
  colorFor?: (key: string) => string
  /** Link target for an item (always an /events URL with encoded params). */
  hrefFor?: (key: string) => string
  /** Click handler (e.g. open a drill-down) used instead of a link. */
  onSelect?: (key: string) => void
  /** Extra content shown before the label (e.g. a country code). */
  prefixFor?: (key: string) => React.ReactNode
  /** Called when a link is followed (e.g. to close a drawer). */
  onNavigate?: () => void
  empty?: string
  mono?: boolean
  showShare?: boolean
  className?: string
}

/**
 * Ranked horizontal bars: label + proportional bar + value. Values are always
 * printed as text, so identity/magnitude never depend on colour alone.
 */
export function RankList({
  items,
  color = "var(--chart-1)",
  colorFor,
  hrefFor,
  onSelect,
  prefixFor,
  onNavigate,
  empty,
  mono = true,
  showShare = false,
  className,
}: RankListProps) {
  const t = useT()
  const locale = useLocale()
  const max = Math.max(1, ...items.map((i) => i.count))
  const sum = items.reduce((s, i) => s + i.count, 0) || 1
  if (items.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{empty ?? t("暂无数据")}</p>
  return (
    <ol className={cn("space-y-0.5", className)}>
      {items.map((item) => {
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
          <li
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
            <span className="min-w-0 flex-1 truncate">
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
              <span className="relative z-10 hidden text-[11px] tabular-nums text-muted-foreground/70 sm:inline">
                {Math.round((item.count / sum) * 100)}%
              </span>
            )}
            <span className="relative z-10 text-xs font-medium tabular-nums">{item.count.toLocaleString(locale)}</span>
          </li>
        )
      })}
    </ol>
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
