import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs/promises"
import {
  appendAudit,
  auditFile,
  countIdentifiers,
  loadIdentifiersFile,
  loadPurgeList,
  noIdentifiers,
  PurgeFileError,
  RunWaitingError,
  writeIdentifiersFile,
  type Ident,
  type Identifiers,
  type PurgeErrorCode,
} from "@/lib/purge/core"
import { sumOf, totalOf, type PurgeCount, type PurgePreview, type PurgeResult, type PurgeStatus } from "@/lib/purge/kinds"
import { st } from "./lang"
import { LOKI_URL } from "./loki"
import { gideonEnv } from "./paths"
import { countAll, hashOf, logPurge, purgeAll, purgeFailed, purgeWaiting } from "./purge-stores"
import { removePurgedOpencti } from "./share/opencti"
import { removePurged } from "./share/remove"
import { writing } from "./shutdown"

// Read at call time so tests (and a changed environment) take effect.
const purgeFile = () => gideonEnv("PURGE_FILE")

/** Explains an identifiers-file problem without echoing any value from it. */
const FILE_ERRORS: Record<PurgeErrorCode, string> = {
  unset: "未配置 GIDEON_PURGE_FILE",
  unreadable: "无法读取标识符文件",
  too_large: "标识符文件过大",
  yaml: "标识符文件不是有效的 YAML",
  not_mapping: "标识符文件顶层必须是映射",
  unknown_key: "标识符文件含未知键",
  not_list: "标识符文件的值必须是列表",
  too_many: "标识符文件条目过多",
  not_string: "标识符必须是字符串（数字请加引号）",
  empty_entry: "标识符不能为空",
  too_long: "标识符过长",
  control_char: "标识符含控制字符",
  bad_ip: "无效的 IP 地址",
  bad_cidr: "无效的 CIDR",
  bad_hostname: "无效的主机名",
  too_broad: "CIDR 范围过大",
  too_short: "子串过短（至少 3 个字符）",
  no_identifiers: "标识符文件中没有任何标识符",
}

export function describeFileError(e: PurgeFileError): string {
  const msg = st(FILE_ERRORS[e.code])
  return e.where ? `${msg} (${e.where})` : msg
}

// ---------------------------------------------------------------------------
// Preview tokens: short-lived, single-use, bound to the list that was looked for.
// ---------------------------------------------------------------------------

export const TOKEN_TTL_MS = 5 * 60_000
const secret = randomBytes(32)
const usedNonces = new Map<string, number>()

const sign = (payload: string) => createHmac("sha256", secret).update(payload).digest("base64url")

export function issueToken(fileHash: string, now = Date.now()): { token: string; expiresAt: number } {
  const expiresAt = now + TOKEN_TTL_MS
  const payload = `${fileHash}.${expiresAt}.${randomBytes(12).toString("base64url")}`
  return { token: `${payload}.${sign(payload)}`, expiresAt }
}

export type TokenProblem = "invalid" | "expired" | "file_changed" | "used"

/** Checks (and on success consumes) a preview token against the file's current hash. */
export function verifyToken(token: unknown, fileHash: string, now = Date.now()): TokenProblem | null {
  if (typeof token !== "string" || token.length > 300) return "invalid"
  const parts = token.split(".")
  if (parts.length !== 4) return "invalid"
  const [hash, exp, nonce, mac] = parts
  const want = Buffer.from(sign(`${hash}.${exp}.${nonce}`))
  const got = Buffer.from(mac)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return "invalid"
  const expiresAt = Number(exp)
  if (!Number.isFinite(expiresAt) || expiresAt < now) return "expired"
  if (hash !== fileHash) return "file_changed"
  for (const [n, at] of usedNonces) if (at < now) usedNonces.delete(n)
  if (usedNonces.has(nonce)) return "used"
  usedNonces.set(nonce, expiresAt)
  return null
}

// ---------------------------------------------------------------------------
// Rate limit: a few previews/confirms per minute, process-wide.
// ---------------------------------------------------------------------------

export const RATE_LIMIT = 5
export const SAVE_RATE_LIMIT = 10
export const RATE_WINDOW_MS = 60_000

/** Sliding-window limiter: records an attempt, false when the limit is exceeded. */
function limiter(limit: number) {
  let hits: number[] = []
  return (now = Date.now()): boolean => {
    hits = hits.filter((t) => now - t < RATE_WINDOW_MS)
    if (hits.length >= limit) return false
    hits.push(now)
    return true
  }
}

/** Previews and confirms. */
export const rateLimit = limiter(RATE_LIMIT)
/** Identifier saves from the core config page. */
export const saveRateLimit = limiter(SAVE_RATE_LIMIT)

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const setting = () => ({ logPurge: logPurge(), loki: !!LOKI_URL })

export async function purgeStatus(): Promise<PurgeStatus> {
  const base = setting()
  try {
    await loadPurgeList(purgeFile())
    return { available: true, reason: null, ...base }
  } catch (e) {
    if (e instanceof PurgeFileError) return { available: false, reason: describeFileError(e), ...base }
    throw e
  }
}

// ---------------------------------------------------------------------------
// Editing the identifiers file (core config page)
// ---------------------------------------------------------------------------

export interface IdentifiersView {
  /** GIDEON_PURGE_FILE is set, so the lists can be edited and saved. */
  configured: boolean
  /** Problem with the current file (no values), or null. */
  reason: string | null
  lists: Identifiers
}

const emptyLists = (): Identifiers => ({ ips: [], usernames: [], userAgents: [], strings: [] })

export async function readIdentifiersForEdit(): Promise<IdentifiersView> {
  const file = purgeFile()
  if (!file) return { configured: false, reason: describeFileError(new PurgeFileError("unset")), lists: emptyLists() }
  // A missing file is fine: the first save creates it.
  const exists = await fs.access(file).then(() => true, () => false)
  if (!exists) return { configured: true, reason: null, lists: emptyLists() }
  try {
    const { ids } = await loadIdentifiersFile(file)
    return { configured: true, reason: null, lists: ids }
  } catch (e) {
    if (e instanceof PurgeFileError) return { configured: true, reason: describeFileError(e), lists: emptyLists() }
    throw e
  }
}

/** Validates and saves the lists to GIDEON_PURGE_FILE, then audits the counts. */
export const saveIdentifiers = (input: unknown): Promise<IdentifiersView> =>
  writing(async () => {
    const { ids } = await writeIdentifiersFile(purgeFile(), input)
    await appendAudit(auditFile(), { source: "ui", action: "save", identifiers: countIdentifiers(ids) })
    return { configured: true, reason: null, lists: ids }
  })

/** For the number on the button. 0 when the list can't be used: then nothing would be deleted either. */
export async function purgeCount(): Promise<PurgeCount> {
  let groups: PurgePreview["groups"] = []
  try {
    groups = (await countAll()).tally.groups
  } catch (e) {
    if (!(e instanceof PurgeFileError)) throw e
  }
  const n = sumOf(groups)
  return { total: totalOf(n), ...n }
}

/** The list a token is for. Signed, for a plain hash of a list with one address could be guessed back. */
const listMark = (hash: string) => sign(`list.${hash}`)
/** As many rows as one can look through. The rest shows up once these are gone. */
export const MAX_ROWS = 500

/** What each token stands for. A confirmation names rows by position, so it can't name anything else. */
const previews = new Map<string, { idents: Ident[]; groups: PurgePreview["groups"]; logFailed: boolean; expiresAt: number }>()

export async function purgePreview(): Promise<PurgePreview> {
  const { tally, hash, hostnames } = await countAll()
  const idents = tally.idents.slice(0, MAX_ROWS)
  const groups = tally.groups.map((g) => ({ of: g.of.filter((i) => i < idents.length), n: g.n })).filter((g) => g.of.length)
  const issued = issueToken(listMark(hash))
  for (const [t, p] of previews) if (p.expiresAt < Date.now()) previews.delete(t)
  previews.set(issued.token, { idents, groups, logFailed: tally.log.failed, expiresAt: issued.expiresAt })
  return {
    available: true,
    reason: null,
    ...setting(),
    ...issued,
    rows: idents.map(({ type, value }) => ({ type, value })),
    groups,
    more: tally.idents.length - idents.length,
    hostnames,
    waiting: await purgeWaiting().catch(() => false), // confirming tells what is wrong
    failed: await purgeFailed(tally),
    log: { read: tally.log.read, skipped: tally.log.skipped, error: tally.log.failed ? st("无法读取日志文件") : null },
  }
}

/** No rows, or rows that the preview did not have. It never means "all". */
export class PurgeSelectionError extends Error {}

export class PurgeTokenError extends Error {
  problem: TokenProblem
  constructor(problem: TokenProblem) {
    super(problem)
    this.problem = problem
  }
}

let confirming: Promise<unknown> = Promise.resolve()

/**
 * Deletes what the chosen rows of a preview match, and nothing else. One at a time. Throws
 * RunWaitingError while the host has yet to carry out an earlier confirmation.
 */
export function purgeConfirm(token: unknown, selected: unknown): Promise<PurgeResult> {
  const run = writing(() => confirming.then(() => confirmNow(token, selected)))
  confirming = run.catch(() => {})
  return run
}

async function confirmNow(token: unknown, selected: unknown): Promise<PurgeResult> {
  if (!Array.isArray(selected) || !selected.length || selected.length > MAX_ROWS) throw new PurgeSelectionError()
  if (await purgeWaiting()) throw new RunWaitingError()
  const { ids } = await loadPurgeList(purgeFile())
  const problem = verifyToken(token, listMark(hashOf(ids)))
  if (problem) throw new PurgeTokenError(problem)
  const preview = previews.get(token as string)
  previews.delete(token as string)
  if (!preview) throw new PurgeTokenError("expired")
  const chosen = new Set<number>()
  for (const i of selected) {
    if (!Number.isInteger(i) || i < 0 || i >= preview.idents.length) throw new PurgeSelectionError()
    chosen.add(i)
  }

  const pick = noIdentifiers()
  for (const i of chosen) pick[preview.idents[i].type].push(preview.idents[i].value)
  const purged = sumOf(preview.groups, chosen)
  const log = await purgeAll(pick, preview.logFailed || purged.events > 0)
  await appendAudit(auditFile(), { source: "ui", action: "confirm", identifiers: countIdentifiers(pick), stores: purged, rawLogRequested: log === "requested" })
  // Last, and whatever comes of it: everything here is gone by now. Neither waits for the other.
  const [shared, opencti] = await Promise.all([removePurged(), removePurgedOpencti()])
  return { purged, log, shared, opencti }
}
