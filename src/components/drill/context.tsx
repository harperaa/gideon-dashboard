"use client"

import { useState } from "react"
import { AnalysisView, EnrichmentView, SandboxAlerts } from "@/components/analysis"
import { ArtifactCard } from "@/components/artifacts"
import { useT } from "@/components/i18n"
import { useLiveEvents } from "@/components/live"
import { StaticAnalysisView } from "@/components/static-analysis"
import { ANNOTATION_MSGS, alertsOf, analysisOf, enrichmentOf, type EventContext } from "@/lib/analysis"
import { readArtifact, type Artifact } from "@/lib/artifacts"
import { useApi } from "@/lib/fetcher"
import { staticOf, type StoredStatic } from "@/lib/static-analysis"
import type { GideonEvent } from "@/lib/types"
import { Section } from "./parts"
import { Reanalyze } from "./reanalyze"

interface Props {
  session?: string
  sha256?: string
  ip?: string
  /** The file the open event is about, shown first. */
  file?: Artifact | null
  /** The open event, when it is itself an analysis of that file; only a newer one is added to it. */
  own?: GideonEvent
  /** The open event shows the alerts of a sandbox run itself. */
  ownAlerts?: boolean
}

/** While a new analysis is awaited: live events may be off, and leave out very large ones. */
const WAIT_POLL_MS = 10_000

/**
 * The open file, and what gideon added about the open item: the analysis of a session,
 * HTTP request or captured file, and the enrichment of its source IP. Shows only what there is.
 */
export function AddedContext(props: Props) {
  const { session, sha256, ip, file, own } = props
  const query = String(new URLSearchParams(Object.entries({ session, sha256, ip }).filter((e): e is [string, string] => !!e[1])))
  return query || file ? <Loaded key={`${query}|${file?.sha256 ?? ""}|${own?.DateTime ?? ""}`} query={query} {...props} /> : null
}

function Loaded({ query, session, sha256, ip, file, own, ownAlerts }: Props & { query: string }) {
  const t = useT()
  // Set while a new analysis of the file is awaited: the time of the newest one before it.
  const [waitingAfter, setWaitingAfter] = useState<string | null>(null)
  const { data, error, reload } = useApi<EventContext>(query ? `/api/insights/context?${query}` : null, waitingAfter === null ? 0 : WAIT_POLL_MS)
  // An analysis is logged after the session it describes has ended.
  useLiveEvents(({ event: e }) => {
    if (!(ANNOTATION_MSGS as readonly string[]).includes(e.Msg)) return
    const about =
      (ip && e.SourceIp === ip && enrichmentOf(e)) ||
      (session && (e.ID === session || analysisOf(e)?.relatedIds.includes(session))) ||
      (sha256 && readArtifact(e.Artifact)?.sha256 === sha256)
    if (about) void reload()
  })
  // Times are RFC 3339 in UTC, which sort as text.
  const loaded = data?.analysis && !(own && data.analysis.DateTime <= own.DateTime) ? data.analysis : null
  const newest = loaded ?? own
  if (waitingAfter !== null && newest && newest.DateTime > waitingAfter) setWaitingAfter(null)

  const analysis = loaded && analysisOf(loaded)
  // gideon's stored report, read again after each new analysis (`after` only makes the address
  // a new one). Until it is here, or without one, what the events carry.
  const { data: stored } = useApi<StoredStatic>(sha256 && (data || error) ? `/api/analyst/artifacts/${sha256}/analysis?after=${encodeURIComponent(newest?.DateTime ?? "")}` : null)
  // The file is the same, so an older static part still holds when the newer event has none.
  const found = stored?.static || (loaded && staticOf(loaded)) || (own && staticOf(own)) || null
  const detonation = data?.detonationAnalysis && analysisOf(data.detonationAnalysis)
  const alerts = !ownAlerts && data?.detonationAnalysis && alertsOf(data.detonationAnalysis)
  const enrichment = data?.enrichment && enrichmentOf(data.enrichment)
  return (
    <>
      {(found || file) && (
        <Section title={found ? t("静态分析") : t("捕获文件")}>
          {found ? <StaticAnalysisView analysis={found} file={file ?? null} /> : file && <ArtifactCard artifact={file} />}
          {/* Not before the known analyses are here, to tell a new one from them. */}
          {sha256 && file?.stored && data && (
            <Reanalyze sha256={sha256} waiting={waitingAfter !== null} onQueued={() => setWaitingAfter(newest?.DateTime ?? "")} />
          )}
        </Section>
      )}
      {error && !data && <p className="px-4 py-3 text-xs text-destructive">{t("加载失败：{error}", { error })}</p>}
      {analysis && (
        <Section title={own ? t("更新的分析") : t("分析")}>
          <AnalysisView analysis={analysis} />
        </Section>
      )}
      {alerts && (
        <Section title={t("沙箱告警")}>
          <SandboxAlerts alerts={alerts} />
        </Section>
      )}
      {detonation && (
        <Section title={t("沙箱运行分析")}>
          <AnalysisView analysis={detonation} />
        </Section>
      )}
      {enrichment && (
        <Section title={t("来源 IP 信息")}>
          <EnrichmentView enrichment={enrichment} />
        </Section>
      )}
    </>
  )
}
