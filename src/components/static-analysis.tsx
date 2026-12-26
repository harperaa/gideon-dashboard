"use client"

import { useId, useState } from "react"
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react"
import { Chips, Field, StaticScore } from "@/components/analysis"
import { ArtifactCard } from "@/components/artifacts"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Button } from "@/components/ui/button"
import type { Artifact } from "@/lib/artifacts"
import { describeFile, IOC_GROUPS, type Capped, type IocGroup, type StaticAnalysis } from "@/lib/static-analysis"

// What was found inside a file an attacker sent. Escaped text only: no links, not even
// for addresses and domains.

const GROUP_LABELS: Record<IocGroup, string> = { urls: "网址", ips: "IP 地址", domains: "相关域名", keywords: "关键词" }

function Shown({ list }: { list: Capped }) {
  const t = useT()
  return <span className="text-[11px] text-muted-foreground tabular-nums">{t("显示 {n} / {total}", { n: list.items.length, total: list.total })}</span>
}

/** Closed until asked for: there can be hundreds. */
function Strings({ list }: { list: Capped }) {
  const t = useT()
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="xs" variant="ghost" className="-ml-2" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />} {t("提取的字符串")}
        </Button>
        <Shown list={list} />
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

/** A file and what its static analysis found; only the parts there are. `file` is what the event itself says about it. */
export function StaticAnalysisView({ analysis: s, file }: { analysis: StaticAnalysis; file: Artifact | null }) {
  const t = useT()
  const groups = IOC_GROUPS.filter((g) => s.iocs[g].items.length > 0)
  const details = s.riskScore !== null || s.riskReasons.items.length > 0 || s.fileType || s.entropy !== null || groups.length > 0 || s.strings.items.length > 0
  return (
    <div data-slot="static-analysis" className="space-y-2">
      <ArtifactCard artifact={describeFile(file, s)} />
      {details && (
        <div className="space-y-3 rounded-lg border bg-muted/30 px-3 py-3">
          <dl className="space-y-3 empty:hidden">
            {(s.riskScore !== null || s.riskReasons.items.length > 0) && (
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
            {groups.map((g) => (
              <Field key={g} name={t(GROUP_LABELS[g])}>
                <Chips values={s.iocs[g].items} />
                {s.iocs[g].total > s.iocs[g].items.length && <Shown list={s.iocs[g]} />}
              </Field>
            ))}
          </dl>
          {s.strings.items.length > 0 && <Strings list={s.strings} />}
        </div>
      )}
    </div>
  )
}
