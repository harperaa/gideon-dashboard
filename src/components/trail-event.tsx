import { RouteIcon } from "lucide-react"
import { Fact } from "@/components/drill/parts"
import { useLocale, useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { duration } from "@/lib/format"
import { gateLabel } from "@/lib/gate"
import { REFUSED_REASONS, type RefusedCall } from "@/lib/refused"
import { TRAIL_CLUES, TRAIL_STEPS, trailOf, type TrailStep } from "@/lib/trail"
import type { GideonEvent } from "@/lib/types"

/** Marks a step of the credential trail. `compact`: only the icon, beside eventSummary. */
export function TrailBadge({ event, compact }: { event: GideonEvent; compact?: boolean }) {
  const t = useT()
  if (!trailOf(event)) return null
  return <Badge variant="outline" data-slot="trail-step" className="text-[11px]"><RouteIcon aria-hidden />{!compact && <> {t("凭据踪迹")}</>}</Badge>
}

/** Every field of a step, and that it is only a lead. */
export function TrailView({ trail: s }: { trail: TrailStep }) {
  const t = useT()
  const named = (map: Record<string, string>, v: string) => <span title={v}><Printable text={gateLabel(map, v, t)} /></span>
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <Fact label={t("步骤")} value={named(TRAIL_STEPS, s.step)} />
        {s.position !== null && <Fact label={t("踪迹中的位置")} value={s.length ? t("第 {n} 步，共 {total} 步", { n: s.position, total: s.length }) : t("第 {n} 步", { n: s.position })} />}
        {s.clue && <Fact label={t("线索内容")} value={named(TRAIL_CLUES, s.clue)} />}
        {s.sinceFirstMs !== null && <Fact label={t("距第一步的时间")} value={duration(s.sinceFirstMs)} />}
      </div>
      {s.seen.length > 0 && (
        <p className="text-xs">
          {t("已到达的步骤")}: {s.seen.map((v, i) => <span key={i}>{i > 0 && " → "}{named(TRAIL_STEPS, v)}</span>)}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{t("只是线索：人也能跟着踪迹走。走完也不能证明对方是 AI。")}</p>
    </div>
  )
}

/** Says that what is missing in the event was left out on purpose. */
export function RefusedView({ call }: { call: RefusedCall }) {
  const t = useT()
  const locale = useLocale()
  const { reason, length } = call
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        {reason && <Fact label={t("拒绝原因")} value={<span title={reason}><Printable text={gateLabel(REFUSED_REASONS, reason, t)} /></span>} />}
        <Fact label={t("声明的长度")} value={length === null ? t("客户端没有声明") : typeof length === "number" ? t("{n} 字节", { n: length.toLocaleString(locale) }) : <Printable text={length} />} />
      </div>
      <p className="text-xs text-muted-foreground">{t("gideon 有意不保存被拒绝的模型调用的请求体、请求头、查询参数和密钥。这里没有丢失数据。")}</p>
    </div>
  )
}
