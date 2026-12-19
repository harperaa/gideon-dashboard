"use client"

import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import { KindLabel } from "@/components/protocol-badge"
import { eventsHref } from "@/lib/filters"
import { protocolColor } from "@/lib/protocols"
import type { Counted } from "@/lib/types"

/** Share of events per protocol: one segmented bar plus a labelled, clickable list. */
export function ProtocolCard({ protocols, statuses, range }: { protocols: Counted[]; statuses?: Counted[]; range: string }) {
  const t = useT()
  const locale = useLocale()
  const total = protocols.reduce((s, p) => s + p.count, 0) || 1
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader>
        <CardTitle>{t("协议分布")}</CardTitle>
        <CardDescription>{t("各协议事件数")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex h-3 gap-[2px] overflow-hidden rounded-full">
          {protocols.map((p) => (
            <Link
              key={p.key}
              href={eventsHref({ protocol: p.key, range })}
              className="h-full transition-opacity first:rounded-l-full last:rounded-r-full hover:opacity-80"
              style={{ width: `${(p.count / total) * 100}%`, background: protocolColor(p.key) }}
              title={`${p.key}: ${p.count.toLocaleString(locale)}`}
            />
          ))}
        </div>
        <ul className="space-y-0.5">
          {protocols.map((p) => (
            <li key={p.key}>
              <Link href={eventsHref({ protocol: p.key, range })} className="flex h-8 items-center gap-2.5 rounded-md px-2 text-sm hover:bg-muted/70">
                <span className="size-2.5 rounded-[3px]" style={{ background: protocolColor(p.key) }} aria-hidden />
                <KindLabel kind={p.key} className="flex-1 font-mono text-xs" />
                <span className="text-xs text-muted-foreground tabular-nums">{Math.round((p.count / total) * 100)}%</span>
                <span className="w-14 text-right text-xs font-medium tabular-nums">{p.count.toLocaleString(locale)}</span>
              </Link>
            </li>
          ))}
        </ul>
        {statuses && statuses.length > 0 && (
          <div className="flex flex-wrap gap-1.5 border-t pt-3">
            {statuses.map((s) => (
              <Link
                key={s.key}
                href={eventsHref({ status: s.key, range })}
                className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] hover:bg-muted"
              >
                {s.key}
                <span className="text-muted-foreground tabular-nums">{s.count.toLocaleString(locale)}</span>
              </Link>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
