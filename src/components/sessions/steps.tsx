"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { ArrowRightIcon, ArrowUpRightIcon } from "lucide-react"
import { RiskBadge } from "@/components/analysis"
import { ArtifactCard, ArtifactUrlList } from "@/components/artifacts"
import { AttackChips } from "@/components/attack"
import { DriverBadge } from "@/components/automation-report"
import { useDrill } from "@/components/drill/drill"
import { GateBadge } from "@/components/gate-event"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { Printable } from "@/components/printable"
import { SimpleSelect } from "@/components/simple-select"
import { TrailBadge } from "@/components/trail-event"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { analysisOf } from "@/lib/analysis"
import { artifactOf, artifactUrls, readArtifact } from "@/lib/artifacts"
import { eventSummary } from "@/lib/event-sort"
import { useApi } from "@/lib/fetcher"
import { dateTime } from "@/lib/format"
import { eventItem, sessionItem, valueItem } from "@/lib/notebook/items"
import { kindOf, protocolColor } from "@/lib/protocols"
import { isStage, RULES, STAGE_LABELS, STAGES, type Stage } from "@/lib/threads/stages"
import { isOff, threadHref, threadParams, type LoginLink, type SharedValue, type Step, type ThreadFilter, type ThreadPage, type ThreadsOff } from "@/lib/threads/types"
import type { GideonEvent } from "@/lib/types"
import { ServiceName, usePages } from "./ranked"
import { ruleAbout, StageBadge, StageIcon } from "./stages"

/** The files of one hash on the artifacts page. */
const artifactsHref = (sha256: string) => `/artifacts?${new URLSearchParams({ range: "all", q: sha256 })}`

/** Every event of the thread in time order across services, with the stages each one shows. */
export function Steps({ filter }: { filter: ThreadFilter }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const dt = useMemo(() => dateTime(locale), [locale])
  const [stage, setStage] = useState("")
  const query = threadParams(filter)
  if (stage) query.set("only", stage)
  const { data, error, pager } = usePages<Step>("/api/threads/events", query.toString(), 50, 30_000)
  return (
    <div className="space-y-2">
      <SimpleSelect
        value={stage}
        onChange={(v) => setStage(isStage(v) ? v : "")}
        options={[{ value: "", label: t("全部阶段") }, ...STAGES.map((s) => ({ value: s, label: t(STAGE_LABELS[s]) }))]}
        className="w-44"
      />
      {error && <p role="alert" className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="w-40">{t("时间")}</TableHead>
              <TableHead className="hidden w-48 md:table-cell">{t("服务")}</TableHead>
              <TableHead>{t("详情")}</TableHead>
              <TableHead className="w-56">{t("阶段")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.items.length === 0 && (
              <TableRow><TableCell colSpan={4} className="h-16 text-center text-muted-foreground">{t("没有匹配的事件")}</TableCell></TableRow>
            )}
            {data?.items.map(({ event: e, stages, rules }, i) => (
              <TableRow key={`${e.ID} ${e.DateTime} ${i}`} className="cursor-pointer" onClick={() => drill.openEvent(e)}>
                <TableCell className="relative text-xs whitespace-nowrap tabular-nums text-muted-foreground">
                  <span className="absolute inset-y-1 left-0 w-0.5 rounded-full" style={{ background: protocolColor(kindOf(e)) }} aria-hidden />
                  {dt.format(new Date(e.DateTime))}
                </TableCell>
                <TableCell className="hidden max-w-48 truncate text-xs text-muted-foreground md:table-cell"><Printable text={e.Description || kindOf(e)} /></TableCell>
                <TableCell className="max-w-0 min-w-48">
                  <span className="flex items-center gap-2">
                    <button type="button" className="block min-w-0 flex-1 truncate text-left font-mono text-xs hover:underline" onClick={(ev) => { ev.stopPropagation(); drill.openEvent(e) }}>
                      <Printable text={eventSummary(e, t)} />
                    </button>
                    <GateBadge event={e} compact />
                    <TrailBadge event={e} compact />
                    <ItemActions item={eventItem(e)} />
                  </span>
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap gap-1">
                    {stages.map((s) => <StageBadge key={s} stage={s} title={rules.filter((id) => RULES.some((r) => r.id === id && r.stage === s)).map((id) => t(ruleAbout(id))).join("; ")} />)}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {pager}
    </div>
  )
}

/** Files the attacker left and what the analyst said, for the whole thread. */
export function Findings({ filter }: { filter: ThreadFilter }) {
  const t = useT()
  const url = (only: string) => {
    const query = threadParams(filter)
    query.set("only", only)
    return `/api/threads/events?${query}&pageSize=20`
  }
  const uploads = useApi<ThreadPage<Step> | ThreadsOff>(url("upload"), 60_000).data
  const verdicts = useApi<ThreadPage<Step> | ThreadsOff>(url("verdict"), 60_000).data
  // One card per file, however often it was captured.
  const files = new Map<string, GideonEvent>()
  const urls = new Set<string>()
  for (const { event } of uploads && !isOff(uploads) ? uploads.items : []) {
    const file = artifactOf(event)
    if (file && !files.has(file.sha256)) files.set(file.sha256, event)
    for (const u of artifactUrls(event)) urls.add(u)
  }
  const analyses = new Set((verdicts && !isOff(verdicts) ? verdicts.items : []).map((s) => s.event))
  if (!files.size && !urls.size && !analyses.size) return null
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {(files.size > 0 || urls.size > 0) && (
        <section className="space-y-2 rounded-xl border bg-card p-4">
          <h2 className="text-sm font-semibold">{t("上传的文件")}</h2>
          {[...files].map(([sha256, event]) => (
            <ArtifactCard
              key={sha256}
              artifact={artifactOf(event)!}
              event={event}
              compact
              header={
                <Link href={artifactsHref(sha256)} className="inline-flex items-center gap-0.5 font-medium hover:underline">
                  {t("在捕获文件中查看")} <ArrowUpRightIcon className="size-3" />
                </Link>
              }
            />
          ))}
          <ArtifactUrlList urls={[...urls]} />
        </section>
      )}
      {analyses.size > 0 && (
        <section className="space-y-2 rounded-xl border bg-card p-4">
          <h2 className="text-sm font-semibold">{t("分析结论")}</h2>
          {[...analyses].map((e, i) => <Verdict key={i} event={e} />)}
        </section>
      )}
    </div>
  )
}

function Verdict({ event }: { event: GideonEvent }) {
  const t = useT()
  const drill = useDrill()
  const a = analysisOf(event)
  if (!a) return null
  const file = readArtifact(event.Artifact)
  return (
    <div className="relative space-y-2 rounded-lg border bg-muted/30 px-3 py-2 hover:border-ring">
      <ItemActions item={eventItem(event)} className="absolute top-2 right-2" />
      <button type="button" onClick={() => drill.openEvent(event)} className="block w-full space-y-1 text-left">
        <span className="flex flex-wrap items-center gap-2 pr-14 text-xs text-muted-foreground">
          <RiskBadge risk={a.risk} />
          <Printable text={file ? file.sha256.slice(0, 16) : event.Description} />
        </span>
        <span className="line-clamp-3 text-sm break-words"><Printable text={a.rulesOnly ? t("仅按规则分析，未使用语言模型") : a.ok ? a.summary || "–" : t("模型分析不可用")} /></span>
      </button>
      {/* Outside the button: each ID is a button of its own. */}
      {a.techniques.length > 0 && <AttackChips ids={a.techniques} max={8} />}
    </div>
  )
}

/** Logins and the shell session each one led to; both open on their own. */
export function LoginLinks({ ip, links, more }: { ip: string; links: LoginLink[]; more: number }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const dt = useMemo(() => dateTime(locale), [locale])
  const open = (label: string, stage: Stage, { id, at }: { id: string; at: number }, { service, user }: LoginLink) => (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="outline" onClick={() => drill.openSession(id)}>
        <StageIcon stage={stage} /> {label} <span className="tabular-nums text-muted-foreground">{dt.format(at)}</span>
      </Button>
      <ItemActions item={sessionItem({ id, ip, user, protocol: service.kind, service: service.name, start: at })} />
    </span>
  )
  return (
    <>
      <p className="text-xs text-muted-foreground">{t("同一 IP 在同一服务上登录后一分钟内开始的 shell 会话。按时间关联，两个会话不会合并。")}</p>
      <ul className="max-h-80 divide-y overflow-y-auto">
        {links.map((link) => (
          <li key={`${link.login.id} ${link.shell.id}`} data-slot="login-link" className="flex flex-wrap items-center gap-2 py-2 text-xs">
            {open(t("登录"), "credentials", link.login, link)}
            <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
            {open("shell", "execute", link.shell, link)}
            {link.shell.driver && <DriverBadge driver={link.shell.driver} />}
            <ServiceName service={link.service} />
            {link.user && <span className="font-mono break-all"><Printable text={link.user} /></span>}
          </li>
        ))}
      </ul>
      {more > 0 && <p className="text-xs text-muted-foreground">{t("还有 {n} 个较早的未显示，请放大时间线查看", { n: more.toLocaleString(locale) })}</p>}
    </>
  )
}

const SHARED_LABELS: Record<SharedValue["kind"], string> = { userAgent: "User-Agent", client: "客户端", credential: "凭据" }

/** Values other source IPs used too: a hint, shown and never merged. */
export function Shared({ ip }: { ip: string }) {
  const t = useT()
  const { data } = useApi<{ items: SharedValue[] } | ThreadsOff>(`/api/threads/related?${new URLSearchParams({ ip })}`)
  if (!data || isOff(data) || !data.items.length) return null
  return (
    <section className="space-y-2 rounded-xl border bg-card p-4">
      <h2 className="text-sm font-semibold">{t("可能相关的来源")}</h2>
      <p className="text-xs text-muted-foreground">{t("其他 IP 使用过的相同客户端或凭据，少见的在前。这只是线索，不代表是同一攻击者，也不会合并。")}</p>
      <ul className="divide-y">
        {data.items.map((s, i) => (
          <li key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-xs">
            <span className="w-24 shrink-0 text-muted-foreground">{t(SHARED_LABELS[s.kind])}</span>
            <span className="min-w-0 flex-1 basis-64 font-mono break-all">
              <Printable text={s.value} />
              {/* A credential is joined to one text here, so the pair can't be told apart. */}
              {s.kind !== "credential" && <AddToInvestigation item={valueItem("client", s.value, { ip })} className="ml-1" />}
            </span>
            <span className="text-muted-foreground">{t("{n} 个其他 IP", { n: s.ips })}</span>
            <span className="flex flex-wrap gap-x-2 font-mono">
              {s.sample.map((other) => (
                <span key={other} className="inline-flex items-center">
                  <Link href={threadHref(other)} className="hover:text-chart-1 hover:underline"><Printable text={other} /></Link>
                  <AddToInvestigation item={valueItem("ip", other)} />
                </span>
              ))}
              {s.ips > s.sample.length && "…"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
