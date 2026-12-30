"use client"

import { useMemo } from "react"
import Link from "next/link"
import { ArrowUpRightIcon, FileIcon, LogInIcon, LogOutIcon, PlugIcon, PuzzleIcon, RouteIcon, TerminalIcon, UserSearchIcon, WaypointsIcon } from "lucide-react"
import { AnalysisView } from "@/components/analysis"
import { ArtifactCard, ArtifactUrlList } from "@/components/artifacts"
import { DriverBadge, ESTIMATE, SkillBadge } from "@/components/automation-report"
import { GateProof } from "@/components/gate-event"
import { useLiveEvents } from "@/components/live"
import { artifactOf, artifactUrls } from "@/lib/artifacts"
import { gateOf, gateSummary, withGates } from "@/lib/gate"
import { mcpOf, mcpSummary } from "@/lib/mcp"
import { trailOf, trailSummary } from "@/lib/trail"
import { credentialItem, eventItem, sessionItem, valueItem } from "@/lib/notebook/items"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { KnownLine, useKnown } from "@/components/opencti"
import { PulseCount, usePulses } from "@/components/otx"
import type { WithKnown } from "@/lib/opencti"
import type { WithPulses } from "@/lib/otx"
import { Printable } from "@/components/printable"
import { ProtocolBadge } from "@/components/protocol-badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useLocale, useT } from "@/components/i18n"
import { eventsHref } from "@/lib/filters"
import { dateTime, duration } from "@/lib/format"
import { useApi } from "@/lib/fetcher"
import { useSearchQuery, withSearch } from "@/components/search"
import { analysisOf } from "@/lib/analysis"
import { threadHref } from "@/lib/threads/types"
import type { SessionDetail } from "@/lib/types"
import { isMcpOnWeb, LLM_SUFFIX } from "@/lib/protocols"
import { AskAnalyst } from "./ask-analyst"
import { AddedContext } from "./context"
import { useDrill } from "./drill"
import { Fact, GeoLine, Section } from "./parts"

/** Protocols whose sessions gideon's analyst follows. */
const ANALYSED = new Set(["SSH", "TELNET", "HTTP"])

const offset = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `+${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
}

/** Ordered replay of one session: login, every command with its output, logout. */
export function SessionPanel({ id }: { id: string }) {
  const t = useT()
  const locale = useLocale()
  const drill = useDrill()
  const q = useSearchQuery()
  const { data, error, reload } = useApi<SessionDetail & WithPulses & WithKnown>(withSearch(`/api/insights/session?${new URLSearchParams({ id })}`, q))
  const pulses = usePulses(data?.otx)
  const known = useKnown(data?.opencti)
  // A captured file may be logged after the rest of its session.
  useLiveEvents((e) => {
    if (e.event.ID === id && artifactOf(e.event)) void reload()
  })
  const dt = useMemo(() => dateTime(locale), [locale])

  if (error && q && error === "not found") return <p className="p-4 text-sm text-muted-foreground">{t("此会话没有匹配搜索的事件")}</p>
  if (error) return <p className="p-4 text-sm text-destructive">{t("加载失败：{error}", { error })}</p>
  if (!data)
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-16" />
        {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10" />)}
      </div>
    )

  const start = Date.parse(data.start)
  const seen = { time: data.start, ip: data.ip, protocol: data.protocol, service: data.service }
  const commands = data.events.filter((e) => e.Command && !isMcpOnWeb(e)).length
  // The events of an inferred session have no common ID to filter by: its IP, service and time instead.
  const events = eventsHref(data.inferred ? { ip: data.ip, service: data.service, from: start, to: Date.parse(data.end) + 1000, range: "all" } : { session: data.id, range: "all" })
  return (
    <div className="divide-y">
      <div className="space-y-3 px-4 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <ProtocolBadge protocol={data.protocol} />
          <span className="text-sm font-medium">{data.service}</span>
          <span className="text-xs tabular-nums text-muted-foreground">{dt.format(new Date(data.start))}</span>
          <ItemActions item={sessionItem(data)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => drill.openIp(data.ip)}>
            <UserSearchIcon /> <span className="font-mono">{data.ip}</span>
          </Button>
          <AddToInvestigation item={valueItem("ip", data.ip, seen)} />
          <PulseCount pulses={pulses(data.ip)} />
          <KnownLine known={known(data.ip)} />
          {data.ip && (
            <Button size="sm" variant="outline" nativeButton={false} render={<Link href={threadHref(data.ip)} onClick={drill.close} />}>
              <WaypointsIcon /> {t("打开攻击者线索")}
            </Button>
          )}
          <Button size="sm" variant="ghost" nativeButton={false} render={<Link href={events} onClick={drill.close} />}>
            {t("在事件日志中查看")} <ArrowUpRightIcon />
          </Button>
        </div>
        {data.inferred && (
          <p className="text-xs break-all text-muted-foreground">
            {data.sessionId ? <>{t("会话 ID")}: <span className="font-mono"><Printable text={data.sessionId} /></span></> : t("按时间推断：日志中没有会话 ID")}
          </p>
        )}
        {data.driver && data.sophistication && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {t("操作者")} <DriverBadge driver={data.driver} /> <SkillBadge skill={data.sophistication} named /> ({t(ESTIMATE)})
          </div>
        )}
        <GeoLine geo={data.geo} />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Fact label={t("用户名")} value={data.user || "—"} mono />
          <Fact label={t("密码")} value={<>{data.password || "—"} <AddToInvestigation item={credentialItem(data.user, data.password, seen)} /></>} mono />
          <Fact label={t("执行命令")} value={commands.toLocaleString(locale)} />
          <Fact label={t("时长")} value={duration(Date.parse(data.end) - start)} />
        </div>
        {data.client && <p className="font-mono text-xs text-muted-foreground">{data.client} <AddToInvestigation item={valueItem("client", data.client, seen)} /></p>}
      </div>

      <AddedContext session={data.inferred ? undefined : data.id} ip={data.ip} />
      {!!data.analyses?.length && (
        <Section title={t("分析")}>
          {data.analyses.map((e, i) => {
            const analysis = analysisOf(e)
            return analysis && <AnalysisView key={i} analysis={analysis} />
          })}
        </Section>
      )}
      {!data.inferred && ANALYSED.has(data.protocol.toUpperCase().replace(LLM_SUFFIX, "")) && <AskAnalyst sessionId={data.id} />}

      <Section title={t("会话时间线")}>
        <ol className="relative space-y-3 border-l pl-5">
          {withGates(data.events, data.gates ?? []).map((e, i) => {
            const artifact = artifactOf(e)
            const gate = gateOf(e)
            const trail = trailOf(e)
            // One line says what these are; they are no request or input of their own.
            const step = gate ? gateSummary(gate, t) : trail ? trailSummary(trail, t) : ""
            const mcp = mcpOf(e)
            // The name of a message is no input; with a reply of the decoy it stands above that.
            const command = mcp && !e.CommandOutput ? "" : e.Command
            const Icon = gate ? PuzzleIcon : trail ? RouteIcon : mcp ? PlugIcon : artifact ? FileIcon : e.Status === "Start" ? LogInIcon : e.Status === "End" ? LogOutIcon : TerminalIcon
            return (
              <li key={`${e.DateTime}-${i}`} className="relative">
                <span className="absolute top-0.5 -left-[27px] flex size-5 items-center justify-center rounded-full border bg-background">
                  <Icon className="size-3 text-muted-foreground" />
                </span>
                <button type="button" onClick={() => drill.openEvent(e)} className="block w-full text-left">
                  {/* Room for the star and "+", which can't be inside the button. */}
                  <div className="flex min-h-5 items-center gap-2 pr-14 text-[11px] text-muted-foreground tabular-nums">
                    <span className="font-mono">{offset(Date.parse(e.DateTime) - start)}</span>
                    <span>{gate ? t("推理关卡") : trail ? t("凭据踪迹") : mcp ? t("MCP 客户端") : e.Msg}</span>
                  </div>
                  {mcp && <div className="mt-1 text-xs break-words"><Printable text={mcpSummary(mcp, t)} /></div>}
                  {step && <div className="mt-1 text-xs break-words"><Printable text={step} /></div>}
                  {!step && e.RequestURI && (
                    <div className="mt-1 font-mono text-xs break-all">
                      {e.HTTPMethod} <Printable text={e.RequestURI} />
                    </div>
                  )}
                  {command ? (
                    <div className="mt-1 overflow-hidden rounded-md bg-zinc-950 font-mono text-xs text-zinc-100 ring-1 ring-foreground/10 hover:ring-chart-1/60">
                      <div className="px-3 py-1.5 break-all whitespace-pre-wrap">
                        {!mcp && !isMcpOnWeb(e) && <span className="text-emerald-400 select-none">$ </span>}
                        <Printable text={command} escapedClassName="text-zinc-500" />
                      </div>
                      {e.CommandOutput && (
                        <div className="border-t border-white/10 px-3 py-1.5 break-all whitespace-pre-wrap text-zinc-400">
                          <Printable text={e.CommandOutput} multiline escapedClassName="text-zinc-600" />
                        </div>
                      )}
                    </div>
                  ) : (
                    !artifact &&
                    !step &&
                    e.Status !== "End" &&
                    (e.User || e.Password) && (
                      <div className="mt-1 font-mono text-xs">
                        <Printable text={e.User} /> / <Printable text={e.Password} />
                      </div>
                    )
                  )}
                </button>
                <ItemActions item={eventItem(e)} className="absolute top-0 right-0" />
                {gate && <div className="mt-1"><GateProof gate={gate} /></div>}
                {/* Outside the button: these have copy buttons and selectable text of their own. */}
                {artifact && <ArtifactCard artifact={artifact} event={e} className="mt-1" />}
                <ArtifactUrlList urls={artifactUrls(e)} event={e} className="mt-1" />
              </li>
            )
          })}
        </ol>
      </Section>
    </div>
  )
}
