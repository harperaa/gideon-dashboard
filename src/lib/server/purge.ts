import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs/promises"
import {
  appendAudit,
  auditFile,
  buildMatcher,
  countIdentifiers,
  filterHistory,
  loadIdentifiersFile,
  processLogs,
  PurgeFileError,
  TRIGGER_TOKEN,
  writeIdentifiersFile,
  type Counts,
  type Identifiers,
  type LogReport,
  type PurgeErrorCode,
} from "@/lib/purge/core"
import { readHistory, rewriteHistory } from "./alerts/store"
import { invalidateEventsCache, resolveLogFile } from "./events"
import { st } from "./lang"
import { LOKI_URL } from "./loki"
import { gideonEnv } from "./paths"
import { invalidateStatsCache } from "./stats-cache"

// Read at call time so tests (and a changed environment) take effect.
const purgeFile = () => gideonEnv("PURGE_FILE")
const purgeTrigger = () => gideonEnv("PURGE_TRIGGER")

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
// Preview tokens: short-lived, single-use, bound to the identifiers file's hash.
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

export interface PurgeStatus {
  /** GIDEON_PURGE_FILE is set, readable and valid. */
  available: boolean
  /** Why the purge is unavailable (no identifier values). */
  reason: string | null
  /** GIDEON_PURGE_TRIGGER is set: the host can complete the raw-log purge. */
  trigger: boolean
  /** Events come from Loki, which this does not purge. */
  loki: boolean
}

export async function purgeStatus(): Promise<PurgeStatus> {
  const base = { trigger: !!purgeTrigger(), loki: !!LOKI_URL }
  try {
    await loadIdentifiersFile(purgeFile())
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
export async function saveIdentifiers(input: unknown): Promise<IdentifiersView> {
  const { ids } = await writeIdentifiersFile(purgeFile(), input)
  await appendAudit(auditFile(), { source: "ui", action: "save", identifiers: countIdentifiers(ids) })
  return { configured: true, reason: null, lists: ids }
}

export interface PurgePreview extends PurgeStatus {
  token: string
  expiresAt: number
  logs: LogReport | null
  /** Why the log files could not be scanned, if they could not. */
  logsError: string | null
  alerts: { entries: number; groups: Counts }
}

async function scanLogs(matcher: ReturnType<typeof buildMatcher>) {
  try {
    return { logs: await processLogs(await resolveLogFile(), matcher, "scan"), logsError: null }
  } catch {
    return { logs: null, logsError: st("无法读取日志文件") }
  }
}

export async function purgePreview(): Promise<PurgePreview> {
  const { ids, hash } = await loadIdentifiersFile(purgeFile())
  const matcher = buildMatcher(ids)
  const { logs, logsError } = await scanLogs(matcher)
  const history = filterHistory(await readHistory(), matcher)
  return {
    available: true,
    reason: null,
    trigger: !!purgeTrigger(),
    loki: !!LOKI_URL,
    ...issueToken(hash),
    logs,
    logsError,
    alerts: { entries: history.removedEntries, groups: history.removedGroups },
  }
}

export interface PurgeResult {
  alerts: { entries: number; groups: Counts }
  /** The raw-log purge was handed to the host through the trigger file. */
  rawLogRequested: boolean
}

export class PurgeTokenError extends Error {
  problem: TokenProblem
  constructor(problem: TokenProblem) {
    super(problem)
    this.problem = problem
  }
}

export async function purgeConfirm(token: unknown): Promise<PurgeResult> {
  const { ids, hash } = await loadIdentifiersFile(purgeFile())
  const problem = verifyToken(token, hash)
  if (problem) throw new PurgeTokenError(problem)
  const matcher = buildMatcher(ids)

  const alerts = await rewriteHistory((list) => {
    const r = filterHistory(list, matcher)
    const changed = r.removedEntries > 0 || r.removedGroups.total > 0
    return { list: changed ? r.kept : null, result: { entries: r.removedEntries, groups: r.removedGroups } }
  })
  invalidateEventsCache()
  invalidateStatsCache()

  // The live log is gideon's to write; the host stops gideon and runs the CLI.
  const trigger = purgeTrigger()
  if (trigger) await fs.writeFile(trigger, TRIGGER_TOKEN)

  await appendAudit(auditFile(), { source: "ui", action: "confirm", alertHistory: alerts, rawLogRequested: !!trigger })
  return { alerts, rawLogRequested: !!trigger }
}
