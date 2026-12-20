"use client"

import { GeoAttribution } from "@/components/geo-attribution"
import type { GeoInfo } from "@/lib/types"
import { cn } from "cn"

export function Section({ title, action, children, className }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("space-y-2 px-4 py-4", className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

export function Fact({ label, value, mono, className }: { label: string; value: React.ReactNode; mono?: boolean; className?: string }) {
  return (
    <div className={cn("min-w-0 rounded-lg border bg-muted/30 px-3 py-2", className)}>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={cn("truncate text-sm font-medium tabular-nums", mono && "font-mono text-xs")}>{value}</div>
    </div>
  )
}

/** Country code chip (codes come from the geo file; rendered as text only). */
export function CountryTag({ code, title, className }: { code?: string; title?: string; className?: string }) {
  if (!code) return null
  return (
    <span
      className={cn("inline-flex h-4 shrink-0 items-center rounded-[3px] bg-foreground/8 px-1 font-mono text-[10px] font-semibold text-foreground/80", className)}
      title={title}
    >
      {code}
    </span>
  )
}

/**
 * Location and ASN from the geo file, with the data's attribution. `geo` is only set when
 * a geo file is loaded and has an entry for the IP, so neither shows without one.
 */
export function GeoLine({ geo }: { geo: GeoInfo | null }) {
  if (!geo) return null
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <CountryTag code={geo.country} />
          <span className="text-foreground">{geo.countryName}</span>
          {geo.city && <span>· {geo.city}</span>}
        </span>
        {geo.asn && (
          <span className="font-mono">
            {geo.asn} <span className="font-sans">{geo.org}</span>
          </span>
        )}
      </div>
      <GeoAttribution />
    </div>
  )
}

/** Monospace block for commands / outputs / bodies (text only). */
export function CodeBlock({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <pre className={cn("max-h-72 overflow-auto rounded-md bg-zinc-950 px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-zinc-100", className)}>
      {children}
    </pre>
  )
}
