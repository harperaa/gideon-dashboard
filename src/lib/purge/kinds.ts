// What the browser and /api/purge tell each other: numbers, and masked values.
import type { Category } from "./core.ts"

/**
 * What records are counted as. Sessions and files are those that the events belong to. The
 * captured files themselves stay in gideon's quarantine. "shared": the records of what was shared to OTX or OpenCTI.
 */
export const KINDS = ["events", "sessions", "files", "alerts", "notebook", "shared"] as const
export type Kind = (typeof KINDS)[number]
export type KindCounts = Record<Kind, number>

/** GET /api/purge/count */
export type PurgeCount = KindCounts & { total: number }

export interface PurgeStatus {
  /** There is something to look for, and the lists can be read. */
  available: boolean
  /** Why the purge is unavailable (no identifier values). */
  reason: string | null
  /** How the log would be purged. */
  logPurge: Exclude<PurgeResult["log"], "none">
  /** Events come from Loki, which this does not purge. */
  loki: boolean
}

export interface PurgePreview extends PurgeStatus {
  token: string
  expiresAt: number
  /** What was found. The browser gets each value masked, with a reference for a link. */
  rows: { type: Category; value: string }[]
  /** Records by the rows (positions) they match: one of them is enough to delete a record. */
  groups: { of: number[]; n: Partial<KindCounts> }[]
  /** Found, but more than one preview can show. */
  more: number
  /** Host names are listed. They select nothing. */
  hostnames: boolean
  /** An earlier confirmation waits for the host, so this one would be refused. */
  waiting: boolean
  /** The host tried the last confirmation and did not finish, so the log can still have some of it. */
  failed: boolean
  log: { read: number; skipped: number; error: string | null }
}

export interface PurgeResult {
  /** What was selected, as the preview counted it. */
  purged: KindCounts
  /**
   * The log is purged on the host: asked for through the trigger file, or still to be done by
   * hand. "unset": not possible, for GIDEON_PURGE_FILE says where the selection is handed over.
   */
  log: "none" | "requested" | "manual" | "unset"
  /**
   * Whether OTX removed what was shared of it. "pending": not yet; it can be asked again on the page
   * for sharing. "other_key": that needs a key of the account it was shared with.
   */
  shared: "none" | "removed" | "pending" | "other_key"
  /**
   * The same for OpenCTI. "left": some of it stays there, because somebody else uses it or because
   * the token may not empty the server's trash, or may still be there: it can't be seen any more, or
   * the owner dropped the record of it meanwhile. "other_server": it was shared with another server or user.
   */
  opencti: "none" | "removed" | "pending" | "left" | "other_server"
}

/** Records in all. Sessions and files are made of events, so they are not added to them. */
export const totalOf = (n: Partial<KindCounts>): number => (n.events ?? 0) + (n.alerts ?? 0) + (n.notebook ?? 0) + (n.shared ?? 0)

/** What goes when these rows are purged, or all of them. */
export function sumOf(groups: PurgePreview["groups"], chosen?: ReadonlySet<number>): KindCounts {
  const out: KindCounts = { events: 0, sessions: 0, files: 0, alerts: 0, notebook: 0, shared: 0 }
  for (const g of groups) {
    if (chosen && !g.of.some((i) => chosen.has(i))) continue
    for (const k of KINDS) out[k] += g.n[k] ?? 0
  }
  return out
}
