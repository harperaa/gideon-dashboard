"use client"

import { useId, useState } from "react"
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react"
import { Chips, Field, RuleSeverity, StaticScore } from "@/components/analysis"
import { ArtifactCard } from "@/components/artifacts"
import { useLocale, useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Button } from "@/components/ui/button"
import type { Artifact } from "@/lib/artifacts"
import { dateTime } from "@/lib/format"
import type { ItemType } from "@/lib/notebook/types"
import { describeFile, IOC_GROUPS, type Capped, type IocGroup, type StaticAnalysis } from "@/lib/static-analysis"

// What was found inside a file an attacker sent. Escaped text only: no links, not even
// for addresses and domains.

const GROUP_LABELS: Record<IocGroup, string> = {
  urls: "网址", ips: "IP 地址", domains: "相关域名", wallets: "钱包地址", emails: "邮箱地址", keywords: "关键词", other: "其他指标",
}

/** The groups whose values can go in an investigation. */
const GROUP_TYPES: Partial<Record<IocGroup, ItemType>> = { urls: "url", ips: "ip", domains: "domain" }

/** `more`: there are others, but gideon didn't count them. */
function Shown({ list, more = false }: { list: Capped<unknown>; more?: boolean }) {
  const t = useT()
  const n = list.items.length
  return (
    <span className="text-[11px] text-muted-foreground tabular-nums">
      {more && list.total === n ? t("显示前 {n} 个，文件中还有更多", { n }) : t("显示 {n} / {total}", { n, total: list.total })}
    </span>
  )
}

/** Closed until asked for: there can be hundreds. */
function Strings({ list, more }: { list: Capped; more: boolean }) {
  const t = useT()
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="xs" variant="ghost" className="-ml-2" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />} {t("提取的字符串")}
        </Button>
        <Shown list={list} more={more} />
      </div>
      {open && (
        <ol id={id} data-slot="static-strings" tabIndex={0} aria-label={t("提取的字符串")} className="max-h-72 overflow-auto rounded-md bg-zinc-950 px-3 py-2 font-mono text-xs leading-relaxed text-zinc-100">
          {list.items.map((s, i) => (
            <li key={i} className="break-all whitespace-pre-wrap">
              <Printable text={s} escapedClassName="text-zinc-500" />
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** How the score is made up. gideon caps it at 100, so the points can add up to more. */
function Factors({ factors, score }: { factors: StaticAnalysis["riskFactors"]; score: number | null }) {
  const t = useT()
  const sum = factors.reduce((n, f) => n + f.points, 0)
  return (
    <table data-slot="risk-factors" className="mt-2 w-full max-w-sm text-xs">
      <thead className="text-left text-[11px] text-muted-foreground">
        <tr>
          <th className="font-normal">{t("评分因素")}</th>
          <th className="text-right font-normal">{t("分值")}</th>
        </tr>
      </thead>
      <tbody>
        {factors.map((f, i) => (
          <tr key={i} className="border-t">
            <td className="py-0.5 pr-2 font-mono break-all">
              <Printable text={f.factor} />
            </td>
            <td className="py-0.5 text-right tabular-nums">{f.points}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t font-medium">
          <td className="py-0.5 pr-2">{sum > 100 && score === 100 ? t("合计（评分上限为 100）") : t("合计")}</td>
          <td className="py-0.5 text-right tabular-nums">{sum}</td>
        </tr>
      </tfoot>
    </table>
  )
}

/** A file and what its static analysis found; only the parts there are. `file` is what the event itself says about it. */
export function StaticAnalysisView({ analysis: s, file }: { analysis: StaticAnalysis; file: Artifact | null }) {
  const t = useT()
  const dt = dateTime(useLocale())
  const groups = IOC_GROUPS.filter((g) => s.iocs[g].items.length > 0)
  const details = s.riskScore !== null || s.riskReasons.items.length > 0 || s.riskFactors.length > 0 || s.fileType || s.entropy !== null || groups.length > 0 || s.rules.items.length > 0 || s.strings.items.length > 0
  return (
    <div data-slot="static-analysis" className="space-y-2">
      <ArtifactCard artifact={describeFile(file, s)} />
      {details && (
        <div className="space-y-3 rounded-lg border bg-muted/30 px-3 py-3">
          <dl className="space-y-3 empty:hidden">
            {(s.riskScore !== null || s.riskReasons.items.length > 0 || s.riskFactors.length > 0) && (
              <Field name={t("风险评分")}>
                {s.riskScore !== null && <StaticScore score={s.riskScore} />}
                {s.riskReasons.items.length > 0 && (
                  <ul className="mt-1 list-inside list-disc text-xs">
                    {s.riskReasons.items.map((r, i) => (
                      <li key={i}>
                        <Printable text={r} />
                      </li>
                    ))}
                  </ul>
                )}
                {s.riskFactors.length > 0 && <Factors factors={s.riskFactors} score={s.riskScore} />}
              </Field>
            )}
            {s.fileType && (
              <Field name={t("文件格式")}>
                <Printable text={s.fileType} />
              </Field>
            )}
            {s.entropy !== null && (
              <Field name={t("熵（比特/字节）")}>
                <span className="tabular-nums">{s.entropy.toFixed(2)} / 8</span>
              </Field>
            )}
            {s.rules.items.length > 0 && (
              <Field name={t("匹配的规则")}>
                <ul data-slot="static-rules" className="space-y-1.5">
                  {s.rules.items.map((r, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <RuleSeverity severity={r.severity} />
                      <span className="font-mono break-all">
                        <Printable text={r.name} />
                      </span>
                      {r.description && (
                        <span className="text-muted-foreground">
                          <Printable text={r.description} />
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                {s.rules.total > s.rules.items.length && <Shown list={s.rules} />}
              </Field>
            )}
            {groups.map((g) => (
              <Field key={g} name={t(GROUP_LABELS[g])}>
                <Chips values={s.iocs[g].items} typeOf={() => GROUP_TYPES[g] ?? null} />
                {s.iocs[g].total > s.iocs[g].items.length && <Shown list={s.iocs[g]} />}
              </Field>
            ))}
          </dl>
          {s.strings.items.length > 0 && <Strings list={s.strings} more={s.moreStrings} />}
        </div>
      )}
      {(s.analyzedAt || s.analyzerVersion) && (
        <p data-slot="analyzed" className="text-[11px] text-muted-foreground">
          {s.analyzedAt && t("分析时间：{time}", { time: dt.format(new Date(s.analyzedAt)) })}
          {s.analyzedAt && s.analyzerVersion && " · "}
          {s.analyzerVersion && (
            <>
              {t("分析器版本")} <Printable text={s.analyzerVersion} />
            </>
          )}
        </p>
      )}
    </div>
  )
}
