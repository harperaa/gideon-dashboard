"use client"

import { Suspense, useMemo } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { ArrowLeftIcon, FileUpIcon, KeyRoundIcon, XIcon } from "lucide-react"
import { DrillProvider } from "@/components/drill/drill"
import { useLocale, useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { RangeTabs } from "@/components/range-tabs"
import { useSearchQuery } from "@/components/search"
import { AttackFilter } from "@/components/sessions/attack-filter"
import { LokiOff } from "@/components/sessions/loki-off"
import { RankedTable } from "@/components/sessions/ranked"
import { ScoreHelp, SophisticationHelp } from "@/components/sessions/score"
import { ThreadView } from "@/components/sessions/thread-view"
import { SimpleSelect } from "@/components/simple-select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useApi } from "@/lib/fetcher"
import { BASE_PROTOCOLS, PROTOCOL_KINDS, serviceKind } from "@/lib/protocols"
import { DRIVER_IDS, DRIVERS } from "@/lib/threads/automation-report"
import { ATTACK_STAGES, STAGE_LABELS } from "@/lib/threads/stages"
import { parseThreadFilter, parseThreadSort, parseThreadView } from "@/lib/threads/types"
import type { ServiceFile } from "@/lib/types"

const RANGES = [
  { value: "1h", label: "1 小时" },
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
  { value: "all", label: "全部" },
]
const VIEWS = [
  { value: "attackers", label: "攻击者" },
  { value: "sessions", label: "会话数" },
]
/** The percentages are REPORT_LEVELS, for sessions gideon has a view on. */
const CONFIDENCES = [
  { value: "medium", label: "至少中等置信度（50%）" },
  { value: "high", label: "高置信度（75% 起）" },
]

/**
 * Attackers ranked by interest, and with `ip` the thread of one of them. The URL holds the
 * whole state, so every view can be shared and back / forward work.
 */
function SessionsView() {
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  const params = useSearchParams()
  const q = useSearchQuery()
  const sp = useMemo(() => new URLSearchParams(params.toString()), [params])
  // The search box is ahead of the URL while that changes.
  const filter = { ...parseThreadFilter(sp), q: q || undefined }
  const view = parseThreadView(sp)
  const sort = parseThreadSort(sp, view)
  const { ip } = filter

  const href = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString())
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v)
      else next.delete(k)
    }
    return `/sessions?${next}`
  }
  const set = (patch: Record<string, string | null>) => router.replace(href(patch), { scroll: false })

  const { data: svc } = useApi<{ services: ServiceFile[] }>("/api/config/services")
  const { protocols, services } = useMemo(() => {
    const kinds = new Set<string>(BASE_PROTOCOLS)
    const names = new Set<string>()
    for (const { config } of svc?.services ?? []) {
      if (!config) continue
      kinds.add(serviceKind(config))
      if (config.description) names.add(config.description)
    }
    return { protocols: PROTOCOL_KINDS.filter((k) => kinds.has(k)), services: [...names].sort() }
  }, [svc])
  // A value from a link is offered too, also when no service has it.
  const options = (all: string, values: string[], active?: string) =>
    [{ value: "", label: t(all) }, ...(active && !values.includes(active) ? [active, ...values] : values).map((v) => ({ value: v, label: v }))]

  const filtered = !!(filter.protocol || filter.service || filter.stage || filter.upload || filter.canary || (!ip && (filter.from || filter.to || filter.driver || filter.confidence || filter.tactics || filter.techniques)))
  const toggle = (key: "upload" | "canary", label: string, Icon: typeof XIcon) => (
    <Button size="sm" variant={filter[key] ? "secondary" : "outline"} aria-pressed={filter[key]} onClick={() => set({ [key]: filter[key] ? null : "1" })}>
      <Icon /> {t(label)}
    </Button>
  )

  return (
    <>
      <PageHeader title={t("攻击会话")} description={t("每个来源 IP 从首次连接到上传文件的全过程")} />
      <div className="flex min-w-0 flex-col gap-3 p-4 md:p-6">
        <div className="flex flex-wrap items-center gap-2">
          {ip && (
            <Button size="sm" variant="outline" onClick={() => router.push(href({ ip: null, from: null, to: null }), { scroll: false })}>
              <ArrowLeftIcon /> {t("全部攻击者")}
            </Button>
          )}
          {!ip && <RangeTabs value={view} onChange={(v) => set({ view: v === "sessions" ? v : null, sort: null, dir: null })} options={VIEWS} />}
          <RangeTabs value={filter.range} onChange={(range) => set({ range, from: null, to: null })} options={RANGES} />
          <SimpleSelect value={filter.protocol ?? ""} onChange={(v) => set({ protocol: v })} options={options("全部协议", protocols, filter.protocol)} className="w-36" />
          <SimpleSelect value={filter.service ?? ""} onChange={(v) => set({ service: v })} options={options("全部服务", services, filter.service)} className="w-44" />
          {!ip && (
            <>
              <SimpleSelect
                value={filter.stage ?? ""}
                onChange={(v) => set({ stage: v })}
                options={[{ value: "", label: t("任意阶段") }, ...ATTACK_STAGES.slice(1).map((s) => ({ value: s, label: t("至少：{stage}", { stage: t(STAGE_LABELS[s]) }) }))]}
                className="w-48"
              />
              <SimpleSelect value={filter.driver ?? ""} onChange={(v) => set({ driver: v })} options={[{ value: "", label: t("任意操作者") }, ...DRIVER_IDS.map((d) => ({ value: d, label: t(DRIVERS[d]) }))]} className="w-52" />
              <SimpleSelect value={filter.confidence ?? ""} onChange={(v) => set({ confidence: v })} options={[{ value: "", label: t("任意置信度") }, ...CONFIDENCES.map(({ value, label }) => ({ value, label: t(label) }))]} className="w-52" />
              {toggle("upload", "有上传", FileUpIcon)}
              {toggle("canary", "用过诱饵令牌", KeyRoundIcon)}
            </>
          )}
          {filtered && (
            <Button variant="ghost" size="sm" onClick={() => set({ protocol: null, service: null, stage: null, driver: null, confidence: null, upload: null, canary: null, tactic: null, technique: null, ...(ip ? {} : { from: null, to: null }) })}>
              <XIcon /> {t("清除全部筛选")}
            </Button>
          )}
        </div>
        {!ip && <AttackFilter filter={filter} view={view} onChange={set} />}
        {ip ? (
          <ThreadView
            key={ip}
            filter={{ ...filter, ip, stage: undefined, driver: undefined, confidence: undefined, upload: false, canary: false, tactics: undefined, techniques: undefined }}
            onZoom={(z) => set({ from: z && String(z.from), to: z && String(z.to) })}
            off={<LokiOff />}
          />
        ) : (
          <RankedTable
            view={view}
            filter={filter}
            sort={sort}
            onSort={(s) => set({ sort: s.key, dir: s.dir })}
            hrefFor={(other) => href({ ip: other, view: null, sort: null, dir: null, from: null, to: null, stage: null, driver: null, confidence: null, upload: null, canary: null, tactic: null, technique: null })}
            summary={(page, off) =>
              off ? <LokiOff /> : (
                <div className="flex min-h-8 flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  {page && (view === "sessions" ? t("{n} 个会话", { n: page.total.toLocaleString(locale) }) : t("{n} 个攻击者", { n: page.total.toLocaleString(locale) }))}
                  {page?.source === "demo" && <Badge variant="secondary">{t("演示数据")}</Badge>}
                  <ScoreHelp />
                  <SophisticationHelp />
                  <span role="note" className="text-xs">{t("操作者和熟练程度是用于排序的启发式判断：不是证据，也不能用于封锁。")}</span>
                </div>
              )
            }
          />
        )}
      </div>
    </>
  )
}

export default function SessionsPage() {
  return (
    <DrillProvider>
      <Suspense>
        <SessionsView />
      </Suspense>
    </DrillProvider>
  )
}
