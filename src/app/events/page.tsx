"use client"

import { Suspense, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon, SearchIcon } from "lucide-react"
import { PageHeader } from "@/components/page-header"
import { ProtocolBadge } from "@/components/protocol-badge"
import { SimpleSelect } from "@/components/simple-select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useLocale, useT } from "@/components/i18n"
import { useApi } from "@/lib/fetcher"
import type { GideonEvent } from "@/lib/types"

interface EventsResponse {
  source: "log" | "demo"
  total: number // -1 on pages after the first
  items: GideonEvent[]
  nextCursor: string | null
}

/** Debounce so typing in the search box doesn't fire a Loki query per keystroke. */
function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

const PROTOCOLS = ["all", "HTTP", "SSH", "TCP", "MCP", "TELNET"].map((v) => ({ value: v, label: v === "all" ? "全部协议" : v }))
const STATUSES = ["all", "Start", "Interaction", "End", "Stateless"].map((v) => ({ value: v, label: v === "all" ? "全部状态" : v }))
const RANGES = [
  { value: "1h", label: "1 小时" },
  { value: "24h", label: "24 小时" },
  { value: "7d", label: "7 天" },
  { value: "30d", label: "30 天" },
  { value: "all", label: "全部" },
]

/** The single most informative field for the "详情" column. */
function summary(e: GideonEvent) {
  if (e.Protocol === "HTTP") return `${e.HTTPMethod} ${e.RequestURI}`
  if (e.Command) return `$ ${e.Command}`
  if (e.User || e.Password) return `${e.User} / ${e.Password}`
  return e.Msg
}

function EventsView() {
  const t = useT()
  const locale = useLocale()
  const dt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }), [locale])
  const tr = (opts: { value: string; label: string }[]) => opts.map((o) => ({ ...o, label: t(o.label) }))
  const params = useSearchParams()
  const [q, setQ] = useState(params.get("q") ?? "")
  const [protocol, setProtocol] = useState(params.get("protocol") ?? "all")
  const [status, setStatus] = useState("all")
  const [range, setRange] = useState(params.get("range") ?? "7d")
  // cursors[i] is the cursor that loads page i (page 0 has none).
  const [cursors, setCursors] = useState<string[]>([""])
  const page = cursors.length - 1
  const [selected, setSelected] = useState<GideonEvent | null>(null)
  const dq = useDebounced(q)
  // Any filter change returns to the first page.
  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v)
    setCursors([""])
  }

  const url = `/api/events?${new URLSearchParams({ q: dq, protocol, status, range, cursor: cursors[page], pageSize: "50" })}`
  // Only the first page live-refreshes; later pages would shift under the reader.
  const { data, error, loading, reload } = useApi<EventsResponse>(url, page === 0 ? 15_000 : 0)
  // Later pages report total=-1; keep the first page's count (state adjusted during render).
  const [total, setTotal] = useState(0)
  if (data && data.total >= 0 && data.total !== total) setTotal(data.total)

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

      <div className="flex flex-col gap-4 p-4 md:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <SearchIcon className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => filter(setQ)(e.target.value)}
              placeholder={t("搜索 IP、用户名、密码、命令、URI、UA…")}
              className="pl-8"
            />
          </div>
          <SimpleSelect value={range} onChange={filter(setRange)} options={tr(RANGES)} className="w-28" />
          <SimpleSelect value={protocol} onChange={filter(setProtocol)} options={tr(PROTOCOLS)} className="w-36" />
          <SimpleSelect value={status} onChange={filter(setStatus)} options={tr(STATUSES)} className="w-36" />
        </div>

        {error && <p className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-44">{t("时间")}</TableHead>
                <TableHead className="w-24">{t("协议")}</TableHead>
                <TableHead className="w-40">{t("来源")}</TableHead>
                <TableHead className="w-28">{t("状态")}</TableHead>
                <TableHead>{t("详情")}</TableHead>
                <TableHead className="hidden w-48 xl:table-cell">{t("服务")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                    {t("没有匹配的事件")}
                  </TableCell>
                </TableRow>
              )}
              {data?.items.map((e, i) => (
                <TableRow key={`${e.ID}-${e.DateTime}-${i}`} className="cursor-pointer" onClick={() => setSelected(e)}>
                  <TableCell className="text-xs tabular-nums text-muted-foreground">{dt.format(new Date(e.DateTime))}</TableCell>
                  <TableCell><ProtocolBadge protocol={e.Protocol} /></TableCell>
                  <TableCell className="font-mono text-xs">{e.SourceIp}</TableCell>
                  <TableCell><Badge variant="outline" className="text-[11px]">{e.Status}</Badge></TableCell>
                  <TableCell className="max-w-0 truncate font-mono text-xs" title={summary(e)}>{summary(e)}</TableCell>
                  <TableCell className="hidden max-w-0 truncate text-xs text-muted-foreground xl:table-cell">{e.Description}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
          {t("第 {page} / {pages} 页", { page: page + 1, pages: Math.max(1, Math.ceil(total / 50)).toLocaleString(locale) })}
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

      <EventSheet event={selected} onClose={() => setSelected(null)} />
    </>
  )
}

function EventSheet({ event, onClose }: { event: GideonEvent | null; onClose: () => void }) {
  const t = useT()
  const fields = event
    ? Object.entries(event).filter(([, v]) => v !== "" && v != null && !(typeof v === "object" && Object.keys(v).length === 0))
    : []
  return (
    <Sheet open={!!event} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("事件详情")}</SheetTitle>
          <SheetDescription>{event?.Msg}</SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 pb-4">
          <dl className="divide-y text-sm">
            {fields.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[9rem_1fr] gap-3 py-2">
                <dt className="font-mono text-xs text-muted-foreground">{k}</dt>
                <dd className="font-mono text-xs break-all whitespace-pre-wrap">
                  {typeof v === "object" ? JSON.stringify(v, null, 2) : String(v)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </SheetContent>
    </Sheet>
  )
}

export default function EventsPage() {
  return (
    <Suspense>
      <EventsView />
    </Suspense>
  )
}
