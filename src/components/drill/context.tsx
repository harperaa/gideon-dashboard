"use client"

import { AnalysisView, EnrichmentView } from "@/components/analysis"
import { useT } from "@/components/i18n"
import { useLiveEvents } from "@/components/live"
import { ANNOTATION_MSGS, analysisOf, enrichmentOf, type EventContext } from "@/lib/analysis"
import { readArtifact } from "@/lib/artifacts"
import { useApi } from "@/lib/fetcher"
import { Section } from "./parts"

/**
 * What gideon added about the open item: the analysis of a session, HTTP request or
 * captured file, and the enrichment of its source IP. Shows nothing until there is some.
 */
export function AddedContext({ session, sha256, ip }: { session?: string; sha256?: string; ip?: string }) {
  const want = Object.entries({ session, sha256, ip }).filter((e): e is [string, string] => !!e[1])
  return want.length ? <Loaded key={String(new URLSearchParams(want))} query={String(new URLSearchParams(want))} session={session} sha256={sha256} ip={ip} /> : null
}

function Loaded({ query, session, sha256, ip }: { query: string; session?: string; sha256?: string; ip?: string }) {
  const t = useT()
  const { data, error, reload } = useApi<EventContext>(`/api/insights/context?${query}`)
  // An analysis is logged after the session it describes has ended.
  useLiveEvents(({ event: e }) => {
    if (!(ANNOTATION_MSGS as readonly string[]).includes(e.Msg)) return
    const about =
      (ip && e.SourceIp === ip && enrichmentOf(e)) ||
      (session && (e.ID === session || analysisOf(e)?.relatedIds.includes(session))) ||
      (sha256 && readArtifact(e.Artifact)?.sha256 === sha256)
    if (about) void reload()
  })
  const analysis = data?.analysis && analysisOf(data.analysis)
  const detonation = data?.detonationAnalysis && analysisOf(data.detonationAnalysis)
  const enrichment = data?.enrichment && enrichmentOf(data.enrichment)
  return (
    <>
      {error && !data && <p className="px-4 py-3 text-xs text-destructive">{t("加载失败：{error}", { error })}</p>}
      {analysis && (
        <Section title={t("分析")}>
          <AnalysisView analysis={analysis} />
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
