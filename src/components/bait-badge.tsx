import { FileTextIcon } from "lucide-react"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { baitTemplateOf } from "@/lib/bait/types"
import type { GideonEvent } from "@/lib/types"

/** Marks an event whose client read a bait file, with the name of its template as text. */
export function BaitBadge({ event }: { event: GideonEvent }) {
  const t = useT()
  const name = baitTemplateOf(event)
  if (!name) return null
  return (
    <Badge variant="outline" className="max-w-48 gap-1 border-amber-500/50 text-[11px] text-amber-600 dark:text-amber-400">
      <FileTextIcon aria-label={t("读取了诱饵文件")} />
      <span className="truncate"><Printable text={name} /></span>
    </Badge>
  )
}
