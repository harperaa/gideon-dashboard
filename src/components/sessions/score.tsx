"use client"

import { HelpCircleIcon } from "lucide-react"
import { useLocale, useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { partPoints, SCORE_PARTS, type Totals } from "@/lib/threads/score"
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

/** How the score is made up: with `totals`, the points of that attacker. */
export function ScoreHelp({ totals }: { totals?: Totals }) {
  const t = useT()
  const locale = useLocale()
  const shown = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 1 })
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <HelpCircleIcon /> {t("分数如何计算？")}
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[70dvh] w-96 space-y-3 overflow-y-auto">
        <PopoverTitle>{t("关注分数")}</PopoverTitle>
        <PopoverDescription>{t("0 到 100 分，为下列各项之和。除阶段外，每一项的得分随数量增长越来越慢，到满分数量为止。")}</PopoverDescription>
        <table className="w-full text-xs">
          <thead className="text-muted-foreground">
            <tr className="border-b [&>th]:py-1 [&>th]:font-normal">
              <th className="text-left">{t("项目")}</th>
              {totals && <th className="text-right">{t("数量")}</th>}
              <th className="text-right">{t("满分数量")}</th>
              <th className="text-right">{totals ? t("得分") : t("最高得分")}</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {SCORE_PARTS.map((p) => (
              <tr key={p.key} className="[&>td]:py-0.5">
                <td>{t(p.label)}</td>
                {totals && <td className="text-right">{shown(Math.max(0, p.value(totals)))}</td>}
                <td className="text-right text-muted-foreground">{shown(p.full)}</td>
                <td className="text-right">{totals ? <>{partPoints(p, totals).toFixed(1)} <span className="text-muted-foreground">/ {p.max}</span></> : p.max}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="space-y-2 border-t pt-2">
          <p className="text-xs font-medium">{t("阶段如何识别")}</p>
          <StageRules />
        </div>
      </PopoverContent>
    </Popover>
  )
}
