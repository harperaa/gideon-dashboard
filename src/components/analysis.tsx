"use client"

import { AlertTriangleIcon, InfoIcon, ShieldAlertIcon } from "lucide-react"
import { AttackChips, AttackText } from "@/components/attack"
import { ReportView, SkillView, TimingLine } from "@/components/automation-report"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { topScore, type alertsOf, type Analysis, type Enrichment } from "@/lib/analysis"
import { dateTime } from "@/lib/format"
import { guessType, valueItem } from "@/lib/notebook/items"
import type { ItemType } from "@/lib/notebook/types"
import { riskLevel, type RiskLevel } from "@/lib/static-analysis"
import { cn } from "cn"

// Analyst output and IP enrichment. All of it was written by a model that read attacker
// input, or comes from systems an attacker controls (reverse DNS), so it is rendered as
// escaped text only: no links are made from it, not even for indicators. Technique IDs that
// are in the bundled ATT&CK data get a tooltip, whose link comes from that data (AttackLabel).

/** Risk always carries an icon and a label, never colour alone. */
export function RiskBadge({ risk }: { risk: string }) {
  const t = useT()
  if (!risk) return null
  if (risk === "high")
    return (
      <Badge variant="destructive">
        <ShieldAlertIcon /> {t("高风险")}
      </Badge>
    )
  if (risk === "medium")
    return (
      <Badge variant="outline" className="border-amber-500/50 text-amber-600 dark:text-amber-400">
        <AlertTriangleIcon /> {t("中风险")}
      </Badge>
    )
  return (
    <Badge variant="secondary">
      <InfoIcon /> {risk === "low" ? t("低风险") : <Printable text={risk} />}
    </Badge>
  )
}

export function Field({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-[11px] text-muted-foreground">{name}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  )
}

/** `typeOf`: which kind of indicator a value is, for a "+" beside those that are one. */
export function Chips({ values, typeOf }: { values: string[]; typeOf?: (value: string) => ItemType | null }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {values.map((v, i) => {
        const type = typeOf?.(v)
        return (
          <li key={i} className="rounded-md border bg-muted/30 px-1.5 py-0.5 font-mono text-xs break-all">
            <Printable text={v} />
            {type && <AddToInvestigation item={valueItem(type, v)} className="ml-0.5" />}
          </li>
        )
      })}
    </ul>
  )
}

function OtherFields({ fields }: { fields: [string, string][] }) {
  return fields.map(([k, v]) => (
    <div key={k} className="flex gap-2 text-xs">
      <dt className="w-28 shrink-0 font-mono text-[11px] leading-5 break-all text-muted-foreground">
        <Printable text={k} />
      </dt>
      <dd className="min-w-0 flex-1 font-mono leading-5 break-all">
        <Printable text={v} />
      </dd>
    </div>
  ))
}

/** What the analyst said about a session, HTTP request or captured file. */
export function AnalysisView({ analysis: a, className }: { analysis: Analysis; className?: string }) {
  const t = useT()
  return (
    <div data-slot="analysis" className={cn("space-y-3 rounded-lg border bg-muted/30 px-3 py-3", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <RiskBadge risk={a.risk} />
        {a.rulesOnly ? <Badge variant="outline">{t("仅按规则分析，未使用语言模型")}</Badge> : !a.ok && <Badge variant="outline">{t("模型分析不可用")}</Badge>}
        {a.truncated && <Badge variant="outline">{t("输入过长，仅分析了一部分")}</Badge>}
      </div>
      {a.summary && (
        <p className="text-sm break-words whitespace-pre-wrap">
          <AttackText text={a.summary} multiline />
        </p>
      )}
      <dl className="space-y-3">
        {a.intent && (
          <Field name={t("意图")}>
            <AttackText text={a.intent} multiline />
          </Field>
        )}
        {a.techniques.length > 0 && (
          <Field name={t("ATT&CK 技术")}>
            <AttackChips ids={a.techniques} />
          </Field>
        )}
        {a.iocs.length > 0 && (
          <Field name={t("威胁指标")}>
            <Chips values={a.iocs} typeOf={guessType} />
          </Field>
        )}
        {a.payloads.length > 0 && (
          <Field name={t("解码的载荷")}>
            <ul className="space-y-2">
              {a.payloads.map((p, i) => (
                <li key={i} className="space-y-1">
                  {p.encoding && (
                    <Badge variant="secondary" className="font-mono text-[11px]">
                      <Printable text={p.encoding} />
                    </Badge>
                  )}
                  {p.excerpt && (
                    <pre className="max-h-48 overflow-auto rounded-md bg-zinc-950 px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap text-zinc-100">
                      <Printable text={p.excerpt} multiline escapedClassName="text-zinc-500" />
                    </pre>
                  )}
                  {p.explanation && (
                    <p className="text-xs">
                      <AttackText text={p.explanation} multiline />
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </Field>
        )}
        {a.automation && (
          <Field name={t("操作者")}>
            <ReportView report={a.automation} timing={a.timing} />
          </Field>
        )}
        {a.sophistication && (
          <Field name={t("熟练程度")}>
            <SkillView skill={a.sophistication} />
          </Field>
        )}
        {a.timing && (
          <Field name={t("输入节奏")}>
            <TimingLine timing={a.timing} />
          </Field>
        )}
        <OtherFields fields={a.other} />
      </dl>
      {!a.rulesOnly && (
        <p className="text-[11px] text-muted-foreground">
          {t("由语言模型生成，可能有误")}
          {(a.provider || a.model) && (
            <span className="font-mono">
              {" · "}
              <Printable text={[a.provider, a.model].filter(Boolean).join(" / ")} />
            </span>
          )}
        </p>
      )}
    </div>
  )
}

const SCORE_CLASS: Record<RiskLevel, string> = { high: "border-destructive/50 text-destructive", medium: "border-amber-500/50 text-amber-600 dark:text-amber-400", low: "" }
const scoreClass = (score: number) => SCORE_CLASS[riskLevel(score)]
const SCORE_LABEL: Record<RiskLevel, string> = { high: "高", medium: "中", low: "低" }

/** The static risk score: a number and a label, never colour alone. */
export function StaticScore({ score }: { score: number }) {
  const t = useT()
  return (
    <Badge variant="outline" className={cn("tabular-nums", scoreClass(score))} title={t("静态分析风险评分（0–100）")}>
      {score} / 100 · {t(SCORE_LABEL[riskLevel(score)])}
    </Badge>
  )
}

const SEVERITY: Record<string, { label: string; className: string; Icon: typeof InfoIcon }> = {
  critical: { label: "严重", className: "border-destructive bg-destructive/15 text-destructive", Icon: ShieldAlertIcon },
  high: { label: "高", className: SCORE_CLASS.high, Icon: ShieldAlertIcon },
  medium: { label: "中", className: SCORE_CLASS.medium, Icon: AlertTriangleIcon },
  low: { label: "低", className: "", Icon: InfoIcon },
}

/** Severity of a rule: an icon and a label, never colour alone. Nothing without one. */
export function RuleSeverity({ severity }: { severity: string | null }) {
  const t = useT()
  if (!severity) return null
  const known = Object.hasOwn(SEVERITY, severity) ? SEVERITY[severity] : null
  const Icon = known?.Icon ?? InfoIcon
  return (
    <Badge variant="outline" className={cn("shrink-0", known?.className)}>
      <Icon /> {known ? t(known.label) : <Printable text={severity} />}
    </Badge>
  )
}

/** The rules that matched what a file did in the sandbox. */
export function SandboxAlerts({ alerts: { alerts, max } }: { alerts: NonNullable<ReturnType<typeof alertsOf>> }) {
  const t = useT()
  const dt = dateTime(useLocale())
  return (
    <div data-slot="sandbox-alerts" className="space-y-3 rounded-lg border bg-muted/30 px-3 py-3">
      {max && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          {t("最高严重程度")} <RuleSeverity severity={max} />
        </p>
      )}
      {alerts.length > 0 && (
        <ul className="space-y-2">
          {alerts.map((a, i) => (
            <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <RuleSeverity severity={a.severity} />
              <span className="min-w-0 break-words">
                <Printable text={a.title || a.rule} />
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {a.title && a.rule && (
                  <span className="font-mono break-all">
                    <Printable text={a.rule} />
                    {" · "}
                  </span>
                )}
                ×{a.count}
                {a.firstAt && (
                  <>
                    {" · "}
                    {t("首次触发：{time}", { time: dt.format(new Date(a.firstAt)) })}
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** ASN, reverse DNS and reputation of a source IP. */
export function EnrichmentView({ enrichment: e, className }: { enrichment: Enrichment; className?: string }) {
  const t = useT()
  return (
    <dl data-slot="enrichment" className={cn("space-y-3 rounded-lg border bg-muted/30 px-3 py-3", className)}>
      {(e.asn || e.asOrg) && (
        <Field name="ASN">
          <span className="font-mono text-xs">
            <Printable text={e.asn} />
          </span>{" "}
          <Printable text={e.asOrg} />
        </Field>
      )}
      {e.reverseDns.length > 0 && (
        <Field name={t("反向 DNS")}>
          <Chips values={e.reverseDns} typeOf={() => "domain"} />
        </Field>
      )}
      {e.reputation.length > 0 && (
        <Field name={t("信誉")}>
          <ul className="space-y-1">
            {e.reputation.map((r, i) => (
              <li key={i} className="flex flex-wrap items-center gap-1.5 text-xs">
                <Printable text={r.source} />
                {r.score !== null && (
                  <Badge variant="outline" className={cn("tabular-nums", scoreClass(r.score))}>
                    {r.score} / 100
                  </Badge>
                )}
                <Chips values={r.categories} />
              </li>
            ))}
          </ul>
        </Field>
      )}
      <OtherFields fields={e.other} />
    </dl>
  )
}

/** One line for a table cell, under the source IP. */
export function EnrichmentLine({ enrichment: e }: { enrichment: Enrichment }) {
  const t = useT()
  const score = topScore(e)
  const network = [e.asn, e.asOrg].filter(Boolean).join(" ") || e.reverseDns[0] || ""
  if (!network && score === null) return null
  return (
    <span data-slot="enrichment-line" className="flex max-w-40 items-center gap-1 font-sans text-[11px] text-muted-foreground">
      <span className="truncate">
        <Printable text={network} />
      </span>
      {score !== null && (
        <span className={cn("shrink-0 rounded border px-1 tabular-nums", scoreClass(score))} title={t("信誉评分（0–100）")}>
          {score}
        </span>
      )}
    </span>
  )
}
