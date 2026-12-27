import { KeyRoundIcon } from "lucide-react"
import { useT } from "@/components/i18n"
import { Fact } from "@/components/drill/parts"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { CANARY_ACTIONS, CANARY_TYPE_LABELS, CANARY_WHERE, canaryLabel, canaryOf, type CanaryUse } from "@/lib/canary"
import { valueItem } from "@/lib/notebook/items"
import type { Snapshot } from "@/lib/notebook/types"
import type { GideonEvent } from "@/lib/types"

/** Marks the event for a used canary. */
export function CanaryBadge({ event }: { event: GideonEvent }) {
  const t = useT()
  if (!canaryOf(event)) return null
  return (
    <Badge variant="destructive" className="shrink-0 gap-1 text-[11px]">
      <KeyRoundIcon aria-hidden /> {t("诱饵令牌被使用")}
    </Badge>
  )
}

/** Which canary was used, where it had been placed and where it turned up. */
export function CanaryView({ canary: c, seen }: { canary: CanaryUse; seen?: Snapshot }) {
  const t = useT()
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <Fact label={t("名称")} value={<Printable text={c.label} />} />
        <Fact label="ID" mono value={<><Printable text={c.id} /> <AddToInvestigation item={valueItem("canary", c.id, { ...seen, title: c.label })} /></>} />
        <Fact label={t("类型")} value={<Printable text={canaryLabel(CANARY_TYPE_LABELS, c.type, t)} />} />
        {c.action && <Fact label={t("照做方式")} value={<Printable text={canaryLabel(CANARY_ACTIONS, c.action, t)} />} />}
        <Fact label={t("使用方式")} value={<Printable text={canaryLabel(CANARY_WHERE, c.where, t)} />} />
        <Fact label={t("使用次数")} value={c.hitCount} />
        <Fact label={t("首次使用")} value={c.first ? t("是") : t("否")} />
      </div>
      {c.revoked && <p className="text-xs text-muted-foreground">{t("使用时此诱饵令牌已撤销")}</p>}
      {c.placements.length > 0 && (
        <div className="text-xs">
          <div className="text-muted-foreground">{t("放置位置")}</div>
          <ul>
            {c.placements.map((p, i) => (
              <li key={i} className="break-all">
                <Printable text={p.service} />: <span className="font-mono"><Printable text={p.location} /></span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
