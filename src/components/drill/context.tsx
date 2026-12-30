"use client"

import { useEffect, useState } from "react"
import { AnalysisView, EnrichmentView, SandboxAlerts } from "@/components/analysis"
import { ArtifactCard } from "@/components/artifacts"
import { useT } from "@/components/i18n"
import { useLiveEvents } from "@/components/live"
import { KnownSection, useKnown } from "@/components/opencti"
import { StaticAnalysisView } from "@/components/static-analysis"
import { ANNOTATION_MSGS, alertsOf, analysisOf, enrichmentOf, type EventContext } from "@/lib/analysis"
import { REANALYZE_ERRORS } from "@/lib/analyst"
import { readArtifact, type Artifact } from "@/lib/artifacts"
import { useApi } from "@/lib/fetcher"
import type { WithKnown } from "@/lib/opencti"
import { staticOf, type StoredStatic } from "@/lib/static-analysis"
import type { GideonEvent } from "@/lib/types"
import { Section } from "./parts"
import { Reanalyze, type WaitState } from "./reanalyze"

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

/** While a new analysis is awaited. gideon logs no event for one that failed, so its stored report is what tells. */
const REPORT_POLL_MS = 5_000
/** The event with the model's text comes later; live events may be off, and leave out very large ones. */
const EVENT_POLL_MS = 10_000
const WAIT_MS = 120_000

/** A requested analysis, with what was known when it was requested. */
interface Wait {
  started: number
  event: string
  /** Null when the report could not be read then: the first one that can be is taken as the old one. */
  analyzedAt: string | null
  state: WaitState
}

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
  const [wait, setWait] = useState<Wait | null>(null)
  const { data, error, reload } = useApi<EventContext & WithKnown>(query ? `/api/insights/context?${query}` : null, wait && wait.state !== "expired" ? EVENT_POLL_MS : 0)
  const known = useKnown(data?.opencti)
  // Closing the panel ends this, and the polling with it.
  const started = wait?.started
  useEffect(() => {
    if (started === undefined) return
    const timer = setTimeout(() => setWait((w) => (w?.state === "waiting" ? { ...w, state: "expired" } : null)), WAIT_MS)
    return () => clearTimeout(timer)
  }, [started])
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
  if (wait && newest && newest.DateTime > wait.event) setWait(null)

  const analysis = loaded && analysisOf(loaded)
  // gideon's stored report, read again after each new analysis (`after` only makes the address
  // a new one). Until it is here, or without one, what the events carry.
  const { data: stored, error: storedError } = useApi<StoredStatic>(
    sha256 && (data || error) ? `/api/analyst/artifacts/${sha256}/analysis?after=${encodeURIComponent(newest?.DateTime ?? "")}` : null,
    wait?.state === "waiting" ? REPORT_POLL_MS : 0,
  )
  const analyzedAt = stored ? (stored.static?.analyzedAt ?? "") : null
  if (wait?.state === "waiting" && analyzedAt !== null && analyzedAt !== wait.analyzedAt) {
    if (wait.analyzedAt === null) setWait({ ...wait, analyzedAt })
    else if (analyzedAt) setWait({ ...wait, state: "renewed" })
  }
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
          {stored?.problem && <p className="text-xs text-destructive">{t(REANALYZE_ERRORS[stored.problem])}</p>}
          {/* Not before the known analyses are here, to tell a new one from them. */}
          {sha256 && file?.stored && data && (stored || storedError) && (
            <Reanalyze sha256={sha256} wait={wait?.state} onQueued={() => setWait({ started: Date.now(), event: newest?.DateTime ?? "", analyzedAt, state: "waiting" })} />
          )}
        </Section>
      )}
      {sha256 && <KnownSection known={known(sha256)} />}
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
