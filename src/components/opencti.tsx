"use client"

import { ArrowUpRightIcon } from "lucide-react"
import { Section } from "@/components/drill/parts"
import { useLocale, useT } from "@/components/i18n"
import { useLookedUp } from "@/components/use-looked-up"
import { relTime } from "@/lib/format"
import type { Known, KnownByValue, WithKnown } from "@/lib/opencti"

/** What OpenCTI knows about the addresses or files on a page. */
export const useKnown = (given: KnownByValue | undefined) =>
  useLookedUp<Known>(given, {
    urlOf: (values) => `/api/opencti/known?${new URLSearchParams({ values: values.join(",") })}`,
    foundIn: (answer) => (answer as WithKnown).opencti,
    isMissing: (k) => k.known === null && k.at === undefined,
  })

/** `parts`: what is known, in short. */
function useTexts(k: Known): { parts: string[]; age: string; title: string } {
  const t = useT()
  const locale = useLocale()
  const age = k.at === undefined ? "" : relTime(k.at, locale)
  if (k.known === null) return { parts: ["–"], age, title: k.at === undefined ? t("尚未在 OpenCTI 查询") : t("OpenCTI 没有给出有效的回答（{age}）", { age }) }
  const n = (v: number | null | undefined) => v?.toLocaleString(locale) ?? "–"
  return {
    parts: k.known ? [t("报告 {n}", { n: n(k.reports) }), t("指标 {n}", { n: n(k.indicators) }), t("评分 {n}", { n: n(k.score) })] : [t("无记录")],
    age,
    title: t(k.old ? "OpenCTI 中与此值有关的条目，查询于{age}；目前无法重新查询" : "OpenCTI 中与此值有关的条目，查询于{age}", { age }),
  }
}

/** Beside a source IP or a file hash. Nothing for one that is never asked about. */
export function KnownLine({ known }: { known: Known | undefined }) {
  return known ? <Line known={known} /> : null
}
function Line({ known }: { known: Known }) {
  const { parts, age, title } = useTexts(known)
  return (
    <span data-slot="opencti" className="inline-flex flex-wrap items-center gap-x-1.5 font-sans text-[11px] whitespace-nowrap text-muted-foreground tabular-nums" title={title}>
      <span>OpenCTI</span>
      {parts.map((p) => <span key={p}>{p}</span>)}
      {known.old && <span>({age})</span>}
      <span className="sr-only">{title}</span>
    </span>
  )
}

/** The same with a link to the entry. It goes through a route of ours, so that the server's address isn't on the page. */
export function KnownSection({ known }: { known: Known | undefined }) {
  return known ? <Details known={known} /> : null
}
function Details({ known }: { known: Known }) {
  const t = useT()
  const { parts, title } = useTexts(known)
  return (
    <Section
      title="OpenCTI"
      action={known.id && (
        <a href={`/api/opencti/open?${new URLSearchParams({ id: known.id })}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs underline-offset-4 hover:underline">
          {t("在 OpenCTI 中打开")} <ArrowUpRightIcon className="size-3" aria-hidden />
        </a>
      )}
    >
      <p className="flex flex-wrap gap-x-3 text-sm font-medium tabular-nums">{parts.map((p) => <span key={p}>{p}</span>)}</p>
      <p className="text-xs text-muted-foreground">{title}{known.id && <> · {t("打开的页面会显示服务器地址。")}</>}</p>
    </Section>
  )
}
