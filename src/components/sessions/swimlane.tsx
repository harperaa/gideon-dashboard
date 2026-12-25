"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useLocale, useT } from "@/components/i18n"
import { duration } from "@/lib/format"
import { printable } from "@/lib/printable"
import { protocolColor } from "@/lib/protocols"
import { furthestStage, STAGE_LABELS, stagesIn } from "@/lib/threads/stages"
import type { LaneItem, Mark, ServiceRef, Thread } from "@/lib/threads/types"
import { cn } from "cn"
import { ServiceName } from "./ranked"
import { ruleAbout, STAGE_COLORS, STAGE_ICONS } from "./stages"

const MIN = 60_000
const DAY = 24 * 60 * MIN
const STEPS = [1000, 5000, 15_000, 30_000, MIN, 5 * MIN, 15 * MIN, 30 * MIN, 60 * MIN, 3 * 60 * MIN, 6 * 60 * MIN, 12 * 60 * MIN, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 90 * DAY]

/** At most about six round times in local time. */
export function axisTicks(from: number, to: number): { at: number[]; step: number } {
  const step = STEPS.find((s) => (to - from) / s <= 6) ?? Math.ceil((to - from) / 6 / DAY) * DAY
  const zone = new Date(from).getTimezoneOffset() * MIN
  const at: number[] = []
  for (let x = Math.ceil((from - zone) / step) * step + zone; x <= to; x += step) at.push(x)
  return { at, step }
}

/** A marker's width, and the room it needs. */
const MARK = 20
const TRACK = 28

/**
 * As many of a session's marks (in stage order) as fit in `room` px from `start`, and where
 * each one is drawn, so that none cover another. The furthest stages stay the longest.
 */
export function placeMarks(marks: readonly Mark[], x: (at: number) => number, start: number, room: number): { mark: Mark; left: number }[] {
  const fit = Math.max(1, Math.floor(room / MARK))
  const inTime = marks.slice(-fit).sort((a, b) => a.at - b.at)
  const limit = start + room
  let next = -Infinity
  return inTime.map((mark, i) => {
    const left = Math.min(Math.max(x(mark.at), next), limit - (inTime.length - i) * MARK)
    next = left + MARK
    return { mark, left }
  })
}

function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return
    const seen = new ResizeObserver(([e]) => e.contentRect.width && setWidth(e.contentRect.width))
    seen.observe(ref.current)
    return () => seen.disconnect()
  }, [])
  return [ref, width] as const
}

/**
 * One lane per service, time from left to right: a bar per session with a marker where it
 * first reached each stage. Sessions too close together to draw apart are one bar with
 * their number, which zooms in.
 */
export function Swimlane({ thread, onSession, onMark, onZoom }: {
  thread: Thread
  onSession: (id: string) => void
  onMark: (id: string, mark: Mark) => void
  onZoom: (from: number, to: number) => void
}) {
  const t = useT()
  const locale = useLocale()
  const [ref, width] = useWidth(800)
  const [detail, setDetail] = useState("")
  const { from, to, lanes } = thread
  const x = (at: number) => (Math.min(Math.max(at, from), to) - from) / (to - from) * width
  const { at: ticks, step } = useMemo(() => axisTicks(from, to), [from, to])
  const tick = useMemo(
    () => new Intl.DateTimeFormat(locale, step >= DAY ? { month: "short", day: "numeric" } : step >= MIN ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : { timeStyle: "medium" }),
    [locale, step],
  )
  const time = useMemo(() => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }), [locale])

  // What is under the pointer or focused, below the chart, where it covers nothing.
  const tell = (text: string) => ({ title: text, "aria-label": text, onMouseEnter: () => setDetail(text), onFocus: () => setDetail(text) })
  const describe = (service: ServiceRef, s: LaneItem) =>
    [
      printable(service.name),
      s.sessions > 1 ? t("{n} 个会话", { n: s.sessions.toLocaleString(locale) }) : "",
      time.format(s.start),
      duration(s.end - s.start),
      t("{n} 个事件", { n: s.events.toLocaleString(locale) }),
      stagesIn(s.mask).map((k) => t(STAGE_LABELS[k])).join(" → "),
    ].filter(Boolean).join(" · ")

  return (
    <div className="space-y-2">
      {/* Isolated, so that the sticky lane names stay below the page header. */}
      <div className="isolate overflow-x-auto">
        <div className="grid min-w-3xl grid-cols-[8rem_minmax(0,1fr)] sm:grid-cols-[11rem_minmax(0,1fr)]">
          <div className="border-b" />
          <div ref={ref} className="relative h-6 border-b text-[10px] tabular-nums text-muted-foreground" aria-hidden>
            {ticks.map((at) => (
              <span key={at} className={cn("absolute top-1 whitespace-nowrap", x(at) > width - 40 ? "-translate-x-full" : x(at) > 40 && "-translate-x-1/2")} style={{ left: x(at) }}>
                {tick.format(at)}
              </span>
            ))}
          </div>
          {lanes.map((lane, i) => (
            <div key={`${lane.service.kind} ${lane.service.name}`} role="group" aria-label={printable(lane.service.name)} className="contents">
              <div className="sticky left-0 z-20 flex min-w-0 flex-col justify-center gap-0.5 border-b bg-card py-1.5 pr-3">
                <ServiceName service={lane.service} />
                <span className="text-[11px] text-muted-foreground">{t("{n} 个会话", { n: lane.sessions.toLocaleString(locale) })}</span>
              </div>
              <div className={cn("relative overflow-hidden border-b", i % 2 === 0 && "bg-muted/20")} style={{ height: Math.max(44, lane.tracks * TRACK + 12) }}>
                {ticks.map((at) => <span key={at} aria-hidden className="absolute inset-y-0 w-px bg-border/60" style={{ left: x(at) }} />)}
                {lane.items.map((s, n) => {
                  const left = x(s.start)
                  // Until the next bar on the same track.
                  const next = lane.items.slice(n + 1).find((o) => o.track === s.track)
                  const room = Math.max(MARK, (next ? x(next.start) : width) - left - 4)
                  const one = s.id
                  // Only what happened in view; an analysis is written later and stays with its session.
                  const inView = s.marks?.filter((m) => m.stage === "verdict" || (m.at >= from && m.at <= to)) ?? []
                  const marks = one ? placeMarks(inView, x, left, room) : []
                  const last = marks.length ? Math.max(...marks.map((m) => m.left)) + MARK : 0
                  const stage = furthestStage(s.mask)
                  const start = Math.min(left, width - MARK, ...marks.map((m) => m.left))
                  const end = Math.max(x(s.end), last, start + MARK)
                  const text = describe(lane.service, s)
                  const Icon = STAGE_ICONS[stage]
                  return (
                    <div key={`${s.track} ${s.start} ${s.id ?? ""}`} style={{ top: 8 + s.track * TRACK }} className="absolute inset-x-0 h-5">
                      <button
                        type="button"
                        data-slot="thread-session"
                        {...tell(one ? text : [text, t("点击放大")].join(" · "))}
                        onClick={() => (one ? onSession(one) : onZoom(s.start, s.end))}
                        className="absolute inset-y-0 flex items-center gap-1 rounded-full border bg-card px-1 text-[11px] tabular-nums hover:ring-2 hover:ring-ring/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        style={{ left: start, width: one ? end - start : undefined, minWidth: end - start, borderColor: protocolColor(lane.service.kind), background: `color-mix(in oklab, ${protocolColor(lane.service.kind)} 16%, var(--card))` }}
                      >
                        {!one && <><Icon aria-hidden className="size-3" style={{ color: STAGE_COLORS[stage] }} /> ×{s.sessions.toLocaleString(locale)}</>}
                      </button>
                      {one && marks.map(({ mark, left: at }) => {
                        const MarkIcon = STAGE_ICONS[mark.stage]
                        const name = [t(STAGE_LABELS[mark.stage]), time.format(mark.at), `×${mark.n.toLocaleString(locale)}`, t(ruleAbout(mark.rule)), printable(lane.service.name)].join(" · ")
                        return (
                          <button
                            key={mark.stage}
                            type="button"
                            data-slot="thread-mark"
                            data-stage={mark.stage}
                            {...tell(name)}
                            onClick={() => onMark(one, mark)}
                            className="absolute inset-y-0 flex size-5 items-center justify-center rounded-full border bg-card hover:ring-2 hover:ring-ring/50 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                            style={{ left: at, borderColor: STAGE_COLORS[mark.stage] }}
                          >
                            <MarkIcon aria-hidden className="size-3" style={{ color: STAGE_COLORS[mark.stage] }} />
                          </button>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <p className="min-h-8 text-xs break-words text-muted-foreground">{detail || t("指向或聚焦会话条和标记查看详情，点击打开会话回放")}</p>
    </div>
  )
}
