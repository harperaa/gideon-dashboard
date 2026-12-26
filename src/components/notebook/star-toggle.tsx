"use client"

import { useState } from "react"
import { StarIcon } from "lucide-react"
import { useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { canBookmark, keyOf, type ItemInput } from "@/lib/notebook/types"
import { cn } from "cn"
import { AddToInvestigation } from "./add-to-investigation"
import { useNotebook } from "./provider"

/** The operator's quick flag on a session or event, listed on the notebook page. */
export function StarToggle({ item, className }: { item: ItemInput; className?: string }) {
  const t = useT()
  const notebook = useNotebook()
  const [busy, setBusy] = useState(false)
  const key = keyOf(item.type, item.value)
  if (!notebook || !key || !canBookmark(item.type)) return null

  const on = !!notebook.index?.bookmarks.some((b) => b.key === key)
  const label = t(on ? "移除书签" : "添加书签")
  async function toggle() {
    setBusy(true)
    await notebook!.change(on ? { op: "unbookmark", key: key! } : { op: "bookmark", item })
    setBusy(false)
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className={cn("size-5 shrink-0 text-muted-foreground", className)}
      aria-pressed={on}
      aria-label={label}
      title={label}
      // Not `disabled`, which would drop the keyboard focus.
      onClick={(e) => {
        e.stopPropagation()
        if (!busy && notebook.index) void toggle()
      }}
    >
      <StarIcon className={on ? "fill-amber-400 text-amber-500" : undefined} />
    </Button>
  )
}

/** The star and the "+" of a session or event. */
export function ItemActions({ item, className }: { item: ItemInput; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center align-middle empty:hidden", className)}>
      <StarToggle item={item} />
      <AddToInvestigation item={item} />
    </span>
  )
}
