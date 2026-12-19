"use client"

import { useT } from "@/components/i18n"
import { cn } from "cn"

/** Segmented time-range control. Labels are i18n keys. */
export function RangeTabs({
  value,
  onChange,
  options,
  className,
}: {
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
  className?: string
}) {
  const t = useT()
  return (
    <div role="radiogroup" className={cn("inline-flex h-8 items-center rounded-lg bg-muted p-[3px]", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "h-full rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-all hover:text-foreground",
            value === o.value && "bg-background text-foreground shadow-sm dark:bg-input/40",
          )}
        >
          {t(o.label)}
        </button>
      ))}
    </div>
  )
}
