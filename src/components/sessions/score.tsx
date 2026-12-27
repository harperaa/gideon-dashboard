"use client"

import { HelpCircleIcon } from "lucide-react"
import { NOT_EVIDENCE } from "@/components/automation-report"
import { useLocale, useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { partPoints, SCORE_PARTS, type ScorePart, type Totals } from "@/lib/threads/score"
import { SKILL_LEVELS } from "@/lib/threads/automation-report"
import { SKILL_PARTS } from "@/lib/threads/sophistication"
import { StageRules } from "./stages"

export function ScoreBar({ score }: { score: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="w-9 text-right font-mono text-xs tabular-nums">{score.toFixed(1)}</span>
      <span className="h-1.5 w-14 overflow-hidden rounded-full bg-muted" aria-hidden>
        <span className="block h-full rounded-full bg-chart-1" style={{ width: `${score}%` }} />
      </span>
    </span>
  )
}

/** The parts of a score with their weights: with `of`, what they give for that. */
function PartsTable<T>({ parts, of }: { parts: readonly ScorePart<T>[]; of?: T }) {
  const t = useT()
  const locale = useLocale()
  const shown = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 1 })
  return (
    <table className="w-full text-xs">
      <thead className="text-muted-foreground">
        <tr className="border-b [&>th]:py-1 [&>th]:font-normal">
          <th className="text-left">{t("项目")}</th>
          {of && <th className="text-right">{t("数量")}</th>}
          <th className="text-right">{t("满分数量")}</th>
          <th className="text-right">{of ? t("得分") : t("最高得分")}</th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {parts.map((p) => (
          <tr key={p.key} className="[&>td]:py-0.5">
            <td>{t(p.label)}</td>
            {of && <td className="text-right">{shown(Math.max(0, p.value(of)))}</td>}
            <td className="text-right text-muted-foreground">{shown(p.full)}</td>
            <td className="text-right">{of ? <>{partPoints(p, of).toFixed(1)} <span className="text-muted-foreground">/ {p.max}</span></> : p.max}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** How sophistication is made up, and what it must not be used for. */
export function SophisticationHelp() {
  const t = useT()
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <HelpCircleIcon /> {t("熟练程度如何计算？")}
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[70dvh] w-96 space-y-3 overflow-y-auto">
        <PopoverTitle>{t("熟练程度")}</PopoverTitle>
        <PopoverDescription>{t("0 到 100 分，表示会话显示出多少技巧或投入：{medium} 分起为中，{high} 分起为高。gideon 给出估计时采用它的级别、分数和理由，否则为下列各项之和（仪表盘估计）。攻击者取其会话中的最高分。", SKILL_LEVELS)}</PopoverDescription>
        <PartsTable parts={SKILL_PARTS} />
        <p className="text-xs text-muted-foreground">{t("「随机应变」按操作者判断的置信度计分：100% 得满分。脚本和无法判断的操作者为 0。技术来自分析员，没有分析的会话该项为 0。")}</p>
        <p className="border-t pt-2 text-xs font-medium">{t(NOT_EVIDENCE)}</p>
      </PopoverContent>
    </Popover>
  )
}

/** How the score is made up: with `totals`, the points of that attacker. */
export function ScoreHelp({ totals }: { totals?: Totals }) {
  const t = useT()
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <HelpCircleIcon /> {t("分数如何计算？")}
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[70dvh] w-96 space-y-3 overflow-y-auto">
        <PopoverTitle>{t("关注分数")}</PopoverTitle>
        <PopoverDescription>{t("0 到 100 分，为下列各项之和。除阶段外，每一项的得分随数量增长越来越慢，到满分数量为止。")}</PopoverDescription>
        <PartsTable parts={SCORE_PARTS} of={totals} />
        <div className="space-y-2 border-t pt-2">
          <p className="text-xs font-medium">{t("阶段如何识别")}</p>
          <StageRules />
        </div>
      </PopoverContent>
    </Popover>
  )
}
