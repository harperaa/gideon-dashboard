"use client"

import { Fragment, useState } from "react"
import Link from "next/link"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { AttackChips } from "@/components/attack"
import { DriverBadge, SkillBadge } from "@/components/automation-report"
import { useDrill } from "@/components/drill/drill"
import { CountryTag } from "@/components/drill/parts"
import { StrongBadge } from "@/components/gate-event"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { KnownLine, useKnown } from "@/components/opencti"
import { PulseCount, usePulses } from "@/components/otx"
import { Printable } from "@/components/printable"
import { ProtocolBadge } from "@/components/protocol-badge"
import { SortHeader } from "@/components/sortable"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useApi } from "@/lib/fetcher"
import { dateTime, duration, relTime } from "@/lib/format"
import { sessionItem, valueItem } from "@/lib/notebook/items"
import type { WithKnown } from "@/lib/opencti"
import type { WithPulses } from "@/lib/otx"
import { printable } from "@/lib/printable"
import { nextSort, type Sort } from "@/lib/sort"
import {
  ATTACKER_SORT_TYPES, isOff, SESSION_SORT_TYPES, threadParams, type AttackerRow, type AttackerSortKey, type ServiceRef, type SessionRow, type SessionSortKey,
  type ThreadFilter, type ThreadPage, type ThreadsOff, type ThreadView,
} from "@/lib/threads/types"
import type { Totals } from "@/lib/threads/score"
import { ScoreBar } from "./score"
import { StageTrack } from "./stages"

const PAGE_SIZE = 25

/**
 * Cursor paging over `path`: cursors[i] loads page i (page 0 has none), and another
 * query starts over. Only the first page refreshes; later ones would shift under the reader.
 */
export function usePages<T>(path: string, query: string, pageSize: number, refreshMs: number) {
  const [state, setState] = useState({ query, cursors: [""] })
  if (state.query !== query) setState({ query, cursors: [""] })
  const cursors = state.query === query ? state.cursors : [""]
  const page = cursors.length - 1
  const api = useApi<ThreadPage<T> | ThreadsOff>(`${path}?${query}&pageSize=${pageSize}&cursor=${cursors[page]}`, page === 0 ? refreshMs : 0)
  const data = api.data && !isOff(api.data) ? api.data : null
  const pager = data && (data.total > pageSize || page > 0) && (
    <Pager
      page={page}
      pages={Math.max(1, Math.ceil(data.total / pageSize))}
      onPrev={() => setState({ query, cursors: cursors.slice(0, -1) })}
      onNext={data.nextCursor && !api.loading ? () => setState({ query, cursors: [...cursors, data.nextCursor!] }) : undefined}
    />
  )
  return { ...api, data, off: !!api.data && isOff(api.data), pager }
}

function Pager({ page, pages, onPrev, onNext }: { page: number; pages: number; onPrev: () => void; onNext?: () => void }) {
  const t = useT()
  const locale = useLocale()
  return (
    <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
      {t("第 {page} / {pages} 页", { page: page + 1, pages: pages.toLocaleString(locale) })}
      <Button variant="outline" size="icon-sm" disabled={page === 0} onClick={onPrev} aria-label={t("上一页")}>
        <ChevronLeftIcon />
      </Button>
      <Button variant="outline" size="icon-sm" disabled={!onNext} onClick={onNext} aria-label={t("下一页")}>
        <ChevronRightIcon />
      </Button>
    </div>
  )
}

/** The counts both tables end with. */
const COUNTS: { key: AttackerSortKey & SessionSortKey; label: string }[] = [
  { key: "events", label: "事件" },
  { key: "commands", label: "命令数" },
  { key: "credentials", label: "尝试的凭据" },
  { key: "uploads", label: "上传的文件" },
  { key: "canaries", label: "诱饵令牌使用" },
  { key: "baitReads", label: "诱饵读取" },
]
const NUM = "text-right font-mono text-xs tabular-nums"

function CountCells({ row }: { row: Totals }) {
  const locale = useLocale()
  const dt = dateTime(locale)
  return (
    <>
      {COUNTS.map(({ key }) => {
        const n = row[key as "events"]
        return <TableCell key={key} className={n ? NUM : `${NUM} text-muted-foreground/60`}>{n.toLocaleString(locale)}</TableCell>
      })}
      <TableCell className={`${NUM} whitespace-nowrap`}>{duration(row.end - row.start)}</TableCell>
      <TableCell className="text-xs whitespace-nowrap tabular-nums text-muted-foreground" title={dt.format(row.start)}>{relTime(row.start, locale)}</TableCell>
      <TableCell className="text-xs whitespace-nowrap tabular-nums text-muted-foreground" title={dt.format(row.end)}>{relTime(row.end, locale)}</TableCell>
    </>
  )
}

export function ServiceName({ service }: { service: ServiceRef }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {service.kind && <ProtocolBadge protocol={service.kind} />}
      <span className="truncate text-xs"><Printable text={service.name || "–"} /></span>
    </span>
  )
}

type Row = AttackerRow | SessionRow
const isSession = (r: Row): r is SessionRow => "id" in r

/**
 * The ranked list of attackers or sessions. `hrefFor` links an IP to its thread (absent
 * inside a thread); `summary` is shown above the table, or instead of it with Loki (`off`).
 */
export function RankedTable({ view, filter, sort, onSort, hrefFor, summary }: {
  view: ThreadView
  filter: ThreadFilter
  sort: Sort
  onSort: (s: Sort) => void
  hrefFor?: (ip: string) => string
  summary?: (page: Pick<ThreadPage<unknown>, "source" | "total"> | null, off: boolean) => React.ReactNode
}) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const types: Record<string, "number" | "time" | "ip" | "text"> = view === "sessions" ? SESSION_SORT_TYPES : ATTACKER_SORT_TYPES
  const query = threadParams(filter)
  query.set("view", view)
  query.set("sort", sort.key)
  query.set("dir", sort.dir)
  const { data, off, error, pager } = usePages<Row>("/api/threads", query.toString(), PAGE_SIZE, 15_000)
  // Inside a thread, its header has these.
  const pulses = usePulses(hrefFor && (data as WithPulses | null)?.otx)
  const known = useKnown(hrefFor && (data as WithKnown | null)?.opencti)
  const head = (key: string, label: string, align?: "right") => (
    <SortHeader column={key} sort={sort} onSort={(k) => Object.hasOwn(types, k) && onSort(nextSort(sort, k, types[k]))} align={align} className="whitespace-nowrap">
      {t(label)}
    </SortHeader>
  )
  const columns = 10 + COUNTS.length + (view === "attackers" ? 2 : hrefFor ? 2 : 1)
  // Answers of the other view, until its own are there.
  const rows = data?.items.filter((r) => isSession(r) === (view === "sessions"))
  if (off) return summary?.(null, true)

  return (
    <>
      {summary?.(data, false)}
      {error && <p role="alert" className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {view === "sessions" && head("service", "服务")}
              {hrefFor && head("ip", "来源 IP")}
              {head("score", "关注分数")}
              {head("stage", "最远阶段")}
              {head("driver", "操作者")}
              {head("confidence", "置信度", "right")}
              {head("sophistication", "熟练程度")}
              <TableHead className="whitespace-nowrap">{t("ATT&CK 技术")}</TableHead>
              {view === "attackers" && head("sessions", "会话数", "right")}
              {view === "attackers" && head("services", "服务数", "right")}
              {COUNTS.map((c) => <Fragment key={c.key}>{head(c.key, c.label, "right")}</Fragment>)}
              {head("duration", "时长", "right")}
              {head("first", "首次出现")}
              {head("last", "最近出现")}
            </TableRow>
          </TableHeader>
          <TableBody>
            {!data && !error && Array.from({ length: 8 }, (_, i) => (
              <TableRow key={i}><TableCell colSpan={columns}><Skeleton className="h-5" /></TableCell></TableRow>
            ))}
            {rows?.length === 0 && data?.total === 0 && (
              <TableRow><TableCell colSpan={columns} className="h-24 text-center text-muted-foreground">{t("没有匹配的会话")}</TableCell></TableRow>
            )}
            {rows?.map((r) => (
              <TableRow key={isSession(r) ? `${r.ip} ${r.id}` : r.ip} className={isSession(r) ? "cursor-pointer" : undefined} onClick={isSession(r) ? () => drill.openSession(r.id) : undefined}>
                {isSession(r) && (
                  <TableCell className="max-w-64">
                    <span className="flex items-center gap-1">
                      <button type="button" title={t("会话回放")} className="flex min-w-0 items-center gap-1.5 text-left hover:underline" onClick={(ev) => { ev.stopPropagation(); drill.openSession(r.id) }}>
                        <ServiceName service={r.service} />
                        {r.inferred && <Badge variant="outline" className="text-[10px]" title={t("按时间推断：日志中没有会话 ID")}>{t("推断")}</Badge>}
                      </button>
                      <ItemActions item={sessionItem({ ...r, protocol: r.service.kind, service: r.service.name })} />
                    </span>
                    {r.gate && <span className="mt-1 block"><StrongBadge /></span>}
                  </TableCell>
                )}
                {hrefFor && (
                  <TableCell className="font-mono text-xs">
                    <Link href={hrefFor(r.ip)} onClick={(ev) => ev.stopPropagation()} title={t("打开攻击者线索")} className="font-medium hover:text-chart-1 hover:underline">
                      <Printable text={r.ip} />
                    </Link>
                    <AddToInvestigation item={valueItem("ip", r.ip, { time: new Date(r.end).toISOString() })} className="ml-1" />
                    {!isSession(r) && r.geo && <> <CountryTag code={r.geo.country} title={r.geo.countryName} /></>}
                    {pulses(r.ip) && <span className="block"><PulseCount pulses={pulses(r.ip)} /></span>}
                    {known(r.ip) && <span className="block"><KnownLine known={known(r.ip)} /></span>}
                    {!isSession(r) && r.gate && <span className="mt-1 block"><StrongBadge /></span>}
                  </TableCell>
                )}
                <TableCell><ScoreBar score={r.score} /></TableCell>
                <TableCell><StageTrack mask={r.mask} /></TableCell>
                <TableCell><DriverBadge driver={r.driver} highest={!isSession(r)} /></TableCell>
                <TableCell className={NUM}>{r.driver.percent !== null ? `${r.driver.percent}%` : "–"}</TableCell>
                <TableCell><SkillBadge skill={r.sophistication} highest={!isSession(r)} /></TableCell>
                <TableCell className="min-w-40 whitespace-normal">{r.techniques.length > 0 && <AttackChips ids={r.techniques} max={2} />}</TableCell>
                {!isSession(r) && <TableCell className={NUM}>{r.sessions.toLocaleString(locale)}</TableCell>}
                {!isSession(r) && <TableCell className={NUM} title={printable(r.serviceList.map((s) => s.name).join(", "))}>{r.services.toLocaleString(locale)}</TableCell>}
                <CountCells row={r} />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {pager}
    </>
  )
}
