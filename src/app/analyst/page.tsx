"use client"

import { useMemo, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react"
import { RiskBadge, StaticScore } from "@/components/analysis"
import { ShortHash } from "@/components/artifacts"
import { AttackChips } from "@/components/attack"
import { AskAnalyst } from "@/components/drill/ask-analyst"
import { DrillProvider, useDrill } from "@/components/drill/drill"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { PageHeader } from "@/components/page-header"
import { Printable } from "@/components/printable"
import { RangeTabs } from "@/components/range-tabs"
import { useSearchQuery } from "@/components/search"
import { SortHeader } from "@/components/sortable"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useLocale, useT } from "@/components/i18n"
import { analysisOf } from "@/lib/analysis"
import { ANALYSIS_DEFAULT_SORT, ANALYSIS_KINDS, ANALYSIS_SORT_TYPES, analysisKind, analysisSubject, type AnalysisSortKey } from "@/lib/analysis-list"
import { useApi } from "@/lib/fetcher"
import { relTime } from "@/lib/format"
import { eventItem, seenIn, valueItem } from "@/lib/notebook/items"
import { nextSort, type Sort } from "@/lib/sort"
import { staticScore } from "@/lib/static-analysis"
import type { GideonEvent } from "@/lib/types"

interface AnalysesResponse {
  source: "log" | "demo"
  total: number // -1 on pages after the first
  items: GideonEvent[]
  nextCursor: string | null
  sortWindow?: number
}

const RANGES = [
  { value: "1h", label: "1 小时" },
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
  { value: "all", label: "全部" },
]
const KINDS = [{ value: "", label: "全部" }, ...Object.entries(ANALYSIS_KINDS).map(([value, k]) => ({ value, label: k.label as string }))]
const COLUMNS = 8
const PAGE_SIZE = 50

/**
 * Everything the analyst wrote, and a box for general questions. The texts come from a
 * model that read attacker input: escaped text only, no links.
 */
function AnalystView() {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const q = useSearchQuery()
  const dt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }), [locale])
  const [range, setRange] = useState("7d")
  const [kind, setKind] = useState("")
  const [sort, setSort] = useState<Sort>(ANALYSIS_DEFAULT_SORT)
  // cursors[i] loads page i (page 0 has none); any change of view returns to the first page.
  const [cursors, setCursors] = useState<string[]>([""])
  const page = cursors.length - 1
  const [seenQ, setSeenQ] = useState(q)
  if (q !== seenQ) {
    setSeenQ(q)
    setCursors([""])
  }

  const params = new URLSearchParams({
    range, sort: sort.key, dir: sort.dir, cursor: cursors[page], pageSize: String(PAGE_SIZE), ...(kind ? { kind } : {}), ...(q ? { q } : {}),
  })
  const { data, error, loading, reload } = useApi<AnalysesResponse>(`/api/analyses?${params}`, page === 0 ? 15_000 : 0)
  // Only the first page has the totals; later pages keep them.
  const [totals, setTotals] = useState<{ total: number; window: number | null }>({ total: 0, window: null })
  if (data && data.total >= 0 && (data.total !== totals.total || (data.sortWindow ?? null) !== totals.window)) {
    setTotals({ total: data.total, window: data.sortWindow ?? null })
  }

  const view = (set: (v: string) => void) => (v: string) => {
    set(v)
    setCursors([""])
  }
  const onSort = (key: string) => {
    if (!Object.hasOwn(ANALYSIS_SORT_TYPES, key)) return
    setSort(nextSort(sort, key, ANALYSIS_SORT_TYPES[key as AnalysisSortKey]))
    setCursors([""])
  }
  const head = (key: AnalysisSortKey, label: string, className?: string) => (
    <SortHeader column={key} sort={sort} onSort={onSort} className={className}>
      {t(label)}
    </SortHeader>
  )

  return (
    <>
      <PageHeader title={t("分析员")} description={data ? t("共 {n} 条分析", { n: totals.total.toLocaleString(locale) }) : t("加载中…")}>
        {data?.source === "demo" && <Badge variant="secondary">{t("演示数据")}</Badge>}
        <Button variant="outline" size="icon" onClick={reload} aria-label={t("刷新")}>
          <RefreshCwIcon className={loading ? "animate-spin" : ""} />
        </Button>
      </PageHeader>

      <div className="grid items-start gap-4 p-4 md:p-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <RangeTabs value={range} onChange={view(setRange)} options={RANGES} />
            <RangeTabs value={kind} onChange={view(setKind)} options={KINDS} />
          </div>
          {error && <p className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
          <div className="overflow-hidden rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  {head("time", "时间", "w-28")}
                  {head("kind", "类型", "hidden w-28 sm:table-cell")}
                  {head("risk", "风险", "w-28")}
                  {head("score", "静态评分", "hidden w-32 sm:table-cell")}
                  {head("summary", "摘要")}
                  {head("intent", "意图", "hidden lg:table-cell")}
                  <TableHead className="hidden lg:table-cell">{t("ATT&CK 技术")}</TableHead>
                  {head("source", "来源", "hidden w-40 md:table-cell")}
                </TableRow>
              </TableHeader>
              <TableBody>
                {!data &&
                  !error &&
                  Array.from({ length: 8 }, (_, i) => (
                    <TableRow key={`sk-${i}`}>
                      <TableCell colSpan={COLUMNS}>
                        <Skeleton className="h-5" />
                      </TableCell>
                    </TableRow>
                  ))}
                {data?.items.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={COLUMNS} className="h-24 text-center text-muted-foreground">
                      {t("没有分析。在核心配置中启用分析员后，gideon 会记录分析结果")}
                    </TableCell>
                  </TableRow>
                )}
                {data?.items.map((e, i) => {
                  const a = analysisOf(e)
                  const score = staticScore(e)
                  const k = analysisKind(e)
                  const { ip, sha256 } = analysisSubject(e)
                  return (
                    <TableRow key={`${e.ID}-${sha256}-${e.DateTime}-${i}`} className="cursor-pointer" onClick={() => drill.openEvent(e)}>
                      <TableCell className="text-xs tabular-nums text-muted-foreground" title={dt.format(new Date(e.DateTime))}>
                        <span className="inline-flex items-center gap-1">
                          {relTime(e.DateTime, locale)} <ItemActions item={eventItem(e)} />
                        </span>
                      </TableCell>
                      <TableCell className="hidden text-xs sm:table-cell">{k ? t(ANALYSIS_KINDS[k].label) : "–"}</TableCell>
                      <TableCell>{a?.risk ? <RiskBadge risk={a.risk} /> : a && !a.ok && !a.rulesOnly ? <Badge variant="outline">{t("不可用")}</Badge> : "–"}</TableCell>
                      <TableCell className="hidden sm:table-cell">{score !== null ? <StaticScore score={score} /> : "–"}</TableCell>
                      <TableCell className="min-w-48 whitespace-normal">
                        {/* A button, so the row can be opened from the keyboard too. */}
                        <button type="button" className="line-clamp-2 text-left text-sm break-words">
                          <Printable text={a?.summary || (a?.rulesOnly ? t("仅按规则分析，未使用语言模型") : a && !a.ok ? t("模型分析不可用") : "–")} />
                        </button>
                      </TableCell>
                      <TableCell className="hidden max-w-64 whitespace-normal lg:table-cell">
                        <span className="line-clamp-2 text-xs break-words text-muted-foreground">
                          <Printable text={a?.intent || "–"} />
                        </span>
                      </TableCell>
                      <TableCell className="hidden min-w-32 whitespace-normal lg:table-cell">{a && a.techniques.length > 0 ? <AttackChips ids={a.techniques} max={2} /> : "–"}</TableCell>
                      <TableCell className="hidden font-mono text-xs md:table-cell">
                        {ip ? (
                          <button
                            type="button"
                            className="hover:text-chart-1 hover:underline"
                            onClick={(ev) => {
                              ev.stopPropagation()
                              drill.openIp(ip)
                            }}
                          >
                            <Printable text={ip} />
                          </button>
                        ) : sha256 ? (
                          <ShortHash value={sha256} event={e} />
                        ) : (
                          "–"
                        )}
                        {ip && <AddToInvestigation item={valueItem("ip", ip, seenIn(e))} className="ml-1" />}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>

          <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
            {totals.window !== null && (
              <span className="mr-auto text-xs">{t("排序仅覆盖最新的 {n} 条匹配事件", { n: totals.window.toLocaleString(locale) })}</span>
            )}
            {t("第 {page} / {pages} 页", {
              page: page + 1,
              pages: Math.max(1, Math.ceil(Math.min(totals.total, totals.window ?? totals.total) / PAGE_SIZE)).toLocaleString(locale),
            })}
            <Button variant="outline" size="icon-sm" disabled={page === 0} onClick={() => setCursors((c) => c.slice(0, -1))} aria-label={t("上一页")}>
              <ChevronLeftIcon />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              disabled={!data?.nextCursor || loading}
              onClick={() => data?.nextCursor && setCursors((c) => [...c, data.nextCursor!])}
              aria-label={t("下一页")}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        </div>

        {/* Beside the list, or above it where there is no room. */}
        <div className="rounded-xl border bg-card empty:hidden max-xl:order-first">
          <AskAnalyst offNote={t("提问未启用。请在服务端设置 GIDEON_ANALYST_URL 和 GIDEON_ANALYST_TOKEN")} />
        </div>
      </div>
    </>
  )
}

export default function AnalystPage() {
  return (
    <DrillProvider>
      <AnalystView />
    </DrillProvider>
  )
}
