"use client"

import { useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { CheckIcon, CopyIcon, FilterIcon, PlayIcon, UserSearchIcon, WaypointsIcon } from "lucide-react"
import { ArtifactUrlList } from "@/components/artifacts"
import { BaitBadge } from "@/components/bait-badge"
import { CanaryBadge, CanaryView } from "@/components/canary-event"
import { GateBadge, GateView } from "@/components/gate-event"
import { McpView, ReplySourceView } from "@/components/mcp-event"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { ItemActions } from "@/components/notebook/star-toggle"
import { ProtocolBadge } from "@/components/protocol-badge"
import { AnalysisView, EnrichmentView, SandboxAlerts } from "@/components/analysis"
import { RefusedView, TrailBadge, TrailView } from "@/components/trail-event"
import { ARTIFACT_ANALYSIS_MSG, alertsOf, analysisOf, enrichmentOf } from "@/lib/analysis"
import { isSha256 } from "@/lib/analyst"
import { artifactUrls, readArtifact } from "@/lib/artifacts"
import { canaryOf } from "@/lib/canary"
import { gateOf } from "@/lib/gate"
import { mcpOf } from "@/lib/mcp"
import { kindOf } from "@/lib/protocols"
import { refusedOf } from "@/lib/refused"
import { replySourceOf } from "@/lib/reply-source"
import { trailOf } from "@/lib/trail"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useLocale, useT } from "@/components/i18n"
import { eventsHref } from "@/lib/filters"
import { dateTime } from "@/lib/format"
import { credentialItem, eventItem, seenIn, sessionItem, valueItem } from "@/lib/notebook/items"
import type { ItemInput } from "@/lib/notebook/types"
import { staticOf } from "@/lib/static-analysis"
import { threadHref, threadSearchHref } from "@/lib/threads/types"
import type { GideonEvent } from "@/lib/types"
import { AskAnalyst } from "./ask-analyst"
import { AddedContext } from "./context"
import { useDrill } from "./drill"
import { CodeBlock, Section } from "./parts"
import { RelatedToEvent } from "./related"

/** Field groups shown in order; anything not listed lands in "Other". */
const GROUPS: { title: string; fields: (keyof GideonEvent)[] }[] = [
  { title: "基本信息", fields: ["DateTime", "Protocol", "Status", "Msg", "Severity", "Description", "Handler"] },
  { title: "来源", fields: ["SourceIp", "SourcePort", "RemoteAddr"] },
  { title: "认证", fields: ["User", "Password", "Client"] },
  { title: "命令", fields: ["Command", "CommandRaw", "CommandOutput"] },
  { title: "HTTP", fields: ["HTTPMethod", "RequestURI", "HostHTTPRequest", "UserAgent", "Headers", "HeadersMap", "Cookies", "Body"] },
]
const BLOCK_FIELDS = new Set<string>(["Command", "CommandRaw", "CommandOutput", "Body", "HeadersMap", "Metadata", "Headers", "Artifact", "ArtifactURLs", "Analysis", "Static", "Enrichment", "Detonation", "Alerts", "Canary", "Gate", "Trail", "MCP"])

const present = (v: unknown) => v !== "" && v != null && !(typeof v === "object" && Object.keys(v as object).length === 0)
const show = (v: unknown) => (typeof v === "object" ? JSON.stringify(v, null, 2) : String(v))

/** What a field is in an investigation, if anything; shown beside its value. */
function fieldItem(e: GideonEvent, field: string, inSession: boolean): ItemInput | null {
  const seen = seenIn(e)
  switch (field) {
    case "SourceIp":
      return valueItem("ip", e.SourceIp, seen)
    case "ID":
      return inSession ? sessionItem({ id: e.ID, ip: e.SourceIp, protocol: kindOf(e), service: e.Description, start: e.DateTime }) : null
    case "User":
      return e.Password ? null : credentialItem(e.User, "", seen)
    case "Password":
      return credentialItem(e.User, e.Password, seen)
    case "Client":
      return valueItem("client", e.Client, seen)
    case "UserAgent":
      return valueItem("client", e.UserAgent, seen)
    case "Command":
      return valueItem("command", e.Command, seen)
    case "RequestURI":
      return valueItem("path", e.RequestURI, seen)
    default:
      return null
  }
}

/** Every field of one event, grouped, with pivots to the IP, the session and similar events. */
export function EventPanel({ event: annotated }: { event: GideonEvent }) {
  // Fields below are the raw log event; the derived kind (SSH-LLM, …) shows as the badge.
  const event: GideonEvent = { ...annotated }
  delete event.Kind
  const kind = kindOf(annotated)
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  const drill = useDrill()
  const [copied, setCopied] = useState(false)
  const dt = useMemo(() => dateTime(locale), [locale])

  // The file itself: captured in this event, or the one an analysis is about.
  const artifact = readArtifact(event.Artifact)
  const analysis = analysisOf(event)
  // The analysis of a file, with what was found in it (staticOf).
  const fileAnalysis = !!analysis && event.Msg === ARTIFACT_ANALYSIS_MSG
  const alerts = alertsOf(event)
  const enrichment = enrichmentOf(event)
  const canary = canaryOf(event)
  const gate = gateOf(event)
  const trail = trailOf(event)
  const refused = refusedOf(event)
  const mcp = mcpOf(event)
  const replySource = replySourceOf(event)
  const fileHash = artifact && isSha256(artifact.sha256) ? artifact.sha256 : undefined
  // Only what gideon analyses; the session itself is asked about in its replay.
  const askSession = !artifact && event.ID && (event.Protocol.toUpperCase() === "HTTP" || analysis) ? event.ID : undefined
  const urls = artifactUrls(event)
  const listed = new Set(GROUPS.flatMap((g) => g.fields as string[]))
  // Shown in their own sections; anything malformed stays under "Other" as raw JSON.
  if (artifact) listed.add("Artifact")
  if (analysis) listed.add("Analysis")
  if (fileAnalysis && staticOf(event)) listed.add("Static")
  if (alerts) listed.add("MaxSeverity")
  if (alerts && alerts.alerts.length === (event.Alerts as unknown[] | undefined)?.length) listed.add("Alerts")
  if (enrichment) listed.add("Enrichment")
  if (canary) listed.add("Canary")
  if (gate) listed.add("Gate")
  if (trail) listed.add("Trail")
  if (mcp) listed.add("MCP")
  if (replySource) listed.add("ReplySource")
  if (Array.isArray(event.ArtifactURLs) && urls.length === event.ArtifactURLs.length) listed.add("ArtifactURLs")
  const groups = [
    ...GROUPS.map((g) => ({ title: g.title, entries: g.fields.filter((f) => present(event[f])).map((f) => [f, event[f]] as const) })),
    { title: "其他", entries: Object.entries(event).filter(([k, v]) => !listed.has(k) && present(v)) },
  ].filter((g) => g.entries.length)

  const inSession = event.Status === "Start" || event.Status === "Interaction" || event.Status === "End"
  const go = (params: Record<string, string>) => {
    drill.close()
    router.push(eventsHref({ ...params, range: "all" }))
  }
  const copy = async () => {
    await navigator.clipboard?.writeText(JSON.stringify(event, null, 2)).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="divide-y">
      <div className="space-y-3 px-4 py-4">
        <div className="flex flex-wrap items-center gap-2">
          {kind && <ProtocolBadge protocol={kind} />}
          <Badge variant="outline" className="text-[11px]">{event.Status}</Badge>
          <BaitBadge event={event} />
          <CanaryBadge event={event} />
          <GateBadge event={event} />
          <TrailBadge event={event} />
          <span className="text-xs tabular-nums text-muted-foreground">{dt.format(new Date(event.DateTime))}</span>
          <ItemActions item={eventItem(annotated)} />
        </div>
        <div className="flex flex-wrap gap-2">
          {event.SourceIp && (
            <Button size="sm" variant="outline" onClick={() => drill.openIp(event.SourceIp)}>
              <UserSearchIcon /> {t("攻击者画像")}
            </Button>
          )}
          {inSession && event.ID && (
            <Button size="sm" variant="outline" onClick={() => drill.openSession(event.ID)}>
              <PlayIcon /> {t("会话回放")}
            </Button>
          )}
          {/* The analysis of a file has no source IP: the attackers who left that file. */}
          {(event.SourceIp || fileHash) && (
            <Button size="sm" variant="outline" onClick={() => { drill.close(); router.push(event.SourceIp ? threadHref(event.SourceIp) : threadSearchHref(fileHash!)) }}>
              <WaypointsIcon /> {t("打开攻击者线索")}
            </Button>
          )}
          {event.SourceIp && (
            <Button size="sm" variant="ghost" onClick={() => go({ ip: event.SourceIp })}>
              <FilterIcon /> {t("该 IP 的全部事件")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={copy}>
            {copied ? <CheckIcon /> : <CopyIcon />} {t("复制 JSON")}
          </Button>
        </div>
      </div>
      {canary && (
        <Section title={t("诱饵令牌")}>
          <CanaryView canary={canary} seen={seenIn(annotated)} />
        </Section>
      )}
      {gate && (
        <Section title={t("推理关卡")}>
          <GateView gate={gate} />
        </Section>
      )}
      {trail && (
        <Section title={t("凭据踪迹")}>
          <TrailView trail={trail} />
        </Section>
      )}
      {refused && (
        <Section title={t("被拒绝的模型调用")}>
          <RefusedView call={refused} />
        </Section>
      )}
      {mcp && (
        <Section title={t("MCP 客户端")}>
          <McpView client={mcp} />
        </Section>
      )}
      {replySource && (
        <Section title={t("回复来源")}>
          <ReplySourceView source={replySource} />
        </Section>
      )}
      {/* First the file itself, above its analysis. */}
      <AddedContext
        session={analysis || artifact ? undefined : event.ID}
        sha256={analysis && !fileAnalysis ? undefined : fileHash}
        ip={enrichment ? undefined : event.SourceIp}
        file={artifact}
        own={fileAnalysis ? event : undefined}
        ownAlerts={!!alerts}
      />
      {alerts && (
        <Section title={t("沙箱告警")}>
          <SandboxAlerts alerts={alerts} />
        </Section>
      )}
      {analysis && (
        <Section title={t("分析")}>
          <AnalysisView analysis={analysis} />
        </Section>
      )}
      {enrichment && (
        <Section title={t("来源 IP 信息")}>
          <EnrichmentView enrichment={enrichment} />
        </Section>
      )}
      {(askSession || fileHash) && <AskAnalyst sessionId={askSession} sha256={fileHash} />}
      {urls.length > 0 && (
        <Section title={t("命令中的下载地址")}>
          <ArtifactUrlList urls={urls} event={annotated} />
        </Section>
      )}
      <RelatedToEvent key={`${event.ID}|${event.DateTime}|${artifact?.sha256 ?? ""}`} event={event} />
      {groups.map((g) => (
        <Section key={g.title} title={t(g.title)}>
          <dl className="space-y-2 text-sm">
            {g.entries.map(([k, v]) => {
              const item = fieldItem(annotated, k, inSession)
              const add = item && <AddToInvestigation item={item} className="ml-1" />
              return BLOCK_FIELDS.has(k) ? (
                <div key={k} className="space-y-1">
                  <dt className="font-mono text-[11px] text-muted-foreground">{k}{add}</dt>
                  <dd>
                    <CodeBlock>{show(v)}</CodeBlock>
                  </dd>
                </div>
              ) : (
                <div key={k} className="grid grid-cols-[8.5rem_1fr] gap-3">
                  <dt className="font-mono text-[11px] leading-5 text-muted-foreground">{k}</dt>
                  <dd className="font-mono text-xs leading-5 break-all whitespace-pre-wrap">{show(v)}{add}</dd>
                </div>
              )
            })}
          </dl>
        </Section>
      ))}
    </div>
  )
}
