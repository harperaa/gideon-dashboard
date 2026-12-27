// Shared core of "purge own test data", used by the dashboard (/api/purge) and the
// host CLI (scripts/purge-own-data.mjs). The CLI runs this file directly with
// `node --experimental-strip-types`, so it must only use erasable TypeScript syntax
// and import nothing but node: built-ins and the `yaml` package (no "@/" aliases).
//
// Matching is literal: exact IPs / CIDR ranges, exact usernames and plain substrings.
// No value from the identifiers file is ever turned into a regular expression, and
// error messages name the offending entry by position, never by value.
import { createHash, randomBytes } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import fs from "node:fs/promises"
import net from "node:net"
import path from "node:path"
import { createInterface } from "node:readline"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { createGunzip, createGzip } from "node:zlib"
import YAML from "yaml"

export const CATEGORIES = ["ips", "usernames", "userAgents", "strings"] as const
export type Category = (typeof CATEGORIES)[number]
export type Identifiers = Record<Category, string[]>

/** Largest identifiers file accepted. */
export const MAX_FILE_BYTES = 256 * 1024
const MAX_ENTRIES = 5000
const MAX_ENTRY_LENGTH = 512
/** Substrings shorter than this would match far too much honeypot traffic. */
export const MIN_SUBSTRING = 3
/** Broadest CIDR prefixes accepted, so a typo cannot wipe most of the data. */
export const MIN_PREFIX = { 4: 8, 6: 16 } as const

export type PurgeErrorCode =
  | "unset"
  | "unreadable"
  | "too_large"
  | "yaml"
  | "not_mapping"
  | "unknown_key"
  | "not_list"
  | "too_many"
  | "not_string"
  | "empty_entry"
  | "too_long"
  | "control_char"
  | "bad_ip"
  | "bad_cidr"
  | "bad_hostname"
  | "too_broad"
  | "too_short"
  | "no_identifiers"

/** A problem with the identifiers file. `where` is a key or "key[index]", never a value. */
export class PurgeFileError extends Error {
  code: PurgeErrorCode
  where: string
  constructor(code: PurgeErrorCode, where = "") {
    super(where ? `identifiers file: ${code} at ${where}` : `identifiers file: ${code}`)
    this.name = "PurgeFileError"
    this.code = code
    this.where = where
  }
}

// ---------------------------------------------------------------------------
// Identifiers file
// ---------------------------------------------------------------------------

const DIGITS = /^[0-9]{1,3}$/
const CONTROL = /[\u0000-\u001f\u007f]/

/** Unwraps IPv4-mapped IPv6 ("::ffff:198.51.100.7") and strips an IPv6 zone. */
export function normalizeIp(raw: string): { addr: string; family: 4 | 6 } | null {
  let s = raw.trim()
  const zone = s.indexOf("%")
  if (zone > 0) s = s.slice(0, zone)
  const fam = net.isIP(s)
  if (fam === 4) return { addr: s, family: 4 }
  if (fam !== 6) return null
  const lower = s.toLowerCase()
  if (lower.startsWith("::ffff:") && net.isIPv4(s.slice(7))) return { addr: s.slice(7), family: 4 }
  return { addr: s, family: 6 }
}

function checkIpEntry(value: string, where: string) {
  const slash = value.indexOf("/")
  if (slash === -1) {
    if (!normalizeIp(value)) throw new PurgeFileError("bad_ip", where)
    return
  }
  const ip = normalizeIp(value.slice(0, slash))
  const prefixText = value.slice(slash + 1)
  if (!ip || value.includes("%") || !DIGITS.test(prefixText)) throw new PurgeFileError("bad_cidr", where)
  const prefix = Number(prefixText)
  if (prefix > (ip.family === 4 ? 32 : 128)) throw new PurgeFileError("bad_cidr", where)
  if (prefix < MIN_PREFIX[ip.family]) throw new PurgeFileError("too_broad", where)
}

/** Parses and strictly validates the YAML identifiers file. */
export function parseIdentifiers(text: string): Identifiers {
  let data: unknown
  try {
    data = YAML.parse(text, { schema: "core", uniqueKeys: true, maxAliasCount: 0 })
  } catch {
    throw new PurgeFileError("yaml") // the parser's message may quote file content
  }
  return validateIdentifiers(data)
}

/**
 * Validates identifiers given as a mapping of category -> list of strings, with
 * the same rules as the file (used for the file and for saves from the dashboard).
 */
export function validateIdentifiers(data: unknown): Identifiers {
  if (data === null || data === undefined) throw new PurgeFileError("no_identifiers")
  if (typeof data !== "object" || Array.isArray(data)) throw new PurgeFileError("not_mapping")
  const out: Identifiers = { ips: [], usernames: [], userAgents: [], strings: [] }
  for (const [key, list] of Object.entries(data as Record<string, unknown>)) {
    if (!(CATEGORIES as readonly string[]).includes(key)) throw new PurgeFileError("unknown_key", key.slice(0, 40))
    const cat = key as Category
    if (list === null) continue
    if (!Array.isArray(list)) throw new PurgeFileError("not_list", cat)
    if (list.length > MAX_ENTRIES) throw new PurgeFileError("too_many", cat)
    list.forEach((v, i) => {
      const where = `${cat}[${i}]`
      if (typeof v !== "string") throw new PurgeFileError("not_string", where)
      if (v.trim() === "") throw new PurgeFileError("empty_entry", where)
      if (v.length > MAX_ENTRY_LENGTH) throw new PurgeFileError("too_long", where)
      if (CONTROL.test(v)) throw new PurgeFileError("control_char", where)
      if (cat === "ips") checkIpEntry(v.trim(), where)
      if ((cat === "strings" || cat === "userAgents") && v.length < MIN_SUBSTRING) throw new PurgeFileError("too_short", where)
      out[cat].push(cat === "ips" ? v.trim() : v)
    })
  }
  if (CATEGORIES.every((c) => out[c].length === 0)) throw new PurgeFileError("no_identifiers")
  return out
}

export interface LoadedIdentifiers {
  ids: Identifiers
  /** sha256 of the file's bytes; preview tokens are bound to it. */
  hash: string
}

/** Reads, size-checks, hashes and validates the identifiers file. */
export async function loadIdentifiersFile(file: string | undefined): Promise<LoadedIdentifiers> {
  if (!file) throw new PurgeFileError("unset")
  let buf: Buffer
  try {
    const st = await fs.stat(file)
    if (!st.isFile()) throw new Error("not a file")
    if (st.size > MAX_FILE_BYTES) throw new PurgeFileError("too_large")
    buf = await fs.readFile(file)
  } catch (e) {
    if (e instanceof PurgeFileError) throw e
    throw new PurgeFileError("unreadable")
  }
  if (buf.length > MAX_FILE_BYTES) throw new PurgeFileError("too_large")
  const hash = createHash("sha256").update(buf).digest("hex")
  return { ids: parseIdentifiers(buf.toString("utf8")), hash }
}

/** YAML for a validated set of identifiers (every category, empty lists included). */
export function serializeIdentifiers(ids: Identifiers): string {
  const doc: Record<string, string[]> = {}
  for (const c of CATEGORIES) doc[c] = [...ids[c]]
  return YAML.stringify(doc, { lineWidth: 0 })
}

/**
 * Validates `input` and replaces the identifiers file with it: temp file (0600)
 * in the same directory, fsync, rename, fsync the directory. On any invalid entry
 * nothing is written. Returns the validated identifiers and the new file hash.
 */
export async function writeIdentifiersFile(file: string | undefined, input: unknown): Promise<LoadedIdentifiers> {
  if (!file) throw new PurgeFileError("unset")
  const ids = validateIdentifiers(input)
  const text = serializeIdentifiers(ids)
  // Belt and braces: what we write must read back as exactly what was validated.
  const back = parseIdentifiers(text)
  if (CATEGORIES.some((c) => back[c].length !== ids[c].length || back[c].some((v, i) => v !== ids[c][i]))) {
    throw new Error("identifiers did not round-trip")
  }
  const buf = Buffer.from(text, "utf8")
  if (buf.length > MAX_FILE_BYTES) throw new PurgeFileError("too_large")

  const dir = path.dirname(file)
  const tmp = path.join(dir, `.${path.basename(file)}${TMP_MARK}${randomBytes(6).toString("hex")}.tmp`)
  try {
    const h = await fs.open(tmp, "wx", 0o600)
    try {
      await h.writeFile(buf)
      await h.chmod(0o600) // regardless of umask
      await h.sync()
    } finally {
      await h.close()
    }
    await fs.rename(tmp, file)
  } catch (e) {
    await fs.unlink(tmp).catch(() => {})
    throw e
  }
  const d = await fs.open(dir, "r").catch(() => null)
  if (d) await d.sync().catch(() => {}).finally(() => d.close())
  return { ids, hash: createHash("sha256").update(buf).digest("hex") }
}

export const countIdentifiers = (ids: Identifiers): Record<Category, number> => ({
  ips: ids.ips.length,
  usernames: ids.usernames.length,
  userAgents: ids.userAgents.length,
  strings: ids.strings.length,
})

// ---------------------------------------------------------------------------
// Matcher
// ---------------------------------------------------------------------------

/** Event fields searched for `strings` entries (literal, case-sensitive). */
export const STRING_FIELDS = [
  "Command",
  "CommandOutput",
  "RequestURI",
  "Body",
  "Headers",
  "Cookies",
  "HostHTTPRequest",
  "TLSServerName",
  "Environ",
  "Client",
  "UserAgent",
  "User",
  "Password",
  "Msg",
] as const

type EventLike = Record<string, unknown>

/** Host part of "ip:port", "[ipv6]:port" or a bare address. */
export function hostOf(addr: string): string {
  const s = addr.trim()
  if (s.startsWith("[")) {
    const end = s.indexOf("]")
    return end > 0 ? s.slice(1, end) : s
  }
  const first = s.indexOf(":")
  if (first !== -1 && first === s.lastIndexOf(":")) return s.slice(0, first)
  return s
}

const str = (v: unknown) => (typeof v === "string" ? v : "")

function stringValues(v: unknown): string[] {
  if (!v || typeof v !== "object") return []
  const out: string[] = []
  for (const x of Object.values(v as Record<string, unknown>)) {
    if (typeof x === "string") out.push(x)
    else if (Array.isArray(x)) for (const y of x) if (typeof y === "string") out.push(y)
  }
  return out
}

/** Every string in a nested value, a few levels down. */
function deepStrings(v: unknown, depth = 5): string[] {
  if (typeof v === "string") return [v]
  if (!v || typeof v !== "object" || depth === 0) return []
  return Object.values(v).flatMap((x) => deepStrings(x, depth - 1))
}

function headerValues(ev: EventLike, name: string): string[] {
  const map = ev.HeadersMap
  if (!map || typeof map !== "object") return []
  const out: string[] = []
  for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
    if (k.toLowerCase() !== name) continue
    if (Array.isArray(v)) {
      for (const y of v) if (typeof y === "string") out.push(y)
    } else if (typeof v === "string") {
      out.push(v)
    }
  }
  return out
}

export interface Matcher {
  /** Categories this event matches (empty when it should be kept). */
  match(ev: EventLike): Category[]
}

export function buildMatcher(ids: Identifiers): Matcher {
  const blocks = new net.BlockList()
  for (const entry of ids.ips) {
    const slash = entry.indexOf("/")
    if (slash === -1) {
      const ip = normalizeIp(entry)!
      blocks.addAddress(ip.addr, ip.family === 4 ? "ipv4" : "ipv6")
    } else {
      const ip = normalizeIp(entry.slice(0, slash))!
      blocks.addSubnet(ip.addr, Number(entry.slice(slash + 1)), ip.family === 4 ? "ipv4" : "ipv6")
    }
  }
  const usernames = new Set(ids.usernames)
  const has = (hay: string, needles: string[]) => hay !== "" && needles.some((n) => hay.includes(n))
  const ipMatches = (raw: string) => {
    if (!raw) return false
    const ip = normalizeIp(hostOf(raw))
    return !!ip && blocks.check(ip.addr, ip.family === 4 ? "ipv4" : "ipv6")
  }

  return {
    match(ev) {
      const hits: Category[] = []
      if (ids.ips.length && (ipMatches(str(ev.SourceIp)) || ipMatches(str(ev.RemoteAddr)))) hits.push("ips")
      if (usernames.size && usernames.has(str(ev.User))) hits.push("usernames")
      if (ids.userAgents.length) {
        const uas = [str(ev.UserAgent), ...headerValues(ev, "user-agent")]
        if (uas.some((ua) => has(ua, ids.userAgents))) hits.push("userAgents")
      }
      if (ids.strings.length) {
        const texts = [
          ...STRING_FIELDS.map((f) => str(ev[f])),
          ...stringValues(ev.HeadersMap),
          ...stringValues(ev.Metadata),
          ...stringValues(ev.ArtifactURLs),
          ...deepStrings(ev.Analysis),
          ...deepStrings(ev.Static),
          ...deepStrings(ev.Enrichment),
          ...deepStrings(ev.Detonation),
          ...deepStrings(ev.Alerts),
        ]
        if (texts.some((t) => has(t, ids.strings))) hits.push("strings")
      }
      return hits
    },
  }
}

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------

export interface Counts {
  /** Distinct records removed (a record matching several categories counts once). */
  total: number
  byCategory: Record<Category, number>
}

export const emptyCounts = (): Counts => ({ total: 0, byCategory: { ips: 0, usernames: 0, userAgents: 0, strings: 0 } })

export function addHits(c: Counts, hits: Category[]) {
  if (!hits.length) return
  c.total++
  for (const h of hits) c.byCategory[h]++
}

export function sumCounts(list: Counts[]): Counts {
  const out = emptyCounts()
  for (const c of list) {
    out.total += c.total
    for (const k of CATEGORIES) out.byCategory[k] += c.byCategory[k]
  }
  return out
}

// ---------------------------------------------------------------------------
// Log files
// ---------------------------------------------------------------------------

/**
 * Categories a log line matches. Only JSON lines carrying an `event` object are
 * candidates (gideon's "New Event" lines and their debug duplicates); anything
 * else is kept as-is.
 */
export function lineHits(line: string, matcher: Matcher): Category[] {
  const s = line.trimStart()
  if (!s.startsWith("{")) return []
  let entry: unknown
  try {
    entry = JSON.parse(s)
  } catch {
    return []
  }
  const ev = (entry as { event?: unknown } | null)?.event
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) return []
  return matcher.match(ev as EventLike)
}

export interface LogFile {
  path: string
  /** The live file gideon appends to (vs. a rotated sibling). */
  current: boolean
  gzip: boolean
  /** Set when the file is listed but cannot be processed. */
  skip?: "symlink" | "not_file" | "unsupported_compression"
}

const OTHER_COMPRESSION = [".bz2", ".xz", ".zst", ".lz4", ".zip", ".7z"]
const TMP_MARK = ".purge-"

/**
 * The live log plus rotated siblings in the same directory: "<name>.1",
 * "<name>.2.gz", "<name>-20260101.gz" and similar. Our own temp files are ignored.
 */
export async function listLogFiles(logFile: string): Promise<LogFile[]> {
  const dir = path.dirname(logFile)
  const base = path.basename(logFile)
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const out: LogFile[] = []
  for (const name of names.sort()) {
    const current = name === base
    if (!current && !name.startsWith(base + ".") && !name.startsWith(base + "-")) continue
    if (name.includes(TMP_MARK) || name.endsWith(".tmp")) continue
    const p = path.join(dir, name)
    const st = await fs.lstat(p).catch(() => null)
    if (!st) continue
    const f: LogFile = { path: p, current, gzip: name.endsWith(".gz") }
    if (st.isSymbolicLink()) f.skip = "symlink"
    else if (!st.isFile()) f.skip = "not_file"
    else if (OTHER_COMPRESSION.some((ext) => name.endsWith(ext))) f.skip = "unsupported_compression"
    out.push(f)
  }
  // Live file first, then rotated files in name order.
  return out.sort((a, b) => Number(b.current) - Number(a.current))
}

function lineReader(file: string, gzip: boolean) {
  const raw = createReadStream(file)
  let input: Readable = raw
  if (gzip) {
    const gunzip = createGunzip()
    raw.on("error", (e) => gunzip.destroy(e))
    input = raw.pipe(gunzip)
  }
  return createInterface({ input, crlfDelay: Infinity })
}

/** Counts matching lines without changing anything. */
export async function scanLogFile(f: LogFile, matcher: Matcher): Promise<Counts> {
  const counts = emptyCounts()
  if (f.skip) return counts
  for await (const line of lineReader(f.path, f.gzip)) addHits(counts, lineHits(line, matcher))
  return counts
}

export interface RewriteDeps {
  /** Overridable for tests. */
  chown?: (file: string, uid: number, gid: number) => Promise<void>
}

/**
 * Removes matching lines: filter into a temp file in the same directory, fsync,
 * copy mode and owner, then rename over the original. The original is left alone
 * when nothing matches, and the rewrite is aborted if the file changed meanwhile
 * (the writer must be stopped).
 */
export async function rewriteLogFile(f: LogFile, matcher: Matcher, deps: RewriteDeps = {}): Promise<Counts> {
  const counts = emptyCounts()
  if (f.skip) return counts
  const before = await fs.lstat(f.path)
  if (!before.isFile()) throw new Error(`not a regular file: ${f.path}`)
  const dir = path.dirname(f.path)
  const tmp = path.join(dir, `.${path.basename(f.path)}${TMP_MARK}${randomBytes(6).toString("hex")}.tmp`)
  const mode = before.mode & 0o7777

  const rl = lineReader(f.path, f.gzip)
  async function* kept() {
    for await (const line of rl) {
      const hits = lineHits(line, matcher)
      if (hits.length) addHits(counts, hits)
      else yield line + "\n"
    }
  }
  try {
    const out = createWriteStream(tmp, { flags: "wx", mode: 0o600 })
    if (f.gzip) await pipeline(Readable.from(kept()), createGzip(), out)
    else await pipeline(Readable.from(kept()), out)

    if (counts.total === 0) {
      await fs.unlink(tmp)
      return counts
    }
    const h = await fs.open(tmp, "r+")
    try {
      await h.sync()
    } finally {
      await h.close()
    }
    await fs.chmod(tmp, mode)
    if (before.uid !== process.getuid?.() || before.gid !== process.getgid?.()) {
      await (deps.chown ?? fs.chown)(tmp, before.uid, before.gid)
    }
    const after = await fs.lstat(f.path)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) {
      throw new Error(`file changed while purging (is the writer really stopped?): ${f.path}`)
    }
    await fs.rename(tmp, f.path)
  } catch (e) {
    await fs.unlink(tmp).catch(() => {})
    throw e
  }
  // Persist the rename itself; not every platform can fsync a directory.
  const d = await fs.open(dir, "r").catch(() => null)
  if (d) await d.sync().catch(() => {}).finally(() => d.close())
  return counts
}

export interface LogReport {
  current: Counts
  rotated: Counts
  /** Number of files scanned. */
  files: number
  /** Files listed but not processed (symlinks, unsupported compression). */
  skipped: number
}

export async function processLogs(
  logFile: string,
  matcher: Matcher,
  mode: "scan" | "apply",
  deps: RewriteDeps = {},
): Promise<LogReport> {
  const files = await listLogFiles(logFile)
  const current: Counts[] = []
  const rotated: Counts[] = []
  let skipped = 0
  let scanned = 0
  for (const f of files) {
    if (f.skip) {
      skipped++
      continue
    }
    const c = mode === "apply" ? await rewriteLogFile(f, matcher, deps) : await scanLogFile(f, matcher)
    scanned++
    ;(f.current ? current : rotated).push(c)
  }
  return { current: sumCounts(current), rotated: sumCounts(rotated), files: scanned, skipped }
}

// ---------------------------------------------------------------------------
// Alert history (dashboard-owned)
// ---------------------------------------------------------------------------

export interface HistoryLike {
  groupBy?: string | null
  groups: { key: string; count: number }[]
}

/**
 * Drops alert groups whose key (a value of the rule's group-by field) matches,
 * and entries left with no groups. Ungrouped entries carry no identifying data
 * and are kept.
 */
export function filterHistory<T extends HistoryLike>(
  entries: T[],
  matcher: Matcher,
): { kept: T[]; removedEntries: number; removedGroups: Counts } {
  const removedGroups = emptyCounts()
  let removedEntries = 0
  const kept: T[] = []
  for (const e of entries) {
    if (!e.groupBy || !Array.isArray(e.groups)) {
      kept.push(e)
      continue
    }
    const field = e.groupBy
    const groups = e.groups.filter((g) => {
      const hits = matcher.match({ [field]: g.key })
      addHits(removedGroups, hits)
      return hits.length === 0
    })
    if (groups.length === e.groups.length) kept.push(e)
    else if (groups.length === 0) removedEntries++
    else kept.push({ ...e, groups })
  }
  return { kept, removedEntries, removedGroups }
}

// ---------------------------------------------------------------------------
// Paths, audit, trigger
// ---------------------------------------------------------------------------

type Env = Record<string, string | undefined>

/** Dashboard data directory (alert store), same default as the alert store. */
export function dataDir(env: Env = process.env): string {
  return env.DASHBOARD_DATA_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "data")
}

export function auditFile(env: Env = process.env): string {
  return env.GIDEON_PURGE_AUDIT || path.join(/*turbopackIgnore: true*/ dataDir(env), "purge-audit.log")
}

/** Fixed content of the purge trigger file; never user data. */
export const TRIGGER_TOKEN = "purge-requested\n"

export interface AuditRecord {
  source: "ui" | "cli"
  action: "confirm" | "apply" | "save"
  /** Number of identifiers per category after a save. */
  identifiers?: Record<Category, number>
  rawLog?: Counts
  rotatedLogs?: Counts
  alertHistory?: { entries: number; groups: Counts }
  rawLogRequested?: boolean
}

/** One JSON line: time, source and counts. Never identifier values or file paths. */
export function auditLine(rec: AuditRecord, now = new Date()): string {
  return JSON.stringify({ at: now.toISOString(), ...rec }) + "\n"
}

export async function appendAudit(file: string, rec: AuditRecord, now = new Date()) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.appendFile(file, auditLine(rec, now), { mode: 0o600 })
}

/** Log file location for the CLI: GIDEON_LOG_FILE, else core.logging.logsPath under GIDEON_DIR. */
export async function resolveLogFileFromEnv(env: Env = process.env): Promise<string> {
  if (env.GIDEON_LOG_FILE) return env.GIDEON_LOG_FILE
  const root = env.GIDEON_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "gideon")
  const core = env.GIDEON_CORE_CONFIG || path.join(/*turbopackIgnore: true*/ root, "configurations", "gideon.yaml")
  let logsPath = "./logs"
  try {
    const parsed = YAML.parse(await fs.readFile(core, "utf8")) as { core?: { logging?: { logsPath?: unknown } } } | null
    const p = parsed?.core?.logging?.logsPath
    if (typeof p === "string" && p) logsPath = p
  } catch {
    // missing or unreadable config: gideon's default
  }
  return path.isAbsolute(logsPath) ? logsPath : path.join(/*turbopackIgnore: true*/ root, logsPath)
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export const CLI_USAGE = `Usage: node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs [options]

Removes your own test traffic from gideon's JSON event log and its rotated files.
Identifiers are read from GIDEON_PURGE_FILE (or --file).

  --dry-run          Count matches only (default).
  --apply            Rewrite the log files. Requires --writer-stopped.
  --writer-stopped   Assert that gideon is stopped, so nothing appends meanwhile.
  --file <path>      Identifiers file (default: $GIDEON_PURGE_FILE).
  --log <path>       Live log file (default: $GIDEON_LOG_FILE or logsPath from gideon.yaml).
  -h, --help         Show this help.
`

export interface CliIo {
  out: (s: string) => void
  err: (s: string) => void
  deps?: RewriteDeps
}

function formatCounts(label: string, c: Counts) {
  const parts = CATEGORIES.map((k) => `${k}=${c.byCategory[k]}`).join(" ")
  return `${label}: ${c.total} matching entries (${parts})\n`
}

/** Runs the CLI and returns its exit code. */
export async function runCli(argv: string[], env: Env, io: CliIo): Promise<number> {
  let apply = false
  let writerStopped = false
  let file = env.GIDEON_PURGE_FILE
  let log: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--apply") apply = true
    else if (a === "--dry-run") apply = false
    else if (a === "--writer-stopped") writerStopped = true
    else if (a === "--file" || a === "--log") {
      const v = argv[++i]
      if (!v) {
        io.err(`${a} needs a value\n${CLI_USAGE}`)
        return 2
      }
      if (a === "--file") file = v
      else log = v
    } else if (a === "-h" || a === "--help") {
      io.out(CLI_USAGE)
      return 0
    } else {
      io.err(`unknown option: ${a}\n${CLI_USAGE}`)
      return 2
    }
  }
  if (apply && !writerStopped) {
    io.err(
      "refusing to --apply without --writer-stopped: gideon appends to the log continuously.\n" +
        "Stop gideon first (the host purge unit does this), then pass --writer-stopped.\n",
    )
    return 2
  }

  let loaded: LoadedIdentifiers
  try {
    loaded = await loadIdentifiersFile(file)
  } catch (e) {
    io.err(`${(e as Error).message}\n`)
    return 1
  }
  const logFile = log ?? (await resolveLogFileFromEnv(env))
  const matcher = buildMatcher(loaded.ids)
  try {
    const report = await processLogs(logFile, matcher, apply ? "apply" : "scan", io.deps)
    io.out(apply ? "Applied.\n" : "Dry run (nothing changed). Use --apply --writer-stopped to delete.\n")
    io.out(formatCounts("live log", report.current))
    io.out(formatCounts("rotated logs", report.rotated))
    io.out(`files scanned: ${report.files}, skipped: ${report.skipped}\n`)
    if (apply) {
      await appendAudit(auditFile(env), { source: "cli", action: "apply", rawLog: report.current, rotatedLogs: report.rotated })
    }
    return 0
  } catch (e) {
    io.err(`purge failed: ${(e as Error).message}\n`)
    return 1
  }
}
