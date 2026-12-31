// Shared core of "purge own test data", used by the dashboard (/api/purge) and the
// host CLI (scripts/purge-own-data.mjs). The CLI runs this file directly with
// `node --experimental-strip-types`, so it must only use erasable TypeScript syntax
// and import nothing but node: built-ins and the `yaml` package (no "@/" aliases).
//
// Matching is literal: exact IPs / CIDR ranges, exact usernames and plain substrings.
// No value from the identifiers file is ever turned into a regular expression, and
// error messages name the offending entry by position, never by value.
import { createHash, randomBytes } from "node:crypto"
import { constants, createReadStream, createWriteStream, type BigIntStats } from "node:fs"
import fs from "node:fs/promises"
import net from "node:net"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { createGunzip, createGzip } from "node:zlib"
import YAML from "yaml"
import { formForPurge } from "./hidden-chars.ts"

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
// The merged list: the identifiers file and the values that are always masked
// ---------------------------------------------------------------------------

/** In the data directory; edited on the core config page. */
export const LIST_FILE = "owner-identifiers.json"
/** Shared address space (RFC 6598), which private networks between one's own machines use. */
export const DEFAULT_IPS = ["100.64.0.0/10"]

/** `maskOnlyIps` are masked like `ips`, but a purge never looks for them. Files from before it have no such key. */
export const LISTS = ["ips", "maskOnlyIps", "hostnames", "usernames"] as const
export type MaskLists = Record<(typeof LISTS)[number], string[]>
export const noLists = (): MaskLists => ({ ips: [], maskOnlyIps: [], hostnames: [], usernames: [] })
export const noIdentifiers = (): Identifiers => ({ ips: [], usernames: [], userAgents: [], strings: [] })

export const HOSTNAME = /^(?=.{1,253}$)[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?$/u
export const isIp = (v: string) => normalizeIp(v) !== null
export const isIpOrRange = (v: string) => isIp(v.split("/")[0])

/**
 * Checks lists from the file or a form, by the same rules as the purge file. Throws
 * PurgeFileError. An address among the host names stays there: it is masked and never purged.
 */
export function checkLists(input: unknown): MaskLists {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new PurgeFileError("not_mapping")
  const { ips = [], maskOnlyIps = [], hostnames = [], usernames = [], ...rest } = input as Record<string, unknown>
  const [unknown] = Object.keys(rest).filter((k) => k !== "version")
  if (unknown !== undefined) throw new PurgeFileError("unknown_key", unknown.slice(0, 40))
  /** `list` by the rules of `like`. A problem is named after the list it is in. */
  const checked = (name: (typeof LISTS)[number], like: "ips" | "usernames", list: unknown) => {
    if (Array.isArray(list) && !list.length) return []
    try {
      return validateIdentifiers({ [like]: list })[like]
    } catch (e) {
      throw e instanceof PurgeFileError ? new PurgeFileError(e.code, e.where.replace(like, name)) : e
    }
  }
  // As usernames, for the rules that hold for any text.
  const hosts = checked("hostnames", "usernames", hostnames).map((h) => h.trim().replace(/\.$/, ""))
  const bad = hosts.findIndex((h) => !HOSTNAME.test(h) && !isIp(h))
  if (bad >= 0) throw new PurgeFileError("bad_hostname", `hostnames[${bad}]`)
  return { ips: checked("ips", "ips", ips), maskOnlyIps: checked("maskOnlyIps", "ips", maskOnlyIps), hostnames: hosts, usernames: checked("usernames", "usernames", usernames) }
}

/** DASHBOARD_OWNER_IDENTIFIERS: what each entry is, is told by its form. Bad entries are skipped. */
export function parseListVar(raw: string | undefined): MaskLists & { bad: number } {
  const out = { ...noLists(), bad: 0 }
  for (const entry of (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const key = isIpOrRange(entry) ? "ips" : entry.includes(".") && HOSTNAME.test(entry) ? "hostnames" : "usernames"
    try {
      out[key].push(...checkLists({ [key]: [entry] })[key])
    } catch {
      out.bad++
    }
  }
  return out
}

export interface PurgeList {
  ids: Identifiers
  /** Host names are on the list. They are masked, but select nothing: attackers send them too. */
  hostnames: boolean
}

/**
 * Everything a purge looks for: the identifiers file, the list of always masked values, the
 * environment variable and the default range. Throws PurgeFileError when a file is damaged,
 * so that nothing is counted or deleted by half a list. `maskOnlyIps` and addresses among the
 * host names are left out here, and so from every count, preview and purge.
 */
export async function loadPurgeList(purgeFile: string | undefined, env: Env = process.env): Promise<PurgeList> {
  const exists = (file: string) => fs.access(file).then(() => true, () => false)
  const own = purgeFile && (await exists(purgeFile)) ? (await loadIdentifiersFile(purgeFile)).ids : noIdentifiers()
  const listFile = path.join(/*turbopackIgnore: true*/ dataDir(env), LIST_FILE)
  let list = noLists()
  if (await exists(listFile)) {
    let data: unknown
    try {
      data = JSON.parse(await fs.readFile(listFile, "utf8"))
    } catch (e) {
      throw new PurgeFileError(e instanceof SyntaxError ? "not_mapping" : "unreadable", LIST_FILE)
    }
    list = checkLists(data)
  }
  const fromVar = parseListVar(env.DASHBOARD_OWNER_IDENTIFIERS)
  const defaults = env.DASHBOARD_OWNER_DEFAULTS === "false" ? [] : DEFAULT_IPS
  const ids: Identifiers = {
    ips: [...new Set([...defaults, ...fromVar.ips, ...list.ips, ...own.ips])],
    usernames: [...new Set([...fromVar.usernames, ...list.usernames, ...own.usernames])],
    userAgents: own.userAgents,
    strings: own.strings,
  }
  if (CATEGORIES.every((c) => !ids[c].length)) throw new PurgeFileError(purgeFile ? "no_identifiers" : "unset")
  return { ids, hostnames: [...fromVar.hostnames, ...list.hostnames].some((h) => !isIp(h)) }
}

// ---------------------------------------------------------------------------
// The run file: what was confirmed in the dashboard, for the host to purge
// ---------------------------------------------------------------------------

/** Next to the identifiers file, mode 0600. It holds the confirmed values, and only until they are purged. */
export const RUN_FILE = "purge-run.json"
export const runFileOf = (purgeFile: string) => path.join(/*turbopackIgnore: true*/ path.dirname(purgeFile), RUN_FILE)
/** A confirmation that the host has not carried out by then is no longer one. */
export const RUN_TTL_MS = 60 * 60_000
/** How far apart the clocks of the dashboard and the host can be. */
const CLOCK_SKEW_MS = 5 * 60_000

export type Run =
  /** No file, or a purge that was finished long ago. */
  | { state: "missing" }
  /** `failed`: the host tried and did not finish. It can try again, and so can the dashboard. */
  | { state: "confirmed"; ids: Identifiers; at: number; text: string; failed: boolean }
  /** Confirmed too long ago. */
  | { state: "stale"; failed: boolean }
  /** Purged just now. A second start by the same trigger must not take this for "missing". */
  | { state: "done" }

/** Throws PurgeFileError when the file is damaged. */
export async function readRun(purgeFile: string, now = Date.now()): Promise<Run> {
  let text: string
  try {
    text = await fs.readFile(runFileOf(purgeFile), "utf8")
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" }
    throw new PurgeFileError("unreadable", RUN_FILE)
  }
  let data: { at?: unknown; done?: unknown; failed?: unknown; identifiers?: unknown } | null
  try {
    data = JSON.parse(text)
  } catch {
    throw new PurgeFileError("not_mapping", RUN_FILE)
  }
  const at = typeof data?.at === "string" ? Date.parse(data.at) : NaN
  if (!data || Number.isNaN(at) || at > now + CLOCK_SKEW_MS) throw new PurgeFileError("not_mapping", RUN_FILE)
  const old = now - at > RUN_TTL_MS
  if (data.done === true) return { state: old ? "missing" : "done" }
  const ids = validateIdentifiers(data.identifiers)
  const failed = data.failed === true
  return old ? { state: "stale", failed } : { state: "confirmed", ids, at, text, failed }
}

async function writeRun(purgeFile: string, content: object) {
  const file = runFileOf(purgeFile)
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`
  try {
    const h = await fs.open(tmp, "wx", 0o600)
    try {
      await h.writeFile(JSON.stringify(content))
      await h.sync()
    } finally {
      await h.close()
    }
    await fs.rename(tmp, file)
  } catch (e) {
    await fs.unlink(tmp).catch(() => {})
    throw e
  }
}

/** An earlier confirmation is still waiting for the host. */
export class RunWaitingError extends Error {}

/** Whether a confirmation waits for the host. A damaged or stale one doesn't: the host refuses it. Nor does one that failed. */
export async function isRunWaiting(purgeFile: string, now = Date.now()): Promise<boolean> {
  try {
    const run = await readRun(purgeFile, now)
    return run.state === "confirmed" && !run.failed
  } catch (e) {
    // What can't be read could be one that waits.
    if (e instanceof PurgeFileError && e.code !== "unreadable") return false
    throw e
  }
}

/** Confirms these. Throws RunWaitingError, and changes nothing, while the host has yet to purge what was confirmed before. */
export async function confirmRun(purgeFile: string, ids: Identifiers, now = Date.now()): Promise<void> {
  if (await isRunWaiting(purgeFile, now)) throw new RunWaitingError()
  await writeRun(purgeFile, { at: new Date(now).toISOString(), identifiers: validateIdentifiers(ids) })
}

/** Takes a confirmation back that the host was not asked to carry out. */
export const withdrawRun = (purgeFile: string) => fs.rm(runFileOf(purgeFile), { force: true })

/** After a purge: takes the values out of the file. One that was confirmed meanwhile stays. */
async function finishRun(purgeFile: string, text: string) {
  const now = await readRun(purgeFile).catch(() => null)
  if (now?.state === "confirmed" && now.text !== text) return
  await writeRun(purgeFile, { at: new Date().toISOString(), done: true })
}

/** After a purge that failed: the values stay for another try, and the dashboard can tell. */
async function failRun(purgeFile: string, text: string) {
  const now = await readRun(purgeFile)
  if (now.state === "confirmed" && now.text === text) await writeRun(purgeFile, { at: new Date(now.at).toISOString(), failed: true, identifiers: now.ids })
}

/** Whether the host tried the last confirmation and did not finish, however long ago. */
export const hasRunFailed = async (purgeFile: string) => {
  const run = await readRun(purgeFile)
  return "failed" in run && run.failed
}

/** After a purge of the whole list, which makes up for one that failed. A confirmation that still waits stays. */
async function settleFailedRun(purgeFile: string) {
  if (await hasRunFailed(purgeFile)) await writeRun(purgeFile, { at: new Date().toISOString(), done: true })
}

// ---------------------------------------------------------------------------
// Matcher
// ---------------------------------------------------------------------------

/** One thing that was found: an address, also when a range is listed, or the listed text. */
export interface Ident {
  type: Category
  value: string
}

/** The spelling that all others of an address have in common. */
const canonicalIp = ({ addr, family }: { addr: string; family: 4 | 6 }) =>
  family === 4 ? addr : new net.SocketAddress({ address: addr, family: "ipv6" }).address

/** Tells a listed address, and gives its common spelling. */
function ipFinder(ips: string[]): (raw: string) => string | null {
  const blocks = new net.BlockList()
  for (const entry of ips) {
    const [addr, prefix] = entry.split("/")
    const ip = normalizeIp(addr)!
    const family = ip.family === 4 ? "ipv4" : "ipv6"
    if (prefix === undefined) blocks.addAddress(ip.addr, family)
    else blocks.addSubnet(ip.addr, Number(prefix), family)
  }
  return (raw) => {
    const ip = ips.length ? normalizeIp(raw) : null
    return ip && blocks.check(ip.addr, ip.family === 4 ? "ipv4" : "ipv6") ? canonicalIp(ip) : null
  }
}

export interface AddressSpan {
  from: number
  to: number
  ip: string
}
const V4 = /(?<!\d)\d{1,3}(?:(?:\\{0,2}\.|\[\.\]|-)\d{1,3}){3}(?!\d)/g
const V6 = /[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(?:%\w{1,16})?/g

/** Listed IPv4 addresses in a text, also as 192-0-2-1 or 192[.]0[.]2[.]1. */
export function findV4(text: string, isListed: (ip: string) => boolean): AddressSpan[] {
  const out: AddressSpan[] = []
  V4.lastIndex = 0
  for (let m = V4.exec(text); m; m = V4.exec(text)) {
    const ip = m[0].split(/\D+/).map(Number).join(".")
    if (isListed(ip)) out.push({ from: m.index, to: m.index + m[0].length, ip })
    // The address can start at a later number: "1.2.100.64.0.1".
    else V4.lastIndex = m.index + /^\d+/.exec(m[0])![0].length
  }
  return out
}

/** Listed IPv6 addresses: each in a run of hex digits and colons, which can have a word before it or a port after it. */
export function findV6(text: string, isListed: (ip: string) => boolean): AddressSpan[] {
  const out: AddressSpan[] = []
  for (const { 0: run, index } of text.matchAll(V6)) {
    const end = run.length - /[:.]*$/.exec(run)![0].length
    const ends = [run.length, end, run.slice(0, end).lastIndexOf(":")]
    search: for (let from = 0, tries = 0; from >= 0 && from < run.length && tries < 3; from = run.indexOf(":", from) + 1 || -1, tries++) {
      for (const to of ends) {
        const ip = run.slice(from, to)
        if (!net.isIPv6(ip) || !isListed(ip)) continue
        out.push({ from: index + from, to: index + to, ip })
        break search
      }
    }
  }
  return out
}

/** What takes the place of a match in a text that is kept. */
export const PURGED = "[purged]"

/** The same identifiers in free text, such as a note. */
export interface OwnText {
  match(text: string): boolean
  /** `text` with each match swapped for PURGED. */
  replace(text: string): string
  identify(text: string): Ident[]
}

/** A letter with or without a mark, or a digit. Hangul fillers are letters to Unicode, but show as a blank. */
const LETTER = "(?![\\u115f\\u1160\\u3164\\uffa0\\u17b4\\u17b5])[\\p{L}\\p{N}\\p{M}]"
const LETTER_BEFORE = new RegExp(`${LETTER}$`, "u")
const LETTER_AFTER = new RegExp(`^${LETTER}`, "u")

/** What a person reads: without characters that take up no width, accents composed. */
const asRead = (text: string) => formForPurge(text)?.text ?? text
/** What to look for in such a text. A listed value can have such characters too, and what is left of it can be too short. */
const spellings = (value: string, min = 1) => [...new Set([asRead(value), asRead(value).normalize("NFC")])].filter((v) => v.length >= min)

export function buildTextMatcher(ids: Identifiers): OwnText {
  const ipOf = ipFinder(ids.ips)
  const words = (["usernames", "userAgents", "strings"] as const).flatMap((type) => ids[type].map((value) => ({ type, value, as: spellings(value, type === "usernames" ? 1 : MIN_SUBSTRING) })))
  const spans = (raw: string) => {
    const out: { from: number; to: number; ident: Ident }[] = []
    const form = formForPurge(raw)
    const text = form?.text ?? raw
    const add = (from: number, to: number, ident: Ident) => out.push({ from: form ? form.start(from) : from, to: form ? form.end(to) : to, ident })
    if (ids.ips.length) {
      for (const find of [findV4, findV6]) {
        for (const { from, to, ip } of find(text, (v) => ipOf(v) !== null)) add(from, to, { type: "ips", value: ipOf(ip)! })
      }
    }
    for (const { type, value, as } of words) {
      for (const v of as) {
        // One or two letters are in too many words, so those only count as the whole text.
        if (type === "usernames" && [...v].length < 3) {
          if (text === v) add(0, v.length, { type, value })
          continue
        }
        for (let from = text.indexOf(v); from !== -1; from = text.indexOf(v, from + 1)) {
          const to = from + v.length
          if (type === "usernames" && (LETTER_BEFORE.test(text.slice(Math.max(0, from - 2), from)) || LETTER_AFTER.test(text.slice(to, to + 2)))) continue
          add(from, to, { type, value })
        }
      }
    }
    return out.sort((a, b) => a.from - b.from || b.to - a.to)
  }
  return {
    match: (text) => spans(text).length > 0,
    identify: (text) => distinct(spans(text).map((s) => s.ident)),
    replace: (text) => {
      let out = ""
      let done = 0
      for (const { from, to } of spans(text)) {
        if (from >= done) out += text.slice(done, from) + PURGED
        done = Math.max(done, to)
      }
      return out + text.slice(done)
    },
  }
}

export const identKey = (i: Ident) => `${i.type}\0${i.value}`
export const distinct = (list: Ident[]): Ident[] => (list.length < 2 ? list : [...new Map(list.map((i) => [identKey(i), i])).values()])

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
  /** What it matches. */
  identify(ev: EventLike): Ident[]
}

export function buildMatcher(ids: Identifiers): Matcher {
  const ipOf = ipFinder(ids.ips)
  /** By each spelling, the value as it is listed. */
  const usernames = new Map(ids.usernames.flatMap((u) => spellings(u).map((s) => [s, u])))
  const listed = (["userAgents", "strings"] as const).map((type) => [type, ids[type].map((value) => ({ value, as: spellings(value, MIN_SUBSTRING) }))] as const)
  const valuesOf = new Map<Category, { value: string; as: string[] }[]>(listed)

  const matcher: Matcher = {
    match: (ev) => [...new Set(matcher.identify(ev).map((i) => i.type))],
    identify(ev) {
      const hits: Ident[] = []
      const search = (type: Category, given: string[]) => {
        const texts = given.map(asRead)
        for (const { value, as } of valuesOf.get(type)!) if (texts.some((t) => as.some((v) => t.includes(v)))) hits.push({ type, value })
      }
      if (ids.ips.length) {
        for (const raw of [str(ev.SourceIp), str(ev.RemoteAddr)]) {
          const value = raw && ipOf(hostOf(asRead(raw)))
          if (value) hits.push({ type: "ips", value })
        }
      }
      const user = usernames.get(asRead(str(ev.User)))
      if (user !== undefined) hits.push({ type: "usernames", value: user })
      if (ids.userAgents.length) search("userAgents", [str(ev.UserAgent), ...headerValues(ev, "user-agent")])
      if (ids.strings.length) {
        search("strings", [
          ...STRING_FIELDS.map((f) => str(ev[f])),
          ...stringValues(ev.HeadersMap),
          ...stringValues(ev.Metadata),
          ...stringValues(ev.ArtifactURLs),
          ...deepStrings(ev.Analysis),
          ...deepStrings(ev.Static),
          ...deepStrings(ev.Enrichment),
          ...deepStrings(ev.Detonation),
          ...deepStrings(ev.Alerts),
        ])
      }
      return distinct(hits)
    },
  }
  return matcher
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
 * The event of a log line. Only JSON lines carrying an `event` object are candidates for a
 * purge (gideon's "New Event" lines and their debug duplicates); anything else is kept as-is.
 */
export function lineEvent(line: string): EventLike | null {
  const s = line.trimStart()
  if (!s.startsWith("{")) return null
  let entry: unknown
  try {
    entry = JSON.parse(s)
  } catch {
    return null
  }
  const ev = (entry as { event?: unknown } | null)?.event
  return ev && typeof ev === "object" && !Array.isArray(ev) ? (ev as EventLike) : null
}

/** Categories a log line matches. */
export function lineHits(line: string, matcher: Matcher): Category[] {
  const ev = lineEvent(line)
  return ev ? matcher.match(ev) : []
}

export interface LogFile {
  path: string
  /** The live file gideon appends to (vs. a rotated sibling). */
  current: boolean
  gzip: boolean
  /** Set when the file is listed but cannot be processed. */
  skip?: "symlink" | "not_file" | "unsupported_compression"
}

/** A file as it was when it was listed. */
export interface ListedFile extends LogFile {
  st: BigIntStats
}

const OTHER_COMPRESSION = [".bz2", ".xz", ".zst", ".lz4", ".zip", ".7z"]
const TMP_MARK = ".purge-"

/**
 * The live log plus rotated siblings in the same directory: "<name>.1",
 * "<name>.2.gz", "<name>-20260101.gz" and similar. Our own temp files are ignored.
 * `strict`: throws when the directory can't be read, where there would be no files otherwise.
 */
export async function listLogFiles(logFile: string, { strict = false } = {}): Promise<ListedFile[]> {
  const dir = path.dirname(logFile)
  const base = path.basename(logFile)
  const names = await fs.readdir(dir).catch((e) => {
    if (strict) throw e
    return [] as string[]
  })
  const out: ListedFile[] = []
  for (const name of names.sort()) {
    const current = name === base
    if (!current && !name.startsWith(base + ".") && !name.startsWith(base + "-")) continue
    if (name.includes(TMP_MARK) || name.endsWith(".tmp")) continue
    const p = path.join(dir, name)
    const st = await fs.lstat(p, { bigint: true }).catch(() => null)
    if (!st) continue
    const f: ListedFile = { path: p, current, gzip: name.endsWith(".gz"), st }
    if (st.isSymbolicLink()) f.skip = "symlink"
    else if (!st.isFile()) f.skip = "not_file"
    else if (OTHER_COMPRESSION.some((ext) => name.endsWith(ext))) f.skip = "unsupported_compression"
    out.push(f)
  }
  // Live file first, then rotated files in name order.
  return out.sort((a, b) => Number(b.current) - Number(a.current))
}

const NEWLINE = 0x0a

/**
 * The lines of a log as they are in the file, each with its line break. Only "\n" ends one:
 * node's readline also stops at U+2028, which JSON can have within a string.
 */
export async function* lineReader(file: string | Readable, gzip: boolean): AsyncGenerator<Buffer> {
  const raw = typeof file === "string" ? createReadStream(file) : file
  let input: Readable = raw
  if (gzip) {
    const gunzip = createGunzip()
    raw.on("error", (e: Error) => gunzip.destroy(e))
    input = raw.pipe(gunzip)
  }
  try {
    let held: Buffer[] = []
    for await (const chunk of input as AsyncIterable<Buffer>) {
      let from = 0
      for (let nl = chunk.indexOf(NEWLINE); nl !== -1; nl = chunk.indexOf(NEWLINE, from)) {
        const end = chunk.subarray(from, nl + 1)
        yield held.length ? Buffer.concat([...held, end]) : end
        held = []
        from = nl + 1
      }
      if (from < chunk.length) held.push(chunk.subarray(from))
    }
    if (held.length) yield Buffer.concat(held)
  } finally {
    raw.destroy()
  }
}

// ---- Rotation ----
//
// The log can be rotated at any time, also while it is read or purged: files get other names,
// the live one is copied and emptied, older ones are compressed. So a file is known by what it
// is (device, inode, size, time of the last change) and never by its name alone.

const idOf = (st: BigIntStats) => `${st.dev}:${st.ino}`
const isUnchanged = (a: BigIntStats, b: BigIntStats) => idOf(a) === idOf(b) && a.size === b.size && a.mtimeNs === b.mtimeNs
/** Unchanged, or the live file with new lines at its end. */
const isStill = (current: boolean, a: BigIntStats, b: BigIntStats) => isUnchanged(a, b) || (current && idOf(a) === idOf(b) && b.size > a.size)

/** Whether nothing was rotated between two listings. */
export const sameFiles = (a: ListedFile[], b: ListedFile[]) =>
  a.length === b.length && a.every((f, i) => f.path === b[i].path && f.skip === b[i].skip && isStill(f.current, f.st, b[i].st))

/** Another file has the name by now, or the file is not what it was. Listing the files again helps. */
export class LogMovedError extends Error {
  constructor(file: string) {
    super(`the log was rotated while it was read: ${file}`)
  }
}

/** A .gz that ends too early, or a copy of the live file, is still being written if it was changed in this time. */
const WRITING_MS = 10 * 60_000
export const isBeingWritten = (e: unknown, f: ListedFile) =>
  f.gzip && String((e as NodeJS.ErrnoException).code).startsWith("Z_") && Date.now() - Number(f.st.mtimeMs) < WRITING_MS
/** Errors that a rotation causes, and that are over once it is done. */
export const isMoving = (e: unknown) => e instanceof LogMovedError || ["ENOENT", "ELOOP"].includes(String((e as NodeJS.ErrnoException).code))

const HEAD = 64 * 1024
async function bytesAt(file: string, at: number, length: number): Promise<Buffer> {
  const h = await fs.open(file, "r")
  try {
    const out = Buffer.alloc(length)
    return out.subarray(0, (await h.read(out, 0, length, at)).bytesRead)
  } finally {
    await h.close()
  }
}
/** What both files have at this place, or null when it isn't the same. */
async function sharedAt(a: ListedFile, b: ListedFile, at: number, length: number): Promise<Buffer | null> {
  const [x, y] = await Promise.all([bytesAt(a.path, at, length), bytesAt(b.path, at, length)])
  return x.length === length && x.equals(y) ? x : null
}

/** The uncompressed rotated files that can be a copy of the live one, going by their size. */
function possibleCopies(files: ListedFile[]): { live: ListedFile; f: ListedFile; size: number; length: number }[] {
  const live = files.find((f) => f.current && !f.skip)
  if (!live) return []
  return files
    .filter((f) => !f.current && !f.skip && !f.gzip && f.st.size && f.st.size <= live.st.size)
    .map((f) => ({ live, f, size: Number(f.st.size), length: Math.min(Number(f.st.size), HEAD) }))
}

/**
 * The files without a copy that the live one was not emptied after yet. All of its lines are in
 * the live file too, and each would count twice. Lines have a time and an ID, so two logs don't
 * begin alike unless one is a copy. The end is compared too: what only the copy has must count.
 */
export async function withoutCopies(files: ListedFile[]): Promise<ListedFile[]> {
  const copies = new Set<ListedFile>()
  for (const { live, f, size, length } of possibleCopies(files)) {
    try {
      if ((await sharedAt(f, live, 0, length)) && (await sharedAt(f, live, size - length, length))) copies.add(f)
    } catch (e) {
      if (!isMoving(e)) throw e
    }
  }
  return files.filter((f) => !copies.has(f))
}

/**
 * Whether the live file is being copied, or was copied and not emptied yet. Until it is empty, no
 * file may be replaced: the rest of the copy would go to a file that has no name any more, and
 * then be deleted from the live one. Only the start is compared, for this must not miss a copy.
 *
 * Two files can also have the same lines for good, after a rotation that was broken off or that
 * came at the moment a file was replaced. So a file doesn't count when this purge wrote it, or
 * when nobody has touched it for a while (a copy can be given an old mtime, but no old ctime).
 */
async function isRotating(files: ListedFile[], isOurs: (f: ListedFile) => boolean): Promise<boolean> {
  for (const { live, f, length } of possibleCopies(files)) {
    if (isOurs(f) || Date.now() - Number(f.st.ctimeMs) >= WRITING_MS) continue
    try {
      const head = (await sharedAt(f, live, 0, length))?.toString("utf8")
      // What gideon writes at each start is the same in every log, and is no copy by itself.
      if (head && (!head.endsWith("\n") || head.split("\n").some((l) => lineEvent(l)))) return true
    } catch (e) {
      if (!isMoving(e)) throw e
      return true
    }
  }
  return false
}

/** The matching lines of a file, by a hash of the line: how often it is there and what it matches. */
type Found = Map<string, { n: number; hits: Category[] }>

/** The lines of a file that is open, without those that match, which go into `found`. */
async function* keptLines(input: Readable, gzip: boolean, matcher: Matcher, found: Found, signal?: AbortSignal) {
  for await (const line of lineReader(input, gzip)) {
    signal?.throwIfAborted()
    const text = line.toString("utf8")
    const hits = lineHits(text, matcher)
    if (!hits.length) {
      yield line
      continue
    }
    const key = createHash("sha256").update(text.trimEnd()).digest("base64")
    const known = found.get(key)
    if (known) known.n++
    else found.set(key, { n: 1, hits })
  }
}

const countFound = (found: Found): Counts => {
  const out = emptyCounts()
  for (const { n, hits } of found.values()) for (let i = 0; i < n; i++) addHits(out, hits)
  return out
}

/** Opens a file to read it, if it is still the one that was listed. */
async function openLog(f: LogFile | ListedFile) {
  const h = await fs.open(f.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = await h.stat({ bigint: true })
    if (!st.isFile() || ("st" in f && !isStill(f.current, f.st, st))) throw new LogMovedError(f.path)
    return { h, st }
  } catch (e) {
    await h.close()
    throw e
  }
}

/** All of an open file. A stream made by the handle would close it at the end. */
const contentOf = (h: fs.FileHandle) =>
  Readable.from(
    (async function* () {
      for (let at = 0; ; ) {
        const { buffer, bytesRead } = await h.read(Buffer.allocUnsafe(HEAD), 0, HEAD, at)
        if (!bytesRead) return
        at += bytesRead
        yield buffer.subarray(0, bytesRead)
      }
    })(),
  )

export interface RewriteDeps {
  /** Overridable for tests. */
  chown?: (file: string, uid: number, gid: number) => Promise<void>
  /** A rotated file that was changed in this time can still be being written. */
  quietMs?: number
  /** How long to wait for a rotation that is under way, and how often. */
  waitMs?: number
  tries?: number
  /** How long to wait for the live file to be emptied after it was copied. */
  copyMs?: number
  /** Stops the work, and leaves no temporary file. */
  signal?: AbortSignal
}

interface Done {
  /** The file that has only lines to keep: the same one if nothing matched. */
  st: BigIntStats
  found: Found
  /** This purge wrote it. */
  isOurs?: boolean
}

/** It failed when the file was replaced already: `found` is what was removed from it. */
class ReplacedError extends Error {
  found: Found
  constructor(cause: unknown, found: Found) {
    super((cause as Error).message, { cause })
    this.found = found
  }
}

/** Finds the matching lines without changing anything. */
async function scan(f: LogFile, matcher: Matcher, signal?: AbortSignal): Promise<Done> {
  const { h, st } = await openLog(f)
  try {
    const found: Found = new Map()
    for await (const line of keptLines(contentOf(h), f.gzip, matcher, found, signal)) void line
    if (!isStill(f.current, st, await h.stat({ bigint: true }))) throw new LogMovedError(f.path)
    return { st, found }
  } finally {
    await h.close()
  }
}

/** For a look at all files right before and right after one is replaced. */
interface Around {
  list: () => Promise<ListedFile[]>
  /** It can still be being written. */
  isFresh: (f: ListedFile) => boolean
  isRotating: (files: ListedFile[]) => Promise<boolean>
}

/**
 * Removes matching lines: filter into a temp file in the same directory, fsync,
 * copy mode and owner, then rename over the original. The original is left alone
 * when nothing matches, and the rewrite is given up if the name stands for another
 * file by then or the file changed meanwhile (the writer must be stopped).
 */
async function rewrite(f: LogFile, matcher: Matcher, deps: RewriteDeps, around?: Around): Promise<Done> {
  const dir = path.dirname(f.path)
  const tmp = path.join(dir, `.${path.basename(f.path)}${TMP_MARK}${randomBytes(6).toString("hex")}.tmp`)
  const { h, st: before } = await openLog(f)
  const found: Found = new Map()
  async function* kept() {
    for await (const line of keptLines(contentOf(h), f.gzip, matcher, found, deps.signal)) {
      yield line
      if (line[line.length - 1] !== NEWLINE) yield Buffer.from("\n") // what gideon appends next is a line of its own
    }
  }
  let after: BigIntStats
  let isReplaced = false
  try {
    const out = createWriteStream(tmp, { flags: "wx", mode: 0o600 })
    if (f.gzip) await pipeline(Readable.from(kept()), createGzip(), out)
    else await pipeline(Readable.from(kept()), out)

    if (!found.size) {
      await fs.unlink(tmp)
      // Under whatever name it has by now.
      if (!isStill(f.current, before, await h.stat({ bigint: true }))) throw new LogMovedError(f.path)
      return { st: before, found }
    }
    const t = await fs.open(tmp, "r+")
    try {
      await t.sync()
    } finally {
      await t.close()
    }
    await fs.chmod(tmp, Number(before.mode) & 0o7777)
    const [uid, gid] = [Number(before.uid), Number(before.gid)]
    if (uid !== process.getuid?.() || gid !== process.getgid?.()) await (deps.chown ?? fs.chown)(tmp, uid, gid)
    after = await fs.lstat(tmp, { bigint: true })
    const others = (all: ListedFile[] = []) => all.filter((x) => x.path !== f.path)
    const all = await around?.list()
    const othersBefore = others(all)
    if (around && (othersBefore.some(around.isFresh) || (await around.isRotating(all!)))) throw new LogMovedError(f.path)
    const now = await fs.lstat(f.path, { bigint: true })
    if (!isUnchanged(before, now)) {
      // gideon goes on writing to the file it has open, so what it writes after a rename is lost.
      if (isStill(f.current, before, now)) throw new Error(`file changed while purging (is the writer really stopped?): ${f.path}`)
      throw new LogMovedError(f.path)
    }
    await fs.rename(tmp, f.path)
    isReplaced = true
    // No check can be one with the rename, so the name can have been given to another file in
    // between. A rotation leaves traces: then this fails, for what was replaced is not known.
    const placed = await fs.lstat(f.path, { bigint: true }).catch(() => null)
    const isOurs = placed && isStill(f.current, after, placed)
    if (!isOurs || !isUnchanged(before, await h.stat({ bigint: true })) || !sameFiles(othersBefore, others(await around?.list()))) {
      throw new Error(`the log was rotated at the very moment a file was replaced, so a few lines can be missing or there twice: ${f.path}`)
    }
  } catch (e) {
    await fs.unlink(tmp).catch(() => {})
    throw isReplaced ? new ReplacedError(e, found) : e
  } finally {
    await h.close()
  }
  // Persist the rename itself; not every platform can fsync a directory.
  const d = await fs.open(dir, "r").catch(() => null)
  if (d) await d.sync().catch(() => {}).finally(() => d.close())
  return { st: after, found, isOurs: true }
}

/** Counts matching lines without changing anything. */
export const scanLogFile = async (f: LogFile, matcher: Matcher): Promise<Counts> => (f.skip ? emptyCounts() : countFound((await scan(f, matcher)).found))

/** Removes matching lines from one file. */
export const rewriteLogFile = async (f: LogFile, matcher: Matcher, deps: RewriteDeps = {}): Promise<Counts> =>
  f.skip ? emptyCounts() : countFound((await rewrite(f, matcher, deps)).found)

export interface LogReport {
  current: Counts
  rotated: Counts
  /** Number of files scanned. */
  files: number
  /** Files listed but not processed (symlinks, unsupported compression). */
  skipped: number
}

/** Matching lines can be left. `report` has what was removed until then. */
export class PurgeIncompleteError extends Error {
  report: LogReport
  constructor(cause: unknown, report: LogReport) {
    super((cause as Error).message, { cause })
    this.report = report
  }
}

/** Temporary files of a purge that was killed. */
async function removeLeftovers(logFile: string) {
  const dir = path.dirname(logFile)
  const base = `.${path.basename(logFile)}`
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    if (name.startsWith(base) && /^(?:[.-].*)?\.purge-[0-9a-f]{12}\.tmp$/.test(name.slice(base.length))) await fs.unlink(path.join(dir, name)).catch(() => {})
  }
}

/**
 * Counts or removes the matching lines of the log and its rotated files. The files are listed
 * again until each one that is there was looked at as it is now. If that takes too long, this
 * throws. This is a safety net: only a lock that both take keeps a rotation from getting past it.
 */
export async function processLogs(
  logFile: string,
  matcher: Matcher,
  mode: "scan" | "apply",
  deps: RewriteDeps = {},
): Promise<LogReport> {
  const { quietMs = 2_000, waitMs = 500, tries = 120, copyMs = 30_000, signal } = deps
  const apply = mode === "apply"
  if (apply) await removeLeftovers(logFile)
  // Without its directory, nothing is known about the log, and nothing was purged.
  const list = async () => (apply ? listLogFiles(logFile, { strict: true }) : withoutCopies(await listLogFiles(logFile)))

  /** By device and inode: the files that were looked at, as they were then. */
  const done = new Map<string, Done>()
  const isDone = (f: ListedFile) => {
    const known = done.get(idOf(f.st))
    return !!known && isStill(f.current, known.st, f.st)
  }
  const isFresh = (f: ListedFile) => !f.current && !f.skip && !isDone(f) && Math.abs(Date.now() - Number(f.st.mtimeMs)) < quietMs

  /** But for copies, whose lines are in the live file too. */
  let atStart: BigIntStats[] = []
  /** Lines that were counted, to count one only once when a rotation made a copy of it meanwhile. */
  const counted = new Map<string, number>()
  const report: LogReport = { current: emptyCounts(), rotated: emptyCounts(), files: 0, skipped: 0 }
  const count = (f: ListedFile, found: Found) => {
    const isNew = !atStart.some((st) => isStill(f.current, st, f.st))
    for (const [key, { n, hits }] of found) {
      const before = counted.get(key) ?? 0
      for (let i = isNew ? before : 0; i < n; i++) addHits(f.current ? report.current : report.rotated, hits)
      counted.set(key, isNew ? Math.max(before, n) : before + n)
    }
  }
  const around: Around = { list, isFresh, isRotating: (files) => isRotating(files, (f) => isDone(f) && !!done.get(idOf(f.st))!.isOurs) }
  const tooLong = () => new Error("the log files kept changing: a rotation, a copy or a compression was not finished in time")

  try {
    let files = await list()
    atStart = (await withoutCopies(files)).map((f) => f.st)
    let rotatingSince: number | null = null
    for (let i = 0; i < tries; i++) {
      signal?.throwIfAborted()
      const todo = files.filter((f) => !f.skip && !isDone(f))
      if (!todo.length) {
        // A file can be missed when it gets another name while the files are listed.
        const again = await list()
        if (sameFiles(files, again)) {
          const read = files.filter((f) => !f.skip)
          if (!apply) for (const f of read) count(f, done.get(idOf(f.st))!.found)
          return { ...report, files: read.length, skipped: files.length - read.length }
        }
        files = again
        continue
      }
      // Looked at before anything is replaced: without its listed lines, the live file and the copy differ.
      const rotating = apply && (await around.isRotating(files))
      rotatingSince = rotating ? (rotatingSince ?? performance.now()) : null
      if (rotatingSince !== null && performance.now() - rotatingSince >= copyMs) throw tooLong()
      // Replacing a file that is still being written would lose the rest of it.
      let wait = apply && (rotating || todo.some(isFresh))
      if (!wait) {
        for (const f of todo) {
          try {
            const result = apply ? await rewrite(f, matcher, deps, around) : await scan(f, matcher, signal)
            done.set(idOf(result.st), result)
            if (apply) count(f, result.found)
          } catch (e) {
            if (e instanceof ReplacedError) count(f, e.found)
            if (!isMoving(e) && !isBeingWritten(e, f)) throw e
            wait = true
            if (isMoving(e)) break
          }
        }
      }
      if (wait) await sleep(waitMs, undefined, { signal })
      files = await list()
    }
    throw tooLong()
  } catch (e) {
    throw apply ? new PurgeIncompleteError(e, report) : e
  }
}

// ---------------------------------------------------------------------------
// Alert history (dashboard-owned)
// ---------------------------------------------------------------------------

export interface HistoryLike {
  groupBy?: string | null
  groups: { key: string; count: number }[]
  ruleName?: string
  deliveries?: { error?: string }[]
}

/**
 * Drops alert groups whose key (a value of the rule's group-by field) matches, and entries
 * left with no groups. In the messages of the others (the rule's name and delivery errors)
 * `text` replaces matches. `hit` is told of each group and message, with what it matched.
 */
export function filterHistory<T extends HistoryLike>(
  entries: T[],
  matcher: Matcher,
  text?: OwnText,
  hit: (idents: Ident[]) => void = () => {},
): { kept: T[]; removedEntries: number; removedGroups: Counts; texts: number } {
  const removedGroups = emptyCounts()
  let removedEntries = 0
  let texts = 0
  const scrub = (s: string) => {
    const idents = text?.identify(s) ?? []
    if (!idents.length) return s
    texts++
    hit(idents)
    return text!.replace(s)
  }
  const kept: T[] = []
  for (const e of entries) {
    const field = e.groupBy
    const groups = !field || !Array.isArray(e.groups) ? e.groups : e.groups.filter((g) => {
      const idents = matcher.identify({ [field]: g.key })
      if (idents.length) hit(idents)
      addHits(removedGroups, [...new Set(idents.map((i) => i.type))])
      return idents.length === 0
    })
    const out = { ...e, groups }
    if (typeof e.ruleName === "string") out.ruleName = scrub(e.ruleName)
    if (Array.isArray(e.deliveries)) out.deliveries = e.deliveries.map((d) => (typeof d?.error === "string" ? { ...d, error: scrub(d.error) } : d))
    if (groups !== e.groups && !groups.length && e.groups.length) removedEntries++
    else kept.push(out)
  }
  return { kept, removedEntries, removedGroups, texts }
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
  /** The last four are about sharing, with the number of items under `stores`. */
  action: "confirm" | "apply" | "save" | "share" | "share_unknown" | "unshare" | "stix"
  /** With whom something was shared, when that isn't OTX. */
  service?: "opencti"
  /** Number of identifiers per category after a save. */
  identifiers?: Record<Category, number>
  rawLog?: Counts
  rotatedLogs?: Counts
  /** Records changed or removed, per store. */
  stores?: Record<string, number>
  rawLogRequested?: boolean
  /** The purge failed after it had removed these. */
  incomplete?: true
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
Identifiers are read from GIDEON_PURGE_FILE (or --file), the dashboard's list of always
masked values in DASHBOARD_DATA_DIR and DASHBOARD_OWNER_IDENTIFIERS. 100.64.0.0/10 is
included unless DASHBOARD_OWNER_DEFAULTS=false. Host names and mask-only addresses select
nothing.

  --dry-run          Count matches of every identifier only (default).
  --apply            Rewrite the log files. Requires --writer-stopped. When a purge was
                     confirmed in the dashboard (purge-run.json next to the identifiers
                     file), only what was confirmed is purged, and nothing when that
                     file is damaged or more than an hour old. Without it: every identifier.
  --confirmed        Only what was confirmed in the dashboard, and nothing when there is no
                     purge-run.json. Always use this when a trigger starts the command.
  --all              With --apply: every identifier, whatever was confirmed.
  --writer-stopped   Assert that gideon is stopped, so nothing appends meanwhile.
  --file <path>      Identifiers file (default: $GIDEON_PURGE_FILE).
  --log <path>       Live log file (default: $GIDEON_LOG_FILE or logsPath from gideon.yaml).
  -h, --help         Show this help.
`

const ALL_HINT = "Use --all to purge every identifier on the list.\n"
const NO_LOG_HINT =
  "The directory of the log doesn't exist.\n" +
  "If the log is somewhere else, set GIDEON_LOG_FILE or --log and run it again.\n" +
  "If gideon's events are only in Loki, there is no log file here to purge, so this failure is expected. " +
  "This command never purges Loki: that needs Loki's delete API.\n"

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
  let all = false
  let confirmed = false
  let writerStopped = false
  let file = env.GIDEON_PURGE_FILE
  let log: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--apply") apply = true
    else if (a === "--dry-run") apply = false
    else if (a === "--all") all = true
    else if (a === "--confirmed") confirmed = true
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
  if (confirmed && all) {
    io.err(`--confirmed and --all exclude each other\n${CLI_USAGE}`)
    return 2
  }
  if (apply && !writerStopped) {
    io.err(
      "refusing to --apply without --writer-stopped: gideon appends to the log continuously.\n" +
        "Stop gideon first (the host purge unit does this), then pass --writer-stopped.\n",
    )
    return 2
  }

  let ids: Identifiers
  let run: Run = { state: "missing" }
  try {
    if (confirmed && !file) throw new PurgeFileError("unset")
    if ((apply || confirmed) && !all && file) run = await readRun(file)
    if (confirmed && run.state === "missing") {
      io.err(`Nothing deleted: nothing is confirmed in the dashboard (no ${RUN_FILE}, or one that was finished long ago).\n`)
      return 1
    }
    if (run.state === "done") {
      io.out(`Nothing to do: what was confirmed in the dashboard is purged already. ${ALL_HINT}`)
      return 0
    }
    if (run.state === "stale") {
      io.err(`Nothing deleted: ${RUN_FILE} was confirmed more than an hour ago. Confirm again in the dashboard. ${ALL_HINT}`)
      return 1
    }
    if (run.state === "confirmed") ids = run.ids
    else {
      if (file) await loadIdentifiersFile(file) // here, one that is set must be there
      ids = (await loadPurgeList(file, env)).ids
    }
  } catch (e) {
    io.err(`${apply ? "Nothing deleted: " : ""}${(e as Error).message}\n`)
    return 1
  }
  const logFile = log ?? (await resolveLogFileFromEnv(env))
  const matcher = buildMatcher(ids)
  // Stopped from outside, it still removes its temporary file and says that it is not done.
  const stop = new AbortController()
  const onSignal = () => stop.abort(new Error("stopped"))
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const
  for (const s of signals) process.on(s, onSignal)
  try {
    const report = await processLogs(logFile, matcher, apply ? "apply" : "scan", { signal: stop.signal, ...io.deps })
    if (apply && run.state === "confirmed") await finishRun(file!, run.text)
    // The log is purged by now, whatever is wrong with that file.
    if (apply && all && file) await settleFailedRun(file).catch(() => {})
    io.out(apply ? "Applied.\n" : "Dry run (nothing changed). Use --apply --writer-stopped to delete.\n")
    io.out(formatCounts("live log", report.current))
    io.out(formatCounts("rotated logs", report.rotated))
    io.out(`files scanned: ${report.files}, skipped: ${report.skipped}\n`)
    if (apply) {
      await appendAudit(auditFile(env), { source: "cli", action: "apply", rawLog: report.current, rotatedLogs: report.rotated })
    }
    return 0
  } catch (e) {
    io.err(`${apply ? "purge" : "count"} failed: ${(e as Error).message}\n`)
    if (e instanceof PurgeIncompleteError) {
      const { current, rotated } = e.report
      const { code, syscall } = e.cause as NodeJS.ErrnoException
      const isMissing = code === "ENOENT" && syscall === "scandir"
      io.err(`The purge is NOT complete: matching entries can be left in the log. ${isMissing ? NO_LOG_HINT : "Run it again.\n"}`)
      io.err(formatCounts("removed from the live log so far", current) + formatCounts("removed from rotated logs so far", rotated))
      if (run.state === "confirmed") await failRun(file!, run.text).catch(() => {})
      if (current.total + rotated.total) {
        await appendAudit(auditFile(env), { source: "cli", action: "apply", rawLog: current, rotatedLogs: rotated, incomplete: true }).catch(() => {})
      }
    }
    return 1
  } finally {
    for (const s of signals) process.off(s, onSignal)
  }
}
