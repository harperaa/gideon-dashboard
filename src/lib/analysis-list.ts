// The list of analyses: its kinds and sortable columns, shared by the Analyst page and
// /api/analyses (which sorts the whole filtered set before paginating).
import { ARTIFACT_ANALYSIS_MSG, DETONATION_ANALYSIS_MSG, SESSION_ANALYSIS_MSG, analysisOf } from "@/lib/analysis"
import { readArtifact } from "@/lib/artifacts"
import { parseSort, type Sort, type SortType, type SortValue } from "@/lib/sort"
import { staticScore } from "@/lib/static-analysis"
import type { GideonEvent } from "@/lib/types"

/** `kind` URL parameter -> the events it selects, with its (Chinese key) label. */
export const ANALYSIS_KINDS = {
  session: { msg: SESSION_ANALYSIS_MSG, label: "会话" },
  artifact: { msg: ARTIFACT_ANALYSIS_MSG, label: "捕获文件" },
  detonation: { msg: DETONATION_ANALYSIS_MSG, label: "沙箱运行" },
} as const
export type AnalysisKind = keyof typeof ANALYSIS_KINDS
const KINDS = Object.keys(ANALYSIS_KINDS) as AnalysisKind[]

export const analysisKind = (e: Pick<GideonEvent, "Msg">) => KINDS.find((k) => ANALYSIS_KINDS[k].msg === e.Msg) ?? null

/** The `Msg` values of one kind; all of them for anything else. */
export const analysisMsgs = (kind: string | null): string[] => KINDS.filter((k) => !KINDS.includes(kind as AnalysisKind) || k === kind).map((k) => ANALYSIS_KINDS[k].msg)

export const ANALYSIS_SORT_TYPES = {
  time: "time",
  kind: "text",
  risk: "number",
  score: "number",
  summary: "text",
  intent: "text",
  source: "ip",
} as const satisfies Record<string, SortType>
export type AnalysisSortKey = keyof typeof ANALYSIS_SORT_TYPES

export const ANALYSIS_DEFAULT_SORT: Sort = { key: "time", dir: "desc" }

export const parseAnalysisSort = (sp: URLSearchParams): Sort | null => parseSort(ANALYSIS_SORT_TYPES, sp.get("sort"), sp.get("dir"), ANALYSIS_DEFAULT_SORT)

/** What the analysis is about: a source IP, or the hash of a file. */
export const analysisSubject = (e: GideonEvent) => ({ ip: e.SourceIp ?? "", sha256: readArtifact(e.Artifact)?.sha256 ?? "" })

export function analysisSortValue(key: AnalysisSortKey, e: GideonEvent): SortValue {
  switch (key) {
    case "time":
      return e.DateTime
    case "kind":
      return analysisKind(e)
    case "risk": {
      // A missing or unknown level sorts as empty, so last.
      const level = ["low", "medium", "high"].indexOf(analysisOf(e)?.risk ?? "")
      return level < 0 ? null : level
    }
    case "score":
      return staticScore(e)
    case "summary":
      return analysisOf(e)?.summary
    case "intent":
      return analysisOf(e)?.intent
    case "source": {
      const { ip, sha256 } = analysisSubject(e)
      return ip || sha256
    }
  }
}
