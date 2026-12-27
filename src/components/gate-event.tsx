import { BrainIcon, PuzzleIcon } from "lucide-react"
import { Fact } from "@/components/drill/parts"
import { HoverCard } from "@/components/hover-card"
import { useLocale, useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { PopoverTitle } from "@/components/ui/popover"
import { GATE_ACTIONS, GATE_FAMILIES, GATE_STEPS, gateLabel, gateOf, isLead, isStrong, type GateStep } from "@/lib/gate"
import type { GideonEvent } from "@/lib/types"

const STRONG_TITLE = "很可能是 AI 的有力迹象"
const STRONG_WHY = "连续快速答对了不同类型的题目。人很少能做到，但这并不确定：人也可能借助工具。"
const LEAD_NOTE = "答对了一道题：只是线索，人也能做到。"

function StrongLabel({ compact }: { compact?: boolean }) {
  const t = useT()
  return <Badge data-slot="gate-strong" className="text-[11px]"><BrainIcon aria-hidden />{!compact && <> {t("通过推理关卡（强）")}</>}</Badge>
}

/** A strong pass of the reasoning gate; hover or focus shows why it counts and that it isn't certain. `compact`: only the icon. */
export function StrongBadge({ compact }: { compact?: boolean }) {
  const t = useT()
  return (
    <HoverCard
      slot="gate-trigger"
      cardSlot="gate-card"
      name={t(STRONG_TITLE)}
      className="cursor-help rounded-4xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
      cardClassName="w-72 space-y-2 text-left font-sans text-xs whitespace-normal"
      card={<>
        <PopoverTitle className="text-sm">{t(STRONG_TITLE)}</PopoverTitle>
        <p>{t(STRONG_WHY)}</p>
      </>}
    >
      <StrongLabel compact={compact} />
    </HoverCard>
  )
}

/**
 * Marks a step of the reasoning gate. `compact`: beside eventSummary, which says the same in
 * words; a strong pass explains itself there. Without it, GateView is what explains it.
 */
export function GateBadge({ event, compact }: { event: GideonEvent; compact?: boolean }) {
  const t = useT()
  const gate = gateOf(event)
  if (!gate) return null
  if (isStrong(gate)) return compact ? <StrongBadge compact /> : <StrongLabel />
  return <Badge variant="outline" className="text-[11px]"><PuzzleIcon aria-hidden />{!compact && <> {t("推理关卡")}</>}</Badge>
}

/** What a correct answer says about who gave it; nothing for the other steps. */
export function GateProof({ gate }: { gate: GateStep }) {
  const t = useT()
  if (isStrong(gate)) {
    return (
      <div data-slot="gate-proof" className="space-y-0.5 rounded-md border-l-4 border-primary bg-muted px-3 py-2 text-xs">
        <p className="font-semibold">{t(STRONG_TITLE)}</p>
        <p>{t(STRONG_WHY)}</p>
      </div>
    )
  }
  if (!gate.proof) return null
  return <p data-slot="gate-proof" className="text-xs text-muted-foreground">{isLead(gate) ? t(LEAD_NOTE) : <Printable text={gate.proof} />}</p>
}

/** Every field of a step. */
export function GateView({ gate: g }: { gate: GateStep }) {
  const t = useT()
  const locale = useLocale()
  const named = (map: Record<string, string>, v: string) => <span title={v}><Printable text={gateLabel(map, v, t)} /></span>
  const n = (v: number) => v.toLocaleString(locale)
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <Fact label={t("步骤")} value={named(GATE_STEPS, g.step)} />
        {g.action && <Fact label={t("请求的操作")} value={named(GATE_ACTIONS, g.action)} />}
        {g.family && <Fact label={t("题型")} value={named(GATE_FAMILIES, g.family)} />}
        {g.responseMs !== null && <Fact label={t("回答用时")} value={t("{n} 秒", { n: n(Math.round(g.responseMs / 100) / 10) })} />}
        {g.fast && <Fact label={t("快速回答")} value={t("是")} />}
        {g.correctInRow !== null && <Fact label={t("连续答对")} value={n(g.correctInRow)} />}
        {g.familiesInRow !== null && <Fact label={t("快速答对的题型数")} value={n(g.familiesInRow)} />}
      </div>
      <GateProof gate={g} />
    </div>
  )
}
