"use client"

import { useEffect, useMemo, useRef } from "react"
import { Bar, BarChart, Brush } from "recharts"
import { useLocale, useT } from "@/components/i18n"
import { ChartContainer } from "@/components/ui/chart"
import type { Thread } from "@/lib/threads/types"

const DAY = 86400_000

/** Events over the whole thread, with handles that choose the part the lanes show. */
export function ZoomStrip({ hist, from, to, onZoom }: {
  hist: NonNullable<Thread["histogram"]>
  from: number
  to: number
  /** Null for all of it. */
  onZoom: (range: { from: number; to: number } | null) => void
}) {
  const t = useT()
  const locale = useLocale()
  const { start, bucket, counts } = hist
  const data = useMemo(() => counts.map((n, i) => ({ t: start + i * bucket, n })), [start, bucket, counts])
  const format = useMemo(() => {
    const f = new Intl.DateTimeFormat(locale, counts.length * bucket > 3 * DAY ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    return (at: number) => f.format(at)
  }, [locale, counts.length, bucket])
  const last = counts.length - 1
  const index = (at: number) => Math.min(last, Math.max(0, Math.floor((at - start) / bucket)))
  // Dragging reports every step: the lanes follow once the handle is let go, or the arrow keys rest.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const held = useRef(false)
  const chosen = useRef<() => void>(undefined)
  useEffect(() => {
    const release = () => {
      held.current = false
      // The last steps of a quick drag are reported after this.
      if (chosen.current) timer.current = setTimeout(chosen.current, 100)
      chosen.current = undefined
    }
    window.addEventListener("pointerup", release)
    window.addEventListener("pointercancel", release)
    return () => {
      clearTimeout(timer.current)
      window.removeEventListener("pointerup", release)
      window.removeEventListener("pointercancel", release)
    }
  }, [])
  if (last < 1) return null
  const [a, b] = [index(from), index(to - 1)]

  return (
    <ChartContainer onPointerDownCapture={() => { held.current = true }} config={{ n: { label: t("事件"), color: "var(--chart-1)" } }} className="aspect-auto h-14 w-full [&_.recharts-brush-texts]:fill-foreground [&_.recharts-brush-texts]:text-[10px]">
      <BarChart data={data} margin={{ left: 0, right: 0, top: 0, bottom: 0 }} accessibilityLayer={false}>
        <Brush
          // Also after a zoom made elsewhere.
          key={`${start} ${bucket} ${a} ${b}`}
          dataKey="t"
          height={48}
          startIndex={a}
          endIndex={b}
          travellerWidth={10}
          stroke="var(--muted-foreground)"
          fill="var(--card)"
          tickFormatter={format}
          ariaLabel={t("缩放时间范围")}
          onChange={({ startIndex = 0, endIndex = last }) => {
            clearTimeout(timer.current)
            chosen.current = undefined
            if (startIndex === a && endIndex === b) return
            const zoom = () => onZoom(startIndex === 0 && endIndex === last ? null : { from: start + startIndex * bucket, to: start + (endIndex + 1) * bucket })
            if (held.current) chosen.current = zoom
            else timer.current = setTimeout(zoom, 400)
          }}
        >
          <BarChart data={data} margin={{ left: 0, right: 0, top: 4, bottom: 0 }}>
            <Bar dataKey="n" fill="var(--color-n)" fillOpacity={0.7} isAnimationActive={false} minPointSize={2} />
          </BarChart>
        </Brush>
      </BarChart>
    </ChartContainer>
  )
}
