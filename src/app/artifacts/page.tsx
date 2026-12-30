"use client"

import { Suspense, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react"
import { StaticScore } from "@/components/analysis"
import { ArtifactFlags, ShortHash } from "@/components/artifacts"
import { DrillProvider, useDrill } from "@/components/drill/drill"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { KnownLine, useKnown } from "@/components/opencti"
import { PageHeader } from "@/components/page-header"
import { Printable } from "@/components/printable"
import { ProtocolBadge } from "@/components/protocol-badge"
import { RangeTabs } from "@/components/range-tabs"
import { useSearchQuery } from "@/components/search"
import { SortHeader } from "@/components/sortable"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { UploadSample } from "@/components/upload-sample"
import { useLocale, useT } from "@/components/i18n"
import { ARTIFACT_DEFAULT_SORT, ARTIFACT_SORT_TYPES, artifactOf, artifactSize, type ArtifactSortKey } from "@/lib/artifacts"
import { useApi } from "@/lib/fetcher"
import { relTime } from "@/lib/format"
import { eventItem, seenIn, valueItem } from "@/lib/notebook/items"
import type { WithKnown } from "@/lib/opencti"
import { kindOf, protocolColor } from "@/lib/protocols"
import { nextSort, type Sort } from "@/lib/sort"
import type { GideonEvent } from "@/lib/types"

interface ArtifactsResponse extends WithKnown {
  source: "log" | "demo"
  total: number // -1 on pages after the first
  items: GideonEvent[]
  nextCursor: string | null
  sortWindow?: number
  /** Static risk score per file hash, where one is known. */
  scores?: Record<string, number>
}

const RANGES = [
  { value: "1h", label: "1 小时" },
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
  { value: "all", label: "全部" },
]
const COLUMNS = 10
const PAGE_SIZE = 50

/** Files captured from HTTP requests, uploads and sessions. */
function ArtifactsView() {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const q = useSearchQuery()
  const dt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }), [locale])
  // A link can bring its own range, e.g. for a file from an older thread.
  const linked = useSearchParams().get("range")
  const [range, setRange] = useState(RANGES.some((r) => r.value === linked) ? linked! : "7d")
  const [sort, setSort] = useState<Sort>(ARTIFACT_DEFAULT_SORT)
  // cursors[i] loads page i (page 0 has none); any change of view returns to the first page.
  const [cursors, setCursors] = useState<string[]>([""])
  const page = cursors.length - 1
  const [seenQ, setSeenQ] = useState(q)
  if (q !== seenQ) {
    setSeenQ(q)
    setCursors([""])
  }

  const params = new URLSearchParams({ range, sort: sort.key, dir: sort.dir, cursor: cursors[page], pageSize: String(PAGE_SIZE), ...(q ? { q } : {}) })
  const { data, error, loading, reload } = useApi<ArtifactsResponse>(`/api/artifacts?${params}`, page === 0 ? 15_000 : 0)
  // Only the first page has the totals; later pages keep them.
  const [totals, setTotals] = useState<{ total: number; window: number | null }>({ total: 0, window: null })
  if (data && data.total >= 0 && (data.total !== totals.total || (data.sortWindow ?? null) !== totals.window)) {
    setTotals({ total: data.total, window: data.sortWindow ?? null })
  }

  const known = useKnown(data?.opencti)
  // The column only shows when gideon rates files at all.
  const scores = data?.scores ?? {}
  const hasScores = Object.keys(scores).length > 0

  const onSort = (key: string) => {
    if (!Object.hasOwn(ARTIFACT_SORT_TYPES, key)) return
    setSort(nextSort(sort, key, ARTIFACT_SORT_TYPES[key as ArtifactSortKey]))
    setCursors([""])
  }
  const head = (key: ArtifactSortKey, label: string, className?: string, align?: "right") => (
    <SortHeader column={key} sort={sort} onSort={onSort} className={className} align={align}>
      {t(label)}
    </SortHeader>
  )

  return (
    <>
      <PageHeader title={t("捕获文件")} description={data ? t("共 {n} 个捕获文件", { n: totals.total.toLocaleString(locale) }) : t("加载中…")}>
        {data?.source === "demo" && <Badge variant="secondary">{t("演示数据")}</Badge>}
        <UploadSample onUploaded={reload} />
        <Button variant="outline" size="icon" onClick={reload} aria-label={t("刷新")}>
          <RefreshCwIcon className={loading ? "animate-spin" : ""} />
        </Button>
      </PageHeader>

      <div className="flex flex-col gap-3 p-4 md:p-6">
        <div>
          <RangeTabs
            value={range}
            onChange={(v) => {
              setRange(v)
              setCursors([""])
            }}
            options={RANGES}
          />
        </div>
        {error && <p className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                {head("time", "时间", "w-28")}
                {head("protocol", "协议", "hidden w-24 sm:table-cell")}
                {head("ip", "来源 IP", "w-36")}
                {head("origin", "捕获方式", "hidden md:table-cell")}
                {head("mime", "文件类型", "hidden sm:table-cell")}
                {head("size", "大小", undefined, "right")}
                {head("sha256", "SHA256")}
                {hasScores && <TableHead className="hidden md:table-cell">{t("静态评分")}</TableHead>}
                <TableHead className="hidden lg:table-cell">{t("状态")}</TableHead>
                {head("service", "服务", "hidden xl:table-cell")}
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
                    {t("没有捕获文件")}
                  </TableCell>
                </TableRow>
              )}
              {data?.items.map((e, i) => {
                const a = artifactOf(e)
                return (
                  <TableRow key={`${e.ID}-${a?.sha256}-${i}`} className="cursor-pointer" onClick={() => drill.openEvent(e)}>
                    <TableCell className="relative text-xs tabular-nums text-muted-foreground" title={dt.format(new Date(e.DateTime))}>
                      <span className="absolute inset-y-1 left-0 w-0.5 rounded-full" style={{ background: protocolColor(kindOf(e)) }} aria-hidden />
                      <span className="inline-flex items-center gap-1">
                        {relTime(e.DateTime, locale)} <ItemActions item={eventItem(e)} />
                      </span>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{kindOf(e) ? <ProtocolBadge protocol={kindOf(e)} /> : "–"}</TableCell>
                    <TableCell className="font-mono text-xs">
                      {/* Neither is known for an operator's upload. */}
                      {e.SourceIp ? (
                        <button
                          type="button"
                          className="hover:text-chart-1 hover:underline"
                          onClick={(ev) => {
                            ev.stopPropagation()
                            drill.openIp(e.SourceIp)
                          }}
                        >
                          {e.SourceIp}
                        </button>
                      ) : (
                        "–"
                      )}
                      <AddToInvestigation item={valueItem("ip", e.SourceIp, seenIn(e))} className="ml-1" />
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs md:table-cell"><Printable text={a?.source || "–"} /></TableCell>
                    <TableCell className="hidden max-w-48 truncate font-mono text-xs sm:table-cell"><Printable text={a?.mimeType || "–"} /></TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">{(a && artifactSize(a.size)) || "–"}</TableCell>
                    <TableCell>
                      {a ? <ShortHash value={a.sha256} event={e} /> : "–"}
                      {a && known(a.sha256) && <span className="block"><KnownLine known={known(a.sha256)} /></span>}
                    </TableCell>
                    {hasScores && <TableCell className="hidden md:table-cell">{a && Object.hasOwn(scores, a.sha256) ? <StaticScore score={scores[a.sha256]} /> : "–"}</TableCell>}
                    <TableCell className="hidden lg:table-cell">
                      <div className="flex gap-1">{a && <ArtifactFlags artifact={a} />}</div>
                    </TableCell>
                    <TableCell className="hidden max-w-48 truncate text-xs text-muted-foreground xl:table-cell">
                      <Printable text={e.Description} />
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
    </>
  )
}

export default function ArtifactsPage() {
  return (
    <DrillProvider>
      <Suspense>
        <ArtifactsView />
      </Suspense>
    </DrillProvider>
  )
}
