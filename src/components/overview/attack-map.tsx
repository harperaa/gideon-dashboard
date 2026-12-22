"use client"

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react"
import { useRouter } from "next/navigation"
import { MapPinOffIcon } from "lucide-react"
import { useDrill } from "@/components/drill/drill"
import { useLiveEvents } from "@/components/live"
import { CountryTag } from "@/components/drill/parts"
import { GeoAttribution } from "@/components/geo-attribution"
import { RankList } from "@/components/overview/bar-list"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useLocale, useT } from "@/components/i18n"
import { isAnnotation } from "@/lib/analysis"
import { eventsHref } from "@/lib/filters"
import type { MapPoint, Stats } from "@/lib/types"
import { COUNTRY_SHAPES, type CountryShape } from "./world-map"
import { MAP_HEIGHT as H, MAP_WIDTH as W, project } from "./world-projection"

/** Land with no events: a neutral a step away from the card, so card-coloured borders show in both themes. */
const LAND = "color-mix(in oklab, var(--muted-foreground) 22%, var(--card))"
/** Shading steps, lightest to darkest: share of the accent mixed into the land colour. */
const STEPS = [22, 38, 55, 74, 92]
const shade = (step: number) => (step < 0 ? LAND : `color-mix(in oklab, var(--chart-8) ${STEPS[step]}%, ${LAND})`)

type Hover = { x: number; y: number } & ({ kind: "country"; shape: CountryShape } | { kind: "ip"; point: MapPoint })

/** Attack origins: countries shaded by event count, attacker IPs as dots, top countries / ASNs beside it. */
export function AttackMap({ stats }: { stats: Stats }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const router = useRouter()
  const box = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<Hover | null>(null)
  const [tab, setTab] = useState("country")
  const points = useMemo(() => stats.extra?.mapPoints ?? [], [stats.extra])
  const countries = stats.extra?.countries ?? []
  const asns = stats.extra?.asns ?? []

  const byCountry = useMemo(() => {
    const m = new Map<string, { count: number; label: string }>()
    for (const c of stats.extra?.countryCounts ?? stats.extra?.countries ?? []) m.set(c.key, { count: c.count, label: c.label ?? c.key })
    return m
  }, [stats.extra])
  const maxCountry = Math.max(1, ...[...byCountry.values()].map((c) => c.count))
  // Log scale: a few busy countries shouldn't wash out everything else.
  const step = (n: number) => (n > 0 ? Math.min(STEPS.length - 1, Math.floor((Math.log1p(n) / Math.log1p(maxCountry)) * STEPS.length)) : -1)

  const maxIp = Math.max(1, ...points.map((p) => p.count))
  const radius = (c: number) => 2 + Math.sqrt(c / maxIp) * 6
  // Draw big dots first so small ones stay clickable on top.
  const ordered = useMemo(() => [...points].sort((a, b) => b.count - a.count), [points])
  const empty = points.length === 0 && byCountry.size === 0

  const at = (e: MouseEvent) => {
    const r = box.current?.getBoundingClientRect()
    return r ? { x: e.clientX - r.left, y: e.clientY - r.top } : { x: 0, y: 0 }
  }
  const pulses = useLivePulses()
  const openCountry = (code: string) => router.push(eventsHref({ country: code, range: stats.range }))
  const hoveredShape = hover?.kind === "country" ? hover.shape : null

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("攻击来源地图")}</CardTitle>
        <CardDescription>{t("颜色越深事件越多；点击国家查看事件，点击圆点查看攻击者画像")}</CardDescription>
        <CardAction>
          <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
            <TabsList>
              <TabsTrigger value="country">{t("国家/地区")}</TabsTrigger>
              <TabsTrigger value="asn">ASN</TabsTrigger>
            </TabsList>
          </Tabs>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div ref={box} className="relative" onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label={t("攻击来源地图")}>
            <g strokeLinejoin="round">
              {COUNTRY_SHAPES.map((s) => {
                const data = s.id ? byCountry.get(s.id) : undefined
                const count = t("{n} 个事件", { n: (data?.count ?? 0).toLocaleString(locale) })
                const label = [data?.label || s.name, count].join(": ")
                return (
                  <path
                    key={`${s.id}-${s.name}`}
                    d={s.d}
                    fill={shade(step(data?.count ?? 0))}
                    stroke="var(--card)"
                    strokeWidth={0.6}
                    className={data ? "cursor-pointer outline-none" : undefined}
                    onMouseMove={(e) => setHover({ kind: "country", shape: s, ...at(e) })}
                    {...(data && {
                      role: "link",
                      tabIndex: 0,
                      "aria-label": label,
                      onClick: () => openCountry(s.id),
                      onKeyDown: (e: KeyboardEvent) => e.key === "Enter" && openCountry(s.id),
                    })}
                  />
                )
              })}
            </g>
            {hoveredShape && <path d={hoveredShape.d} fill="none" stroke="var(--foreground)" strokeWidth={1.2} strokeLinejoin="round" pointerEvents="none" />}
            {ordered.slice(0, 3).map((p) => {
              const [x, y] = project(p.lon, p.lat)
              return <circle key={`pulse-${p.ip}`} cx={x} cy={y} r={radius(p.count)} className="map-pulse" fill="none" stroke="var(--foreground)" strokeWidth={1} pointerEvents="none" />
            })}
            {pulses.map((p) => (
              <g key={p.id} pointerEvents="none">
                <circle cx={p.x} cy={p.y} r={3} className="map-live-ring" fill="none" stroke="var(--chart-3)" strokeWidth={1.5} />
                <circle cx={p.x} cy={p.y} r={3} className="map-live-dot" fill="var(--chart-3)" stroke="var(--card)" strokeWidth={0.75} />
              </g>
            ))}
            {ordered.map((p) => {
              const [x, y] = project(p.lon, p.lat)
              const on = hover?.kind === "ip" && hover.point.ip === p.ip
              return (
                <circle
                  key={p.ip}
                  cx={x}
                  cy={y}
                  r={radius(p.count)}
                  fill="var(--foreground)"
                  fillOpacity={on ? 0.9 : 0.5}
                  stroke="var(--card)"
                  strokeWidth={0.75}
                  className="cursor-pointer transition-[fill-opacity]"
                  onMouseMove={(e) => {
                    e.stopPropagation()
                    setHover({ kind: "ip", point: p, ...at(e) })
                  }}
                  onClick={() => drill.openIp(p.ip)}
                />
              )
            })}
          </svg>
          {hover && <MapTooltip hover={hover} byCountry={byCountry} />}
          {empty && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
              <MapPinOffIcon className="size-5" />
              {/* A loaded geo file with nothing to show (e.g. under a search) isn't "not configured". */}
              {stats.geoLoaded ? t("暂无数据") : t("未配置地理信息（DASHBOARD_GEO_FILE）")}
            </div>
          )}
        </div>
        {!empty && (
          <div className="-mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              {t("更少")}
              <span className="flex overflow-hidden rounded-sm">
                {STEPS.map((_, i) => (
                  <span key={i} className="h-2.5 w-5" style={{ background: shade(i) }} />
                ))}
              </span>
              {t("更多")}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-foreground/50" />
              {t("攻击者 IP")}
            </span>
          </div>
        )}
        <div className="min-w-0">
          {tab === "country" ? (
            <RankList
              items={countries}
              keyLabel={t("国家/地区")}
              mono={false}
              showShare
              color="var(--chart-8)"
              hrefFor={(k) => eventsHref({ country: k, range: stats.range })}
              empty={t("暂无数据")}
              className="grid gap-x-6 space-y-0 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-5"
            />
          ) : (
            <RankList
              items={asns}
              keyLabel="ASN"
              showShare
              color="var(--chart-8)"
              hrefFor={(k) => eventsHref({ asn: k, range: stats.range })}
              className="grid gap-x-6 space-y-0 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-5"
            />
          )}
        </div>
        {stats.geoLoaded && !empty && <GeoAttribution className="text-right" />}
      </CardContent>
    </Card>
  )
}

/** How long a live event's dot stays on the map, and how many can show at once. */
const PULSE_MS = 4_000
const MAX_PULSES = 40

/** Short-lived dots for live events, placed from the location the server looked up for the IP. */
function useLivePulses() {
  const [pulses, setPulses] = useState<{ id: number; x: number; y: number }[]>([])
  const seq = useRef(0)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const pending = timers.current
    return () => {
      for (const t of pending) clearTimeout(t)
      pending.clear()
    }
  }, [])
  useLiveEvents((e) => {
    if (isAnnotation(e.event)) return
    const { lat, lon } = e.geo ?? {}
    if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) return
    const [x, y] = project(lon, lat)
    const id = ++seq.current
    setPulses((p) => [...p.slice(1 - MAX_PULSES), { id, x, y }])
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setPulses((p) => p.filter((d) => d.id !== id))
    }, PULSE_MS)
    timers.current.add(timer)
  })
  return pulses
}

/** Hover card for a country or an attacker dot; every value is rendered as text. */
function MapTooltip({ hover, byCountry }: { hover: Hover; byCountry: Map<string, { count: number; label: string }> }) {
  const t = useT()
  const locale = useLocale()
  const events = (n: number) => t("{n} 个事件", { n: n.toLocaleString(locale) })
  return (
    <div
      className="pointer-events-none absolute z-10 min-w-36 -translate-x-1/2 -translate-y-full rounded-lg border bg-popover px-3 py-2 text-xs shadow-md"
      style={{ left: hover.x, top: hover.y - 12 }}
    >
      {hover.kind === "country" ? (
        (() => {
          const data = hover.shape.id ? byCountry.get(hover.shape.id) : undefined
          return (
            <>
              <div className="flex items-center gap-1.5 font-medium">
                <CountryTag code={hover.shape.id} />
                {data?.label || hover.shape.name}
              </div>
              <div className="mt-1 tabular-nums text-muted-foreground">{data ? events(data.count) : t("无事件")}</div>
            </>
          )
        })()
      ) : (
        <>
          <div className="font-mono font-medium">{hover.point.ip}</div>
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <CountryTag code={hover.point.country} />
            {hover.point.countryName}
            {hover.point.city && ` · ${hover.point.city}`}
          </div>
          <div className="mt-1 tabular-nums">{events(hover.point.count)}</div>
        </>
      )}
    </div>
  )
}
