"use client"

import { Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { AttackMatrix } from "@/components/attack-matrix"
import { AutomationView } from "@/components/attack-automation"
import { DrillProvider } from "@/components/drill/drill"
import { useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { RangeTabs } from "@/components/range-tabs"
import { useSearchQuery } from "@/components/search"
import { LokiOff } from "@/components/sessions/loki-off"
import { Badge } from "@/components/ui/badge"
import type { Framework } from "@/lib/attack/ids"
import { useApi } from "@/lib/fetcher"
import { isOff, parseThreadFilter, threadParams, type TechniqueFacets, type ThreadFilter, type ThreadsOff } from "@/lib/threads/types"

const RANGES = [
  { value: "1h", label: "1 小时" },
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
  { value: "all", label: "全部" },
]
const TABS = [
  { value: "attack", label: "Enterprise" },
  { value: "atlas", label: "ATLAS" },
  { value: "ai", label: "AI / LLM 驱动的攻击者" },
]

function Matrix({ framework, filter }: { framework: Framework; filter: ThreadFilter }) {
  const t = useT()
  const { data, error } = useApi<TechniqueFacets | ThreadsOff>(`/api/threads/techniques?view=sessions&${threadParams(filter)}`, 15_000)
  if (error) return <p role="alert" className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>
  if (!data) return <div className="h-64 animate-pulse rounded-xl border bg-card" />
  if (isOff(data)) return <LokiOff />
  return (
    <>
      {data.source === "demo" && <Badge variant="secondary" className="self-start">{t("演示数据")}</Badge>}
      <AttackMatrix framework={framework} data={data} filter={filter} />
    </>
  )
}

/** Observed techniques by tactic, and sessions a language model may have driven. The URL holds the state. */
function AttackView() {
  const t = useT()
  const router = useRouter()
  const params = useSearchParams()
  const q = useSearchQuery()
  const { range } = parseThreadFilter(new URLSearchParams(params.toString()))
  const filter: ThreadFilter = { range, upload: false, canary: false, q: q || undefined }
  const tab = TABS.find((x) => x.value === params.get("tab"))?.value ?? "attack"
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString())
    next.set(key, value)
    router.replace(`/attack?${next}`, { scroll: false })
  }
  return (
    <>
      <PageHeader title={t("ATT&CK 技战术")} description={t("分析员在会话中发现的战术和技术，以及可能由 AI 驱动的攻击者")} />
      <div className="flex min-w-0 flex-col gap-3 p-4 md:p-6">
        <div className="flex flex-wrap gap-2">
          <RangeTabs value={tab} onChange={(v) => set("tab", v)} options={TABS} />
          <RangeTabs value={range} onChange={(v) => set("range", v)} options={RANGES} />
        </div>
        {tab === "ai" ? <AutomationView filter={filter} /> : <Matrix framework={tab === "atlas" ? "atlas" : "attack"} filter={filter} />}
      </div>
    </>
  )
}

export default function AttackPage() {
  return (
    <DrillProvider>
      <Suspense>
        <AttackView />
      </Suspense>
    </DrillProvider>
  )
}
