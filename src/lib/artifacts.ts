// Captured files ("artifacts") and the download URLs seen in commands. Both come from the
// log as unchecked JSON, so every field is checked here before anything uses it.
//
// File names, types and URLs are attacker-controlled: they are only ever shown as text,
// never as links. A hash leaves only to be looked up: at the OpenCTI server that the owner set
// (lib/server/opencti), or at OTX before it is offered for sharing. And when the owner shares it
// (lib/server/share).
import { isAnnotation } from "@/lib/analysis"
import type { GideonEvent } from "@/lib/types"
import { kindOf } from "@/lib/protocols"
import { parseSort, type Sort, type SortType, type SortValue } from "@/lib/sort"
import { formatBytes } from "@/lib/turns"

/** `Msg` of the event gideon logs per captured file, next to the event it belongs to. */
export const ARTIFACT_MSG = "Artifact captured"

export interface Artifact {
  sha256: string
  /** Not in every log. */
  sha1?: string
  /** Empty when missing. */
  md5: string
  ssdeep: string
  size: number | null
  mimeType: string
  /** Where the file came from: http_body, http_upload, inline_payload, scp_upload, ftp_upload, … */
  source: string
  truncated: boolean | null
  stored: boolean | null
  /** Any newer fields, as text. */
  other: [string, string][]
}

const KNOWN = new Set(["SHA256", "SHA1", "MD5", "SSDeep", "Size", "MimeType", "Source", "Truncated", "Stored"])
const str = (v: unknown) => (typeof v === "string" ? v : "")
const bool = (v: unknown) => (typeof v === "boolean" ? v : null)

/**
 * The captured file an event reports, or null (including for a malformed one). An
 * analysis of a file names it too, but isn't another capture.
 */
export const artifactOf = (e: Pick<GideonEvent, "Artifact"> & { Msg?: string }): Artifact | null => (isAnnotation(e) ? null : readArtifact(e.Artifact))

/** An `Artifact` field, checked. */
export function readArtifact(a: unknown): Artifact | null {
  if (typeof a !== "object" || a === null || Array.isArray(a)) return null
  const r = a as Record<string, unknown>
  if (typeof r.SHA256 !== "string" || !r.SHA256) return null
  return {
    sha256: r.SHA256,
    ...(str(r.SHA1) ? { sha1: str(r.SHA1) } : {}),
    md5: str(r.MD5),
    ssdeep: str(r.SSDeep),
    size: typeof r.Size === "number" && Number.isFinite(r.Size) && r.Size >= 0 ? r.Size : null,
    mimeType: str(r.MimeType),
    source: str(r.Source),
    truncated: bool(r.Truncated),
    stored: bool(r.Stored),
    other: Object.entries(r)
      .filter(([k, v]) => !KNOWN.has(k) && v !== null && v !== "")
      .map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]),
  }
}

/** gideon sends at most 16; this only bounds what a malformed event can render. */
const MAX_URLS = 64

/** Download URLs found in a command. Attacker text: show it, never link it. */
export function artifactUrls(e: Pick<GideonEvent, "ArtifactURLs">): string[] {
  if (!Array.isArray(e.ArtifactURLs)) return []
  return e.ArtifactURLs.filter((u): u is string => typeof u === "string" && u !== "").slice(0, MAX_URLS)
}

export const artifactSize = (n: number | null) => (n === 0 ? "0 B" : formatBytes(n))

/** One line for tables and feeds: type, size and hash. */
export const artifactSummary = (a: Artifact) => [a.mimeType, artifactSize(a.size), a.sha256].filter(Boolean).join(" · ")

/** Sortable columns of the artifacts table (the allowlist for `sort=`). */
export const ARTIFACT_SORT_TYPES = {
  time: "time",
  protocol: "text",
  ip: "ip",
  origin: "text",
  mime: "text",
  size: "number",
  sha256: "text",
  service: "text",
} as const satisfies Record<string, SortType>
export type ArtifactSortKey = keyof typeof ARTIFACT_SORT_TYPES

export const ARTIFACT_DEFAULT_SORT: Sort = { key: "time", dir: "desc" }

export const parseArtifactSort = (sp: URLSearchParams): Sort | null =>
  parseSort(ARTIFACT_SORT_TYPES, sp.get("sort"), sp.get("dir"), ARTIFACT_DEFAULT_SORT)

export function artifactSortValue(key: ArtifactSortKey, e: GideonEvent): SortValue {
  switch (key) {
    case "time":
      return e.DateTime
    case "protocol":
      return kindOf(e)
    case "ip":
      return e.SourceIp
    case "service":
      return e.Description
    case "origin":
      return artifactOf(e)?.source
    case "mime":
      return artifactOf(e)?.mimeType
    case "size":
      return artifactOf(e)?.size
    case "sha256":
      return artifactOf(e)?.sha256
  }
}
