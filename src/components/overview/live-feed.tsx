"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { ArrowUpRightIcon } from "lucide-react"
import { CanaryBadge } from "@/components/canary-event"
import { useDrill } from "@/components/drill/drill"
import { GateBadge } from "@/components/gate-event"
import { useLive, useLiveEvents } from "@/components/live"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { TrailBadge } from "@/components/trail-event"
import { isAnnotation } from "@/lib/analysis"
import { artifactOf } from "@/lib/artifacts"
import { eventSummary } from "@/lib/event-sort"
import { withText } from "@/lib/event-text"
import { Printable } from "@/components/printable"
import { printable } from "@/lib/printable"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useLocale, useT } from "@/components/i18n"
import { useApi } from "@/lib/fetcher"
import { useSearchQuery, withSearch } from "@/components/search"
import { relTime } from "@/lib/format"
import { eventItem, seenIn, valueItem } from "@/lib/notebook/items"
import { kindOf, protocolColor } from "@/lib/protocols"
import type { GideonEvent } from "@/lib/types"
import { cn } from "cn"

const key = (e: GideonEvent) => `${e.ID}|${e.DateTime}|${e.Command}|${e.RequestURI}|${e.Password}|${artifactOf(e)?.sha256 ?? ""}|${isAnnotation(e) ? eventSummary(e) : ""}`

const SIZE = 14

/**
 * Newest events: pushed as they happen while live events are connected, otherwise
 * refreshed every 5 s. New rows flash briefly.
 */
export function LiveFeed({ className }: { className?: string }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const q = useSearchQuery()
  const live = useLive()
  const { data } = useApi<{ items: GideonEvent[] }>(withSearch(`/api/events?range=24h&pageSize=${SIZE}`, q), live ? 0 : 5_000)
  // Live events since the last response, newest first (the relay already applied the search).
  const [pushed, setPushed] = useState<{ q: string; data: unknown; items: GideonEvent[] }>({ q, data, items: [] })
  if (pushed.q !== q || pushed.data !== data) setPushed({ q, data, items: [] })
  useLiveEvents((e) => setPushed((p) => (p.q === q ? { ...p, items: [e.event, ...p.items].slice(0, SIZE) } : p)))
  const items = useMemo(() => {
    const seen = new Set<string>()
    return [...pushed.items, ...(data?.items ?? [])].map(withText).filter((e) => !seen.has(key(e)) && !!seen.add(key(e))).slice(0, SIZE)
  }, [pushed.items, data])
  // Keys of the previous response (state adjusted during render when new data arrives).
  const [snap, setSnap] = useState<{ data: unknown; prev: Set<string> | null; cur: Set<string> | null }>({ data: null, prev: null, cur: null })
  if (data && snap.data !== data) setSnap({ data, prev: snap.cur, cur: new Set(data.items.map((e) => key(withText(e)))) })
  const fresh = new Set(snap.prev ? items.map(key).filter((k) => !snap.prev!.has(k)) : [])
  for (const e of pushed.items) fresh.add(key(withText(e)))

  return (
    <Card size="sm" className={cn("min-w-0", className)}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-chart-3 opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-chart-3" />
          </span>
          {t("实时事件流")}
        </CardTitle>
        <CardDescription>{live ? t("实时推送") : t("每 5 秒刷新")}</CardDescription>
        <CardAction>
          <Link href="/events" className="flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground">
            {t("全部")} <ArrowUpRightIcon className="size-3" />
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="min-h-0 flex-1 overflow-y-auto px-1.5">
        {!data ? (
          <div className="space-y-1.5 px-1.5">
            {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-8" />)}
          </div>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("暂无数据")}</p>
        ) : (
          <ul className="space-y-0.5">
            {items.map((e) => (
              <li
                key={key(e)}
                className={cn("group relative flex items-center gap-2.5 rounded-md px-2 py-1.5 text-xs hover:bg-muted/60", fresh.has(key(e)) && "feed-flash")}
              >
                <span className="h-6 w-0.5 shrink-0 rounded-full" style={{ background: protocolColor(kindOf(e)) }} aria-hidden />
                <div className="min-w-0 flex-1">
                  <button type="button" onClick={() => drill.openEvent(e)} className="block w-full truncate text-left font-mono after:absolute after:inset-0" title={printable(eventSummary(e, t))}>
                    <Printable text={eventSummary(e, t)} />
                  </button>
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    {e.SourceIp && (
                      <>
                        <button type="button" onClick={() => drill.openIp(e.SourceIp)} className="relative z-10 font-mono hover:text-foreground hover:underline">
                          {e.SourceIp}
                        </button>
                        <AddToInvestigation item={valueItem("ip", e.SourceIp, seenIn(e))} className="relative z-10" />
                        <span>·</span>
                      </>
                    )}
                    <span className="truncate">{e.Description || e.Msg}</span>
                  </div>
                </div>
                <CanaryBadge event={e} />
                <span className="relative z-10 empty:hidden"><GateBadge event={e} compact /><TrailBadge event={e} compact /></span>
                <ItemActions item={eventItem(e)} className="relative z-10" />
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{relTime(e.DateTime, locale)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
