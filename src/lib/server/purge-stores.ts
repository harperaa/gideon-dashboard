// Every place that keeps what the operator's own tests left behind. The count on the button,
// the preview and the purge all go through STORES, and a store counts and deletes with the
// same matcher, so they can't differ. A new store of data is registered here.
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import {
  buildMatcher, buildTextMatcher, confirmRun, dataDir, distinct, filterHistory, hasRunFailed, identKey, isRunWaiting, LIST_FILE, listLogFiles, loadPurgeList, RUN_FILE, RunWaitingError,
  TRIGGER_TOKEN, withdrawRun, type Ident, type Identifiers, type Matcher, type OwnText,
} from "@/lib/purge/core"
import { totalOf, type Kind, type KindCounts, type PurgePreview, type PurgeResult } from "@/lib/purge/kinds"
import { HISTORY_FILE_NAME, readHistory, rewriteHistory } from "./alerts/store"
import { invalidateEventsCache, resolveLogFile } from "./events"
import { countNotebook, purgeNotebook } from "./notebook/purge"
import { damagedFiles, NOTEBOOK_FILE } from "./notebook/store"
import { purgeKnown } from "./opencti/known"
import { KNOWN_FILE, OPENCTI_LEDGER_FILE } from "./opencti/store"
import { purgeCounts } from "./otx/counts"
import { COUNTS_FILE, LEDGER_FILE } from "./otx/store"
import { gideonEnv } from "./paths"
import { scanLogs } from "./purge-log"
import { countShared, purgeShared } from "./share/ledger"
import { countOpencti, purgeOpencti } from "./share/opencti-ledger"
import { invalidateStatsCache } from "./stats-cache"

/** What to look for, in events and in text. */
export interface Own {
  ids: Identifiers
  events: Matcher
  text: OwnText
}
export const ownOf = (ids: Identifiers): Own => ({ ids, events: buildMatcher(ids), text: buildTextMatcher(ids) })

/** `n` records of a kind that all match the same `idents`. */
type Hit = (kind: Kind, idents: Ident[], n?: number) => void

export interface LogState {
  read: number
  skipped: number
  /** The log could not be read. */
  failed: boolean
  /** All of the log was read, so what was not found isn't there. Not so without any file. */
  whole: boolean
}

interface Store {
  name: string
  /** Files whose change can change the count. */
  files: () => Promise<string[]>
  count: (own: Own, hit: Hit, log: LogState) => Promise<void>
  purge: (own: Own, handOver: PurgeResult["log"]) => Promise<void>
}

const inDataDir = (name: string) => path.join(/*turbopackIgnore: true*/ dataDir(), name)
/**
 * The trigger file, if the dashboard may write it. That is off by default: on a host that still
 * runs the tool without --confirmed, a late trigger would purge the whole list.
 */
const purgeTrigger = () => (gideonEnv("PURGE_TRIGGER_ENABLED") === "true" ? gideonEnv("PURGE_TRIGGER") : undefined)

// In the order of a purge. gideon's log comes last: it is handed over to the host, which
// should not start while something here can still fail.
const STORES: Store[] = [
  {
    // Items, bookmarks, notes, comments, and the answers of the analyst that were saved.
    name: "notebook",
    files: async () => [inDataDir(NOTEBOOK_FILE), ...(await damagedFiles()).map(inDataDir)],
    count: async (own, hit) => void (await countNotebook(own.text, (texts) => hit("notebook", distinct(texts.flatMap(own.text.identify))))),
    purge: async (own) => void (await purgeNotebook(own.text)),
  },
  {
    name: "alerts",
    files: async () => [inDataDir(HISTORY_FILE_NAME)],
    count: async (own, hit) => void filterHistory(await readHistory(), own.events, own.text, (idents) => hit("alerts", idents)),
    purge: (own) =>
      rewriteHistory((list) => {
        const r = filterHistory(list, own.events, own.text)
        return { list: r.removedGroups.total || r.texts ? r.kept : null, result: undefined }
      }),
  },
  {
    // Counts and pulse names from OTX. They are no records of a visit, so they add nothing to
    // the numbers. An address is dropped as soon as it is listed; this also takes the names.
    name: "otx",
    files: async () => [inDataDir(COUNTS_FILE)],
    count: async () => {},
    purge: async (own) => purgeCounts(own),
  },
  {
    // What OpenCTI knows, by address and by file hash. No records of a visit either.
    name: "opencti",
    files: async () => [inDataDir(KNOWN_FILE)],
    count: async () => {},
    purge: (own) => purgeKnown(own),
  },
  {
    // What was shared to OTX. ./purge has OTX remove it too, once everything here is done.
    name: "shared",
    files: async () => [inDataDir(LEDGER_FILE)],
    count: async (own, hit) => countShared(own, (idents) => hit("shared", idents)),
    purge: async (own) => purgeShared(own),
  },
  {
    // The same for OpenCTI.
    name: "shared-opencti",
    files: async () => [inDataDir(OPENCTI_LEDGER_FILE)],
    count: async (own, hit) => countOpencti(own, (idents) => hit("shared", idents)),
    purge: async (own) => purgeOpencti(own),
  },
  {
    name: "log",
    files: async () => (await listLogFiles(await resolveLogFile())).map((f) => f.path),
    count: async (own, hit, log) => {
      try {
        const found = await scanLogs(await resolveLogFile(), own.events)
        for (const { idents, n } of found.events) hit("events", idents, n)
        for (const idents of found.sessions) hit("sessions", idents)
        for (const idents of found.files) hit("files", idents)
        Object.assign(log, { read: found.read, skipped: found.skipped, whole: found.read > 0 && !found.unfinished })
      } catch (e) {
        console.error("purge: reading the log:", (e as NodeJS.ErrnoException).code ?? "error")
        log.failed = true
      }
    },
    // The log is gideon's to write. The host stops gideon and runs the command line tool with
    // --confirmed, which purges what is in the run file and nothing else. purgeAll writes that
    // file before anything else, and this only asks for the start.
    purge: async (_own, handOver) => {
      if (handOver === "requested") await fs.writeFile(purgeTrigger()!, TRIGGER_TOKEN)
    },
  },
  {
    // Made from the log: top attackers, the map, counts and session lists.
    name: "caches",
    files: async () => [],
    count: async () => {},
    purge: async () => {
      invalidateEventsCache()
      invalidateStatsCache()
    },
  },
]

/** The other files in the data directory, and why a purge leaves them. A new file goes here or into a store. */
export const KEPT_FILES: Record<string, string> = {
  "alerts.json": "alert rules and channels are configuration",
  "ir-notebook-marks.json": "positions and keyed hashes only; the notebook's purge takes out those of what it changes",
  "llm.json": "settings",
  [LIST_FILE]: "the list itself",
  "mask.key": "random, made from nothing",
  "opencti.json": "the server's address, and which lists were there",
  "opencti.key": "the API token and nothing else",
  "otx.key": "the API key and nothing else",
  "otx.json": "which lists were there and whether OTX refused the key",
  "purge-audit.log": "holds counts only",
  "shared.key": "random, made from nothing",
  [RUN_FILE]: "here if GIDEON_PURGE_FILE is; the command line tool empties it",
}
/** The files that the stores purge. */
export const purgedFiles = async () => (await Promise.all(STORES.map((s) => s.files()))).flat()

// ---- Counting ----

export interface Tally {
  /** Everything that was found, most records first. */
  idents: Ident[]
  /** Records by which of `idents` (positions) they match: any one of them is enough to delete a record. */
  groups: PurgePreview["groups"]
  log: LogState
}

async function tally(own: Own): Promise<Tally> {
  const groups = new Map<string, { idents: Ident[]; n: Partial<KindCounts> }>()
  const log: LogState = { read: 0, skipped: 0, failed: false, whole: false }
  const hit: Hit = (kind, idents, n = 1) => {
    if (!idents.length) return
    const key = idents.map(identKey).sort().join("\u0001")
    const group = groups.get(key) ?? { idents, n: {} }
    group.n[kind] = (group.n[kind] ?? 0) + n
    groups.set(key, group)
  }
  for (const store of STORES) await store.count(own, hit, log)

  const weight = new Map<string, { ident: Ident; n: number }>()
  for (const { idents, n } of groups.values()) {
    for (const ident of idents) {
      const w = weight.get(identKey(ident)) ?? { ident, n: 0 }
      w.n += totalOf(n)
      weight.set(identKey(ident), w)
    }
  }
  const idents = [...weight.values()].sort((a, b) => b.n - a.n || (identKey(a.ident) < identKey(b.ident) ? -1 : 1)).map((w) => w.ident)
  const at = new Map(idents.map((i, n) => [identKey(i), n]))
  return { idents, groups: [...groups.values()].map((g) => ({ of: g.idents.map((i) => at.get(identKey(i))!), n: g.n })), log }
}

export const hashOf = (ids: Identifiers) => createHash("sha256").update(JSON.stringify(ids)).digest("hex")

const stampOf = async (file: string) => {
  const s = await fs.stat(file).catch(() => null)
  return s ? `${file}\0${s.ino}\0${s.mtimeMs}\0${s.size}` : file
}

let own: { hash: string; own: Own } | null = null
let last: { key: string; tally: Tally } | null = null
let queue: Promise<unknown> = Promise.resolve()

export interface Counted {
  tally: Tally
  /** Of the list that was looked for. */
  hash: string
  hostnames: boolean
}

/**
 * What a purge of the whole list would delete now. It is counted again only when the list or
 * a file changed, and by one request at a time. Throws PurgeFileError when the list can't be used.
 */
export function countAll(): Promise<Counted> {
  const run = queue.then(async (): Promise<Counted> => {
    const { ids, hostnames } = await loadPurgeList(gideonEnv("PURGE_FILE"))
    const hash = hashOf(ids)
    if (own?.hash !== hash) own = { hash, own: ownOf(ids) }
    const files = (await Promise.all(STORES.map((s) => s.files().catch(() => [])))).flat()
    const key = [hash, ...(await Promise.all(files.map(stampOf)))].join("\n")
    if (last?.key !== key) last = { key, tally: await tally(own.own) }
    const { tally: result } = last
    if (result.log.failed) last = null
    return { tally: result, hash, hostnames }
  })
  queue = run.catch(() => {})
  return run
}

// ---- Purging ----

/** The run file could not be written, so nothing was deleted. */
export class HandOverError extends Error {}

/** How the log is purged on this installation. */
export const logPurge = (): Exclude<PurgeResult["log"], "none"> => (!gideonEnv("PURGE_FILE") ? "unset" : purgeTrigger() ? "requested" : "manual")

/** `work` on the run file; when that fails, nothing was deleted yet. */
async function handingOver<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (e) {
    if (e instanceof RunWaitingError) throw e
    console.error("purge: the run file:", (e as NodeJS.ErrnoException).code ?? "error")
    throw new HandOverError()
  }
}

/** Whether an earlier confirmation waits for the host. Until it is carried out, or an hour old, there can't be another. */
export async function purgeWaiting(): Promise<boolean> {
  const file = gideonEnv("PURGE_FILE")
  return !!file && handingOver(() => isRunWaiting(file))
}

/**
 * Whether the host tried the last confirmation and did not finish, and the log can still have
 * something to purge. It can be confirmed again.
 */
export async function purgeFailed({ log, groups }: Tally): Promise<boolean> {
  const file = gideonEnv("PURGE_FILE")
  if (!file || (log.whole && !groups.some((g) => g.n.events))) return false
  return hasRunFailed(file).catch(() => false)
}

/**
 * Deletes what these identifiers match, in every store. Only a confirmed purge calls this, one
 * at a time. `inLog`: the log has some of it, or could not be read.
 */
export async function purgeAll(ids: Identifiers, inLog: boolean): Promise<PurgeResult["log"]> {
  const selected = ownOf(ids)
  const handOver = inLog ? logPurge() : "none"
  const file = handOver === "requested" || handOver === "manual" ? gideonEnv("PURGE_FILE")! : null
  // First, so that nothing is deleted when it can't be written.
  if (file) await handingOver(() => confirmRun(file, ids))
  try {
    for (const store of STORES) await store.purge(selected, handOver)
  } catch (e) {
    // Otherwise it would wait for a host that was never asked, and block another try.
    if (file) await withdrawRun(file).catch(() => {})
    throw e
  }
  return handOver
}
