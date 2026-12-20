"use client"

import { useMemo } from "react"
import Link from "next/link"
import { ArrowUpRightIcon } from "lucide-react"
import { RankList } from "@/components/overview/bar-list"
import { Printable } from "@/components/printable"
import { ReplayIcon } from "./replay-icon"
import { KindLabel, ProtocolBadge } from "@/components/protocol-badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useLocale, useT } from "@/components/i18n"
import { eventsHref } from "@/lib/filters"
import { dateTime, duration, relTime } from "@/lib/format"
import { useApi } from "@/lib/fetcher"
import { useSearchQuery, withSearch } from "@/components/search"
import { kindOf, protocolColor } from "@/lib/protocols"
import type { GideonEvent, IpProfile } from "@/lib/types"
import { useDrill } from "./drill"
import { CodeBlock, Fact, GeoLine, Section } from "./parts"

export function eventSummary(e: GideonEvent) {
  if (e.Protocol === "HTTP") return `${e.HTTPMethod} ${e.RequestURI}`
  if (e.Command) return `$ ${e.Command}`
  if ((e.User || e.Password) && e.Status !== "End") return `${e.User} / ${e.Password}`
  return e.Msg
}

/** Attacker profile: everything one source IP did across the whole log. */
export function IpPanel({ ip }: { ip: string }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const q = useSearchQuery()
  const { data, error } = useApi<IpProfile>(withSearch(`/api/insights/ip?${new URLSearchParams({ ip })}`, q))
  const dt = useMemo(() => dateTime(locale), [locale])
  const day = useMemo(() => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }), [locale])
  const href = (p: Record<string, string>) => eventsHref({ ip, ...p, range: "all" })

  if (error) return <p className="p-4 text-sm text-destructive">{t("加载失败：{error}", { error })}</p>
  if (!data)
    return (
      <div className="space-y-4 p-4">
        <Skeleton className="h-6 w-48" />
        <div className="grid grid-cols-4 gap-2">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}
        </div>
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
      </div>
    )

  const maxDay = Math.max(1, ...data.daily.map((d) => d.count))
  const span = data.firstSeen && data.lastSeen ? Date.parse(data.lastSeen) - Date.parse(data.firstSeen) : 0
  return (
    <div className="divide-y">
      <div className="space-y-3 px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-lg font-semibold">{data.ip}</div>
          <Button size="sm" variant="outline" nativeButton={false} render={<Link href={href({})} onClick={drill.close} />}>
            {t("查看全部事件")} <ArrowUpRightIcon />
          </Button>
        </div>
        <GeoLine geo={data.geo} />
        <div className="flex flex-wrap gap-1.5">
          {data.protocols.map((p) => (
            <ProtocolBadge key={p.key} protocol={p.key} />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Fact label={t("事件")} value={data.total.toLocaleString(locale)} />
          <Fact label={t("交互会话")} value={data.sessions.length.toLocaleString(locale)} />
          <Fact label={t("首次出现")} value={data.firstSeen ? relTime(data.firstSeen, locale) : "—"} />
          <Fact label={t("最近出现")} value={data.lastSeen ? relTime(data.lastSeen, locale) : "—"} />
        </div>
        {data.firstSeen && (
          <p className="text-xs text-muted-foreground">
            {dt.format(new Date(data.firstSeen))} → {data.lastSeen && dt.format(new Date(data.lastSeen))} · {t("活跃 {d}", { d: duration(span) })}
          </p>
        )}
      </div>

      {data.daily.length > 1 && (
        <Section title={t("每日活动")}>
          <div className="flex h-16 items-end gap-[2px]">
            {data.daily.map((d) => (
              <div
                key={d.t}
                className="min-w-[3px] flex-1 rounded-t-[3px] bg-chart-1/80 hover:bg-chart-1"
                style={{ height: `${Math.max(d.count ? 6 : 0, (d.count / maxDay) * 100)}%` }}
                title={`${day.format(new Date(d.t))}: ${d.count.toLocaleString(locale)}`}
              />
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-muted-foreground tabular-nums">
            <span>{day.format(new Date(data.daily[0].t))}</span>
            <span>{day.format(new Date(data.daily[data.daily.length - 1].t))}</span>
          </div>
        </Section>
      )}

      <Section title={t("命中服务")}>
        <RankList
          items={data.services}
          mono={false}
          hrefFor={(k) => href({ service: k })}
          onNavigate={drill.close}
          colorFor={(k) => protocolColor(data.serviceKinds?.[k] ?? "")}
          prefixFor={(k) => (data.serviceKinds?.[k] ? <KindLabel kind={data.serviceKinds[k]} className="w-16 shrink-0 font-mono text-[10px] text-muted-foreground" /> : null)}
        />
      </Section>

      {data.sessions.length > 0 && (
        <Section title={t("交互会话")}>
          <ul className="space-y-1">
            {data.sessions.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => drill.openSession(s.id)}
                  className="flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left text-xs transition-colors hover:bg-muted/60"
                >
                  <ReplayIcon turns={s.turns} className="size-3.5 text-muted-foreground" />
                  <span className="w-28 shrink-0 tabular-nums text-muted-foreground">{relTime(s.start, locale)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-mono">{s.user || "—"}</span>
                    <span className="text-muted-foreground"> · {s.service}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {t("{n} 条命令", { n: s.commands })} · {duration(Date.parse(s.end) - Date.parse(s.start))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {data.credentials.length > 0 && (
        <Section title={t("尝试的凭据")}>
          <div className="overflow-hidden rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 text-left font-medium">{t("用户名")}</th>
                  <th className="px-3 py-1.5 text-left font-medium">{t("密码")}</th>
                  <th className="px-3 py-1.5 text-right font-medium">{t("次数")}</th>
                </tr>
              </thead>
              <tbody>
                {data.credentials.map((c) => (
                  <tr key={`${c.user}\0${c.password}`} className="border-t hover:bg-muted/40">
                    <td className="max-w-0 truncate px-3 py-1.5 font-mono">
                      <Link href={href({ user: c.user, password: c.password })} onClick={drill.close} className="hover:underline">
                        {c.user || "—"}
                      </Link>
                    </td>
                    <td className="max-w-0 truncate px-3 py-1.5 font-mono">{c.password}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{c.count.toLocaleString(locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      {data.commands.length > 0 && (
        <Section title={t("执行的命令")}>
          <RankList items={data.commands} color="var(--chart-2)" hrefFor={(k) => href({ command: k })} onNavigate={drill.close} />
        </Section>
      )}

      {data.uris.length > 0 && (
        <Section title={t("请求路径")}>
          <RankList items={data.uris} hrefFor={(k) => href({ uri: k })} onNavigate={drill.close} />
        </Section>
      )}

      {(data.userAgents.length > 0 || data.clients.length > 0) && (
        <Section title={t("客户端指纹")}>
          <RankList items={[...data.userAgents, ...data.clients]} color="var(--chart-3)" />
        </Section>
      )}

      <Section title={t("最近事件")}>
        <ul className="divide-y rounded-md border">
          {data.recent.map((e, i) => (
            <li key={`${e.ID}-${e.DateTime}-${i}`}>
              <button
                type="button"
                onClick={() => drill.openEvent(e)}
                className="flex w-full items-center gap-3 px-3 py-1.5 text-left text-xs hover:bg-muted/50"
              >
                <span className="size-2 shrink-0 rounded-full" style={{ background: protocolColor(kindOf(e)) }} aria-hidden />
                <span className="w-24 shrink-0 tabular-nums text-muted-foreground">{relTime(e.DateTime, locale)}</span>
                <span className="min-w-0 flex-1 truncate font-mono"><Printable text={eventSummary(e)} /></span>
              </button>
            </li>
          ))}
        </ul>
        {data.truncated && <CodeBlock className="bg-muted text-muted-foreground">{t("仅汇总了最近的 {n} 条事件", { n: data.recent.length })}</CodeBlock>}
      </Section>
    </div>
  )
}
