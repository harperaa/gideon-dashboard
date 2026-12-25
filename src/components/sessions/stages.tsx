"use client"

import {
  BotMessageSquareIcon, FileDownIcon, FileUpIcon, KeyRoundIcon, ListTreeIcon, PlugIcon, RadarIcon, SirenIcon, TerminalIcon, type LucideIcon,
} from "lucide-react"
import { useT } from "@/components/i18n"
import { ATTACK_STAGES, furthestStage, RULES, STAGE_LABELS, stageBit, STAGES, stagesIn, type Stage } from "@/lib/threads/stages"
import { cn } from "cn"

// A stage always has an icon and, next to it or in a legend, its name: never colour alone.
export const STAGE_ICONS: Record<Stage, LucideIcon> = {
  connect: PlugIcon,
  scan: RadarIcon,
  enumerate: ListTreeIcon,
  credentials: KeyRoundIcon,
  execute: TerminalIcon,
  download: FileDownIcon,
  upload: FileUpIcon,
  canary: SirenIcon,
  verdict: BotMessageSquareIcon,
}
// In full, so the CSS build keeps each variable.
export const STAGE_COLORS: Record<Stage, string> = {
  connect: "var(--stage-connect)",
  scan: "var(--stage-scan)",
  enumerate: "var(--stage-enumerate)",
  credentials: "var(--stage-credentials)",
  execute: "var(--stage-execute)",
  download: "var(--stage-download)",
  upload: "var(--stage-upload)",
  canary: "var(--stage-canary)",
  verdict: "var(--stage-verdict)",
}

const ABOUT = new Map(RULES.map((r) => [r.id, r.about]))
/** What a rule recognises, as an i18n key. */
export const ruleAbout = (id: string) => ABOUT.get(id) ?? id

export function StageIcon({ stage, className }: { stage: Stage; className?: string }) {
  const Icon = STAGE_ICONS[stage]
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} style={{ color: STAGE_COLORS[stage] }} />
}

export function StageBadge({ stage, title }: { stage: Stage; title?: string }) {
  const t = useT()
  return (
    <span title={title} className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full border bg-card px-1.5 text-[11px] whitespace-nowrap">
      <StageIcon stage={stage} className="size-3" />
      {t(STAGE_LABELS[stage])}
    </span>
  )
}

/** The stages reached, as a row of icons in order, and the name of the furthest. */
export function StageTrack({ mask }: { mask: number }) {
  const t = useT()
  const reached = stagesIn(mask)
  const names = reached.map((s) => t(STAGE_LABELS[s])).join(", ")
  return (
    <span className="inline-flex items-center gap-2" title={names}>
      <span className="inline-flex items-center gap-0.5" aria-hidden>
        {STAGES.map((s) =>
          mask & stageBit(s) ? (
            <StageIcon key={s} stage={s} />
          ) : (
            <span key={s} className="flex size-3.5 items-center justify-center">
              <span className="size-1 rounded-full bg-border" />
            </span>
          ),
        )}
      </span>
      <span className="text-xs whitespace-nowrap">{t(STAGE_LABELS[furthestStage(mask)])}</span>
      <span className="sr-only">{t("已到达阶段：{names}", { names })}</span>
    </span>
  )
}

export function StageLegend() {
  const t = useT()
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label={t("阶段")}>
      {STAGES.map((s) => (
        <li key={s} className="inline-flex items-center gap-1">
          <StageIcon stage={s} /> {t(STAGE_LABELS[s])}
        </li>
      ))}
    </ul>
  )
}

/** The rules behind each stage, straight from the table that applies them. */
export function StageRules() {
  const t = useT()
  return (
    <dl className="space-y-2 text-xs">
      {[...ATTACK_STAGES, "verdict" as const].map((s) => (
        <div key={s}>
          <dt className="flex items-center gap-1 font-medium"><StageIcon stage={s} /> {t(STAGE_LABELS[s])}</dt>
          <dd>
            <ul className="ml-4.5 list-disc pl-3 text-muted-foreground">
              {RULES.filter((r) => r.stage === s).map((r) => <li key={r.id}>{t(r.about)}</li>)}
            </ul>
          </dd>
        </div>
      ))}
    </dl>
  )
}
