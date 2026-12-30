"use client"

import { Suspense, useEffect, useMemo, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { ArrowUpIcon, ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon, XIcon } from "lucide-react"
import { EnrichmentLine } from "@/components/analysis"
import { BaitBadge } from "@/components/bait-badge"
import { CanaryBadge } from "@/components/canary-event"
import { GateBadge } from "@/components/gate-event"
import { TrailBadge } from "@/components/trail-event"
import { DrillProvider, useDrill } from "@/components/drill/drill"
import { enrichmentOf, enrichmentSummary } from "@/lib/analysis"
import { useLive, useLiveEvents } from "@/components/live"
import { liveViewMatcher } from "@/lib/live"
import { ReplayIcon } from "@/components/drill/replay-icon"
import { SortHeader } from "@/components/sortable"
import { EVENT_DEFAULT_SORT, EVENT_SORT_TYPES, eventSummary, eventsPageSearch, parseEventSort, sortParams, type EventSortKey } from "@/lib/event-sort"
import { nextSort, sameSort, type Sort } from "@/lib/sort"
import { Printable } from "@/components/printable"
import { printable } from "@/lib/printable"
import { formatBytes } from "@/lib/turns"
import { EventsHistogram, type Histogram } from "@/components/events-histogram"
import { PageHeader } from "@/components/page-header"
import { ProtocolBadge } from "@/components/protocol-badge"
import { RangeTabs } from "@/components/range-tabs"
import { SimpleSelect } from "@/components/simple-select"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { eventItem, seenIn, valueItem } from "@/lib/notebook/items"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table"
import { useLocale, useT } from "@/components/i18n"
import { useApi } from "@/lib/fetcher"
import { KnownLine, useKnown } from "@/components/opencti"
import { PulseCount, usePulses } from "@/components/otx"
import type { WithKnown } from "@/lib/opencti"
import type { WithPulses } from "@/lib/otx"
import { useSearchQuery } from "@/components/search"
import { FIELD_FILTER_KEYS, FIELD_FILTERS, GEO_FILTERS, type FieldFilterKey, type GeoFilterKey } from "@/lib/filters"
import { relTime } from "@/lib/format"
import { BASE_PROTOCOLS, kindOf, PROTOCOL_KINDS, protocolColor, serviceKind } from "@/lib/protocols"
import { useShown } from "@/lib/shown"
import type { GideonEvent, ServiceFile } from "@/lib/types"

interface EventsResponse extends WithPulses, WithKnown {
  source: "log" | "demo"
  total: number // -1 on pages after the first
  items: GideonEvent[]
  nextCursor: string | null
  histogram?: Histogram
  /** Conversation turns per session ID on this page. */
  turns?: Record<string, number>
  /** Bytes per row, in item order: the row's session total, or the event's own outside a session. */
  bytes?: (number | null)[]
  /** gideon's raw `Enrichment` per source IP on this page. */
  enrichment?: Record<string, unknown>
  /** A sort that covered only this many newest matches (log store with more than that). */
  sortWindow?: number
  /** The service as events name it, when the filter has its file name. */
  serviceName?: string
}

/** Input + response bytes, human-readable, exact count in the tooltip; "–" when nothing was measured. */
function BytesCell({ bytes, session }: { bytes: number | null | undefined; session: boolean }) {
  const t = useT()
  const locale = useLocale()
  const shown = formatBytes(bytes)
  const exact = shown ? (bytes as number).toLocaleString(locale) : ""
  return (
    <TableCell
      className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:table-cell"
      title={shown ? (session ? t("本会话共 {n} 字节", { n: exact }) : t("{n} 字节", { n: exact })) : undefined}
    >
      {shown || "–"}
    </TableCell>
  )
}

const STATUSES = ["all", "Start", "Interaction", "End", "Stateless"].map((v) => ({ value: v, label: v === "all" ? "全部状态" : v }))
const RANGES = [
  { value: "1h", label: "1 小时" },
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
  { value: "all", label: "全部" },
]
/** Chips for exact-match filters coming from drill-down links. */
const CHIP_KEYS = [...FIELD_FILTER_KEYS, "country", "asn", "from", "to"] as const
type ChipKey = (typeof CHIP_KEYS)[number]
const chipLabel = (k: ChipKey) =>
  k === "from" ? "开始时间" : k === "to" ? "结束时间" : k in FIELD_FILTERS ? FIELD_FILTERS[k as FieldFilterKey].label : GEO_FILTERS[k as GeoFilterKey].label

/** The single most informative field for the "详情" column. */
const summary = eventSummary

/** The page's own filters; the free-text search is the global one from the header. */
interface Filters {
  protocol: string
  status: string
  range: string
  chips: Partial<Record<ChipKey, string>>
  /** Column sort (sort= / dir= in the URL); null is the default, newest first. */
  sort: Sort | null
}

function filtersFrom(params: URLSearchParams): Filters {
  const chips: Filters["chips"] = {}
  for (const k of CHIP_KEYS) {
    const v = params.get(k)
    if (v) chips[k] = v
  }
  return {
    protocol: params.get("protocol")?.toUpperCase() || "all",
    status: params.get("status") ?? "all",
    range: params.get("range") ?? "7d",
    chips,
    sort: parseEventSort(params),
  }
}

function ChipValue({ value }: { value: string }) {
  const text = useShown(value) ?? "…"
  return <span className="truncate font-mono" title={text}>{text}</span>
}

/** The query string this page last wrote to the URL itself (vs. a link from elsewhere). */
let lastWritten = ""

function EventsView() {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const router = useRouter()
  const pathname = usePathname()
  const dt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }), [locale])
  const tr = (opts: { value: string; label: string }[]) => opts.map((o) => ({ ...o, label: t(o.label) }))
  const params = useSearchParams()
  const [f, setF] = useState(() => filtersFrom(params))
  const { protocol, status, range, chips, sort } = f
  const q = useSearchQuery()
  // Protocol options: the base protocols plus the LLM-backed kinds (SSH-LLM, …) the configured services define.
  const { data: svc } = useApi<{ services: ServiceFile[] }>("/api/config/services")
  const protocolOptions = useMemo(() => {
    const kinds = new Set<string>(BASE_PROTOCOLS)
    for (const s of svc?.services ?? []) if (s.config) kinds.add(serviceKind(s.config))
    if (protocol !== "all") kinds.add(protocol)
    const ordered = PROTOCOL_KINDS.filter((k) => kinds.has(k))
    return [{ value: "all", label: t("全部协议") }, ...ordered.map((k) => ({ value: k, label: k }))]
  }, [svc, protocol, t])
  // cursors[i] is the cursor that loads page i (page 0 has none).
  const [cursors, setCursors] = useState<string[]>([""])
  const page = cursors.length - 1
  // A new search returns to the first page.
  const [seenQ, setSeenQ] = useState(q)
  if (q !== seenQ) {
    setSeenQ(q)
    setCursors([""])
  }

  // A link to /events from elsewhere (e.g. a drill-down) replaces the filters.
  const paramStr = params.toString()
  const [seenParams, setSeenParams] = useState(paramStr)
  if (paramStr !== seenParams) {
    setSeenParams(paramStr)
    if (paramStr !== lastWritten) {
      setF(filtersFrom(params))
      setCursors([""])
    }
  }

  // Any filter change returns to the first page.
  const update = (patch: Partial<Filters>) => {
    setF((cur) => ({ ...cur, ...patch }))
    setCursors([""])
  }
  const filter = (k: "protocol" | "status" | "range") => (v: string) => update({ [k]: v })
  const removeChip = (k: ChipKey) => {
    const next = { ...chips }
    delete next[k]
    update({ chips: next })
  }
  const clearAll = () => update({ protocol: "all", status: "all", chips: {} })
  // A header click sorts the whole filtered set on the server, from the first page.
  const activeSort = sort ?? EVENT_DEFAULT_SORT
  const onSort = (key: string) => {
    if (!Object.hasOwn(EVENT_SORT_TYPES, key)) return
    const next = nextSort(activeSort, key, EVENT_SORT_TYPES[key as EventSortKey])
    update({ sort: sameSort(next, EVENT_DEFAULT_SORT) ? null : next })
  }
  const head = (key: EventSortKey, label: string, className?: string, align?: "right") => (
    <SortHeader column={key} sort={activeSort} onSort={onSort} className={className} align={align}>
      {t(label)}
    </SortHeader>
  )

  // This page's own filters and sort (the search is the header's, see below).
  const query = useMemo(() => {
    const p: Record<string, string> = { range }
    if (protocol !== "all") p.protocol = protocol
    if (status !== "all") p.status = status
    for (const [k, v] of Object.entries(chips)) if (v) p[k] = v
    return { ...p, ...sortParams(sort) }
  }, [protocol, status, range, chips, sort])

  // Keep the URL in step with the filters so views can be shared and bookmarked. The URL's
  // `q` belongs to the global search (SearchSync): it is kept as it is, never written from
  // memory, so back/forward to a URL without one can clear the search.
  const queryString = new URLSearchParams(query).toString()
  useEffect(() => {
    const current = new URLSearchParams(window.location.search).toString()
    const nextStr = eventsPageSearch(Object.fromEntries(new URLSearchParams(queryString)), current)
    if (nextStr !== current) {
      lastWritten = nextStr
      router.replace(`${pathname}?${nextStr}`, { scroll: false })
    }
  }, [queryString, pathname, router])

  // withStats: per-session turns (replay badge) and bytes (Bytes column), which only this table shows.
  const url = `/api/events?${new URLSearchParams({ ...query, ...(q ? { q } : {}), cursor: cursors[page], pageSize: "50", withStats: "1" })}`
  // Only the first page live-refreshes; later pages would shift under the reader. While live
  // events stream, nothing shifts: new matches are counted and merged in on request instead.
  const live = useLive()
  const { data, error, loading, reload } = useApi<EventsResponse>(url, page === 0 && !live ? 15_000 : 0)
  const pulses = usePulses(data?.otx)
  const known = useKnown(data?.opencti)
  // Live events that match this view (search, filters) since the table last loaded.
  const [unseen, setUnseen] = useState<{ data: unknown; n: number }>({ data, n: 0 })
  if (unseen.data !== data) setUnseen({ data, n: 0 })
  const serviceName = query.service ? data?.serviceName : undefined
  const matchesView = useMemo(() => liveViewMatcher(serviceName ? { ...query, service: serviceName } : query), [query, serviceName])
  useLiveEvents((e) => {
    if (matchesView(e)) setUnseen((u) => ({ ...u, n: u.n + 1 }))
  })
  // Reloading the first page merges them in, in the table's own sort order.
  const showUnseen = () => (page === 0 ? reload() : setCursors([""]))
  // Later pages report total=-1; keep the first page's count (state adjusted during render).
  const [total, setTotal] = useState(0)
  if (data && data.total >= 0 && data.total !== total) setTotal(data.total)
  // Likewise the histogram, which only comes with the first page.
  const [hist, setHist] = useState<Histogram | null>(null)
  if (data && data.total >= 0 && (data.histogram ?? null) !== hist) setHist(data.histogram ?? null)
  // And how much of the result a sort covered (only ever less than all with the log store).
  const [sortWindow, setSortWindow] = useState<number | null>(null)
  if (data && data.total >= 0 && (data.sortWindow ?? null) !== sortWindow) setSortWindow(data.sortWindow ?? null)
  const pickSlice = (from: number, to: number) => update({ range: "all", chips: { ...chips, from: String(from), to: String(to) } })

  const activeChips = Object.entries(chips).filter(([, v]) => v) as [ChipKey, string][]
  const filtered = activeChips.length > 0 || protocol !== "all" || status !== "all"

  return (
    <>
      <PageHeader
        title={t("事件日志")}
        description={data ? t("共 {n} 条匹配事件", { n: total.toLocaleString(locale) }) : t("加载中…")}
      >
        {data?.source === "demo" && <Badge variant="secondary">{t("演示数据")}</Badge>}
        <Button variant="outline" size="icon" onClick={reload} aria-label={t("刷新")}>
          <RefreshCwIcon className={loading ? "animate-spin" : ""} />
        </Button>
      </PageHeader>

      <div className="flex flex-col gap-3 p-4 md:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <RangeTabs value={range} onChange={filter("range")} options={RANGES} />
          <SimpleSelect value={protocol} onChange={filter("protocol")} options={protocolOptions} className="w-36" />
          <SimpleSelect value={status} onChange={filter("status")} options={tr(STATUSES)} className="w-36" />
        </div>

        {filtered && (
          <div className="flex flex-wrap items-center gap-1.5">
            {activeChips.map(([k, v]) => (
              <span key={k} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border bg-muted/40 pr-1 pl-2.5 text-xs">
                <span className="text-muted-foreground">{t(chipLabel(k))}</span>
                {k === "from" || k === "to" ? <span className="truncate font-mono">{dt.format(new Date(Number(v)))}</span> : <ChipValue value={v} />}
                <button type="button" onClick={() => removeChip(k)} className="rounded-full p-0.5 hover:bg-muted" aria-label={t("移除筛选")}>
                  <XIcon className="size-3" />
                </button>
              </span>
            ))}
            <Button variant="ghost" size="xs" onClick={clearAll}>
              {t("清除全部筛选")}
            </Button>
          </div>
        )}

        {error && <p className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
        {hist && hist.counts.length > 1 && <EventsHistogram hist={hist} onPick={pickSlice} />}
        <div aria-live="polite" className="empty:hidden">
          {unseen.n > 0 && (
            <button
              type="button"
              onClick={showUnseen}
              disabled={loading}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-chart-3/40 bg-chart-3/10 px-3 py-1.5 text-xs font-medium transition-colors hover:bg-chart-3/20 disabled:opacity-60"
            >
              <ArrowUpIcon className="size-3.5" />
              {t("{n} 条新事件，点击显示", { n: unseen.n.toLocaleString(locale) })}
            </button>
          )}
        </div>
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                {head("time", "时间", "w-28")}
                {head("protocol", "协议", "hidden w-24 sm:table-cell")}
                {head("source", "来源", "w-36")}
                {head("status", "状态", "hidden w-28 md:table-cell")}
                {head("bytes", "字节", "hidden w-20 md:table-cell", "right")}
                {head("details", "详情")}
                {head("service", "服务", "hidden w-48 xl:table-cell")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data &&
                Array.from({ length: 12 }, (_, i) => (
                  <TableRow key={`sk-${i}`}>
                    <TableCell colSpan={7}>
                      <Skeleton className="h-5" />
                    </TableCell>
                  </TableRow>
                ))}
              {data?.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                    {t("没有匹配的事件")}
                  </TableCell>
                </TableRow>
              )}
              {data?.items.map((e, i) => {
                const inSession = e.Status === "Start" || e.Status === "Interaction" || e.Status === "End"
                const enrichment = enrichmentOf({ Enrichment: data.enrichment?.[e.SourceIp] })
                return (
                  <TableRow key={`${e.ID}-${e.DateTime}-${i}`} className="group cursor-pointer" onClick={() => drill.openEvent(e)}>
                    <TableCell className="relative text-xs tabular-nums text-muted-foreground" title={dt.format(new Date(e.DateTime))}>
                      <span className="absolute inset-y-1 left-0 w-0.5 rounded-full" style={{ background: protocolColor(kindOf(e)) }} aria-hidden />
                      {relTime(e.DateTime, locale)}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{kindOf(e) ? <ProtocolBadge protocol={kindOf(e)} /> : "–"}</TableCell>
                    <TableCell className="font-mono text-xs" title={enrichment ? printable(enrichmentSummary(enrichment)) : undefined}>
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
                      {pulses(e.SourceIp) && <span className="block"><PulseCount pulses={pulses(e.SourceIp)} /></span>}
                      {known(e.SourceIp) && <span className="block"><KnownLine known={known(e.SourceIp)} /></span>}
                      {enrichment && <EnrichmentLine enrichment={enrichment} />}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      {inSession && e.ID ? (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation()
                            drill.openSession(e.ID)
                          }}
                          title={t("会话回放")}
                        >
                          <Badge variant="outline" className="gap-1 text-[11px] hover:bg-muted">
                            <ReplayIcon turns={data.turns?.[e.ID]} />
                            {e.Status}
                          </Badge>
                        </button>
                      ) : (
                        <Badge variant="outline" className="text-[11px]">{e.Status}</Badge>
                      )}
                    </TableCell>
                    <BytesCell bytes={data.bytes?.[i]} session={inSession && !!e.ID} />
                    <TableCell className="max-w-0 truncate font-mono text-xs" title={printable(summary(e, t))}>
                      <span className="flex items-center gap-2">
                        <span className="truncate"><Printable text={summary(e, t)} /></span>
                        <BaitBadge event={e} />
                        <CanaryBadge event={e} />
                        <GateBadge event={e} compact />
                        <TrailBadge event={e} compact />
                        <ItemActions item={eventItem(e)} className="ml-auto" />
                      </span>
                    </TableCell>
                    <TableCell className="hidden max-w-0 truncate text-xs text-muted-foreground xl:table-cell">{e.Description}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>

        <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
          {sortWindow !== null && (
            <span className="mr-auto text-xs">{t("排序仅覆盖最新的 {n} 条匹配事件", { n: sortWindow.toLocaleString(locale) })}</span>
          )}
          {t("第 {page} / {pages} 页", { page: page + 1, pages: Math.max(1, Math.ceil(Math.min(total, sortWindow ?? total) / 50)).toLocaleString(locale) })}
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

export default function EventsPage() {
  return (
    <DrillProvider>
      <Suspense>
        <EventsView />
      </Suspense>
    </DrillProvider>
  )
}
