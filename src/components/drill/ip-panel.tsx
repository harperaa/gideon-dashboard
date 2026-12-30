"use client"

import { useMemo } from "react"
import Link from "next/link"
import { ArrowUpRightIcon, WaypointsIcon } from "lucide-react"
import { ArtifactCard } from "@/components/artifacts"
import { DriverBadge } from "@/components/automation-report"
import { RankList } from "@/components/overview/bar-list"
import { artifactOf } from "@/lib/artifacts"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { credentialItem, eventItem, sessionItem, valueItem } from "@/lib/notebook/items"
import type { ItemType } from "@/lib/notebook/types"
import { KnownSection, useKnown } from "@/components/opencti"
import { PulseSection, usePulses } from "@/components/otx"
import type { WithKnown } from "@/lib/opencti"
import type { WithPulses } from "@/lib/otx"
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
import { SortHeader, useSort } from "@/components/sortable"
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table"
import { eventSummary } from "@/lib/event-sort"
import { kindOf, protocolColor } from "@/lib/protocols"
import type { Sort, SortColumns } from "@/lib/sort"
import { driverRank } from "@/lib/threads/automation-report"
import { threadHref } from "@/lib/threads/types"
import type { CredentialCount, GideonEvent, IpProfile, IpSession } from "@/lib/types"
import { AddedContext } from "./context"
import { useDrill } from "./drill"
import { CodeBlock, Fact, GeoLine, Section } from "./parts"

/** Attacker profile: everything one source IP did across the whole log. */
export function IpPanel({ ip }: { ip: string }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const q = useSearchQuery()
  const { data, error } = useApi<IpProfile & WithPulses & WithKnown>(withSearch(`/api/insights/ip?${new URLSearchParams({ ip })}`, q))
  const pulses = usePulses(data?.otx, true)
  const known = useKnown(data?.opencti)
  const dt = useMemo(() => dateTime(locale), [locale])
  const day = useMemo(() => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }), [locale])
  const href = (p: Record<string, string>) => eventsHref({ ip, ...p, range: "all" })
  const item = (type: ItemType) => (k: string) => valueItem(type, k, { ip })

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

  const files = data.artifacts ?? []
  const maxDay =Math.max(1, ...data.daily.map((d) => d.count))
  const span = data.firstSeen && data.lastSeen ? Date.parse(data.lastSeen) - Date.parse(data.firstSeen) : 0
  return (
    <div className="divide-y">
      <div className="space-y-3 px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-lg font-semibold">
            {data.ip} <AddToInvestigation item={valueItem("ip", data.ip, data.lastSeen ? { time: data.lastSeen } : undefined)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" nativeButton={false} render={<Link href={threadHref(ip)} onClick={drill.close} />}>
              <WaypointsIcon /> {t("打开攻击者线索")}
            </Button>
            <Button size="sm" variant="outline" nativeButton={false} render={<Link href={href({})} onClick={drill.close} />}>
              {t("查看全部事件")} <ArrowUpRightIcon />
            </Button>
          </div>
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

      <AddedContext ip={ip} />
      <PulseSection pulses={pulses(data.ip)} />
      <KnownSection known={known(data.ip)} />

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
          keyLabel={t("服务")}
          mono={false}
          hrefFor={(k) => href({ service: k })}
          onNavigate={drill.close}
          colorFor={(k) => protocolColor(data.serviceKinds?.[k] ?? "")}
          prefixFor={(k) => (data.serviceKinds?.[k] ? <KindLabel kind={data.serviceKinds[k]} className="w-16 shrink-0 font-mono text-[10px] text-muted-foreground" /> : null)}
        />
      </Section>

      {data.sessions.length > 0 && (
        <Section title={t("交互会话")}>
          <SessionsTable ip={data.ip} sessions={data.sessions} />
        </Section>
      )}

      {data.credentials.length > 0 && (
        <Section title={t("尝试的凭据")}>
          <CredentialsTable ip={data.ip} credentials={data.credentials} href={href} />
        </Section>
      )}

      {data.commands.length > 0 && (
        <Section title={t("执行的命令")}>
          <RankList items={data.commands} keyLabel={t("命令")} color="var(--chart-2)" hrefFor={(k) => href({ command: k })} itemFor={item("command")} onNavigate={drill.close} />
        </Section>
      )}

      {files.length > 0 && (
        <Section title={t("捕获文件")}>
          {files.map((e, i) => {
            const artifact = artifactOf(e)
            return (
              artifact && (
                <ArtifactCard
                  key={`${e.ID}-${artifact.sha256}-${i}`}
                  artifact={artifact}
                  event={e}
                  compact
                  header={
                    <button type="button" onClick={() => drill.openEvent(e)} className="tabular-nums text-muted-foreground hover:text-foreground hover:underline">
                      {dt.format(new Date(e.DateTime))}
                    </button>
                  }
                />
              )
            )
          })}
        </Section>
      )}

      {data.uris.length > 0 && (
        <Section title={t("请求路径")}>
          <RankList items={data.uris} keyLabel={t("请求路径")} hrefFor={(k) => href({ uri: k })} itemFor={item("path")} onNavigate={drill.close} />
        </Section>
      )}

      {(data.userAgents.length > 0 || data.clients.length > 0) && (
        <Section title={t("客户端指纹")}>
          <RankList items={[...data.userAgents, ...data.clients]} keyLabel={t("客户端指纹")} itemFor={item("client")} color="var(--chart-3)" />
        </Section>
      )}

      <Section title={t("最近事件")}>
        <RecentTable events={data.recent} />
        {data.truncated && <CodeBlock className="bg-muted text-muted-foreground">{t("仅汇总了最近的 {n} 条事件", { n: data.recent.length })}</CodeBlock>}
      </Section>
    </div>
  )
}

// The drawer's small tables, all fully loaded, so they sort in the browser.
const TH = "h-auto px-3 py-1.5 text-xs text-muted-foreground"
const TD = "px-3 py-1.5"

const sessionLength = (s: IpSession) => Date.parse(s.end) - Date.parse(s.start)
const SESSION_COLUMNS: SortColumns<IpSession> = {
  turns: { type: "number", value: (s) => s.turns },
  start: { type: "time", value: (s) => s.start },
  user: { type: "text", value: (s) => s.user },
  service: { type: "text", value: (s) => s.service },
  commands: { type: "number", value: (s) => s.commands },
  duration: { type: "number", value: sessionLength },
  driver: { type: "number", value: (s) => s.driver && driverRank(s.driver) },
}
/** The API lists sessions newest first. */
const SESSIONS_DEFAULT: Sort = { key: "start", dir: "desc" }

function SessionsTable({ ip, sessions }: { ip: string; sessions: IpSession[] }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const { rows, sort, onSort } = useSort(sessions, SESSION_COLUMNS, SESSIONS_DEFAULT)
  const drivers = sessions.some((s) => s.driver)
  const head = (column: string, label: string, align?: "right") => (
    <SortHeader column={column} sort={sort} onSort={onSort} align={align} className={TH}>
      {label}
    </SortHeader>
  )
  return (
    <div className="overflow-hidden rounded-md border">
      <Table className="text-xs">
        <TableHeader className="bg-muted/50">
          <TableRow className="hover:bg-transparent">
            {head("turns", t("轮次"))}
            {head("start", t("开始"))}
            {head("user", t("用户名"))}
            {head("service", t("服务"))}
            {head("commands", t("命令"), "right")}
            {head("duration", t("时长"), "right")}
            {drivers && head("driver", t("操作者"))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((s) => (
            <TableRow key={s.id} className="cursor-pointer" onClick={() => drill.openSession(s.id)}>
              <TableCell className={TD}>
                <span className="flex items-center gap-1">
                  <ReplayIcon turns={s.turns} className="size-3.5 text-muted-foreground" />
                  <ItemActions item={sessionItem({ ...s, ip })} />
                </span>
              </TableCell>
              <TableCell className={`${TD} tabular-nums text-muted-foreground`}>
                <button
                  type="button"
                  title={t("会话回放")}
                  className="hover:underline"
                  onClick={(ev) => {
                    ev.stopPropagation()
                    drill.openSession(s.id)
                  }}
                >
                  {relTime(s.start, locale)}
                </button>
              </TableCell>
              <TableCell className={`${TD} max-w-0 truncate font-mono`}>{s.user || "—"}</TableCell>
              <TableCell className={`${TD} max-w-0 truncate text-muted-foreground`} title={s.service}>{s.service}</TableCell>
              <TableCell className={`${TD} text-right tabular-nums`}>{s.commands.toLocaleString(locale)}</TableCell>
              <TableCell className={`${TD} text-right tabular-nums text-muted-foreground`}>{duration(sessionLength(s))}</TableCell>
              {drivers && <TableCell className={TD}>{s.driver && <DriverBadge driver={s.driver} />}</TableCell>}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

const CREDENTIAL_COLUMNS: SortColumns<CredentialCount> = {
  user: { type: "text", value: (c) => c.user },
  password: { type: "text", value: (c) => c.password },
  count: { type: "number", value: (c) => c.count },
}
/** Credentials come most tried first. */
const CREDENTIALS_DEFAULT: Sort = { key: "count", dir: "desc" }

function CredentialsTable({ ip, credentials, href }: { ip: string; credentials: CredentialCount[]; href: (p: Record<string, string>) => string }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const { rows, sort, onSort } = useSort(credentials, CREDENTIAL_COLUMNS, CREDENTIALS_DEFAULT)
  return (
    <div className="overflow-hidden rounded-md border">
      <Table className="text-xs">
        <TableHeader className="bg-muted/50">
          <TableRow className="hover:bg-transparent">
            <SortHeader column="user" sort={sort} onSort={onSort} className={TH}>{t("用户名")}</SortHeader>
            <SortHeader column="password" sort={sort} onSort={onSort} className={TH}>{t("密码")}</SortHeader>
            <SortHeader column="count" sort={sort} onSort={onSort} align="right" className={TH}>{t("次数")}</SortHeader>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((c) => (
            <TableRow key={`${c.user}\0${c.password}`}>
              <TableCell className={`${TD} max-w-0 truncate font-mono`}>
                <Link href={href({ user: c.user, password: c.password })} onClick={drill.close} className="hover:underline">
                  {c.user || "—"}
                </Link>
              </TableCell>
              <TableCell className={`${TD} max-w-0 truncate font-mono`}>{c.password}</TableCell>
              <TableCell className={`${TD} text-right tabular-nums`}><AddToInvestigation item={credentialItem(c.user, c.password, { ip })} className="mr-1.5" />{c.count.toLocaleString(locale)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

const RECENT_COLUMNS: SortColumns<GideonEvent> = {
  time: { type: "time", value: (e) => e.DateTime },
  details: { type: "text", value: eventSummary },
}
const RECENT_DEFAULT: Sort = { key: "time", dir: "desc" }

function RecentTable({ events }: { events: GideonEvent[] }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const { rows, sort, onSort } = useSort(events, RECENT_COLUMNS, RECENT_DEFAULT)
  return (
    <div className="overflow-hidden rounded-md border">
      <Table className="table-fixed text-xs">
        <TableHeader className="bg-muted/50">
          <TableRow className="hover:bg-transparent">
            <SortHeader column="time" sort={sort} onSort={onSort} className={`${TH} w-32`}>{t("时间")}</SortHeader>
            <SortHeader column="details" sort={sort} onSort={onSort} className={TH}>{t("详情")}</SortHeader>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((e, i) => (
            <TableRow key={`${e.ID}-${e.DateTime}-${i}`} className="cursor-pointer" onClick={() => drill.openEvent(e)}>
              <TableCell className={`${TD} tabular-nums text-muted-foreground`}>
                <span className="mr-2 inline-block size-2 rounded-full align-middle" style={{ background: protocolColor(kindOf(e)) }} aria-hidden />
                {relTime(e.DateTime, locale)}
              </TableCell>
              <TableCell className={`${TD} truncate font-mono`}>
                <span className="flex items-center gap-2">
                  <button
                    type="button"
                    className="block min-w-0 flex-1 truncate text-left"
                    onClick={(ev) => {
                      ev.stopPropagation()
                      drill.openEvent(e)
                    }}
                  >
                    <Printable text={eventSummary(e)} />
                  </button>
                  <ItemActions item={eventItem(e)} />
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
