"use client"

import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useLocale, useT } from "@/components/i18n"
import { eventsHref } from "@/lib/filters"
import type { CredentialCount } from "@/lib/types"

/** Most tried username / password pairs; each row opens the matching events. */
export function CredentialsCard({ items, range }: { items: CredentialCount[]; range: string }) {
  const t = useT()
  const locale = useLocale()
  const max = Math.max(1, ...items.map((i) => i.count))
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader>
        <CardTitle>{t("Top 凭据组合")}</CardTitle>
        <CardDescription>{t("用户名 / 密码")}</CardDescription>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("暂无数据")}</p>
        ) : (
          <ol className="space-y-0.5">
            {items.map((c) => (
              <li key={`${c.user}\0${c.password}`} className="group relative flex h-7 items-center gap-2 rounded-md px-2 hover:bg-muted/70">
                <span
                  className="absolute inset-y-1 left-0 rounded-r-[4px] bg-chart-4 opacity-20 group-hover:opacity-35"
                  style={{ width: `${(c.count / max) * 100}%` }}
                  aria-hidden
                />
                <Link
                  href={eventsHref({ user: c.user, password: c.password, range })}
                  className="relative z-10 flex min-w-0 flex-1 items-center gap-1.5 font-mono text-xs after:absolute after:inset-0 hover:underline"
                  title={`${c.user} / ${c.password}`}
                >
                  <span className="truncate">{c.user || "—"}</span>
                  <span className="text-muted-foreground">/</span>
                  <span className="truncate">{c.password}</span>
                </Link>
                <span className="relative z-10 text-xs font-medium tabular-nums">{c.count.toLocaleString(locale)}</span>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}
