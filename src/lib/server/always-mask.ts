// Values that are masked wherever the dashboard would show them: the operator's own
// addresses, host names and usernames. ./response applies this to every answer, so a view
// or route needs no code for it. The browser gets a mask with a reference (lib/mask-ref);
// what comes back with one is resolved here.
//
// The list is put together from DASHBOARD_OWNER_IDENTIFIERS, owner-identifiers.json in
// DASHBOARD_DATA_DIR and the purge's own GIDEON_PURGE_FILE. Unless
// DASHBOARD_OWNER_DEFAULTS=false, 100.64.0.0/10 is on it too: shared address space
// (RFC 6598), which private networks between one's own machines use.
import { createCipheriv, createHmac, randomBytes } from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { tail, v4Mask, v6Mask } from "@/lib/mask"
import { aroundRefs, linkForm, mapStrings, replaceRefs, withRef } from "@/lib/mask-ref"
import { isPageChoice } from "@/lib/page-choices"
import { dataDir, normalizeIp, parseIdentifiers, PurgeFileError, validateIdentifiers } from "@/lib/purge/core"
import { isDriverId } from "@/lib/threads/automation-report"
import { gideonEnv } from "./paths"

export const LIST_FILE = "owner-identifiers.json"
const KEY_FILE = "mask.key"
const DEFAULT_IPS = ["100.64.0.0/10"]
const MAX_LIST_BYTES = 256 * 1024

export const LISTS = ["ips", "hostnames", "usernames"] as const
export type MaskLists = Record<(typeof LISTS)[number], string[]>
const noLists = (): MaskLists => ({ ips: [], hostnames: [], usernames: [] })

const inDataDir = (name: string) => path.join(/*turbopackIgnore: true*/ dataDir(), name)

// ---- The list ----

const HOSTNAME = /^(?=.{1,253}$)[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?$/u

/** Checks lists from the file or a form, by the same rules as the purge file. Throws PurgeFileError. */
export function checkLists(input: unknown): MaskLists {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new PurgeFileError("not_mapping")
  const { ips = [], hostnames = [], usernames = [], ...rest } = input as Record<string, unknown>
  const [unknown] = Object.keys(rest).filter((k) => k !== "version")
  if (unknown !== undefined) throw new PurgeFileError("unknown_key", unknown.slice(0, 40))
  const checked = (key: "ips" | "usernames", list: unknown) => (Array.isArray(list) && !list.length ? [] : validateIdentifiers({ [key]: list })[key])
  // As usernames, for the rules that hold for any text; the position is named after the real list.
  let hosts: string[]
  try {
    hosts = checked("usernames", hostnames).map((h) => h.trim().replace(/\.$/, ""))
  } catch (e) {
    throw e instanceof PurgeFileError ? new PurgeFileError(e.code, e.where.replace("usernames", "hostnames")) : e
  }
  const bad = hosts.findIndex((h) => !HOSTNAME.test(h))
  if (bad >= 0) throw new PurgeFileError("bad_hostname", `hostnames[${bad}]`)
  return { ips: checked("ips", ips), hostnames: hosts, usernames: checked("usernames", usernames) }
}

const isIpOrRange = (v: string) => normalizeIp(v.split("/")[0]) !== null

/** The environment variable: what each entry is, is told by its form. Bad entries are skipped. */
function fromEnv(raw: string | undefined): MaskLists & { bad: number } {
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

interface Compiled {
  isListed: (ip: string) => boolean
  /** Lowercase `needle`: a text without it is not searched with `source`. */
  words: { needle: string; source: string; mask: (match: string) => string }[]
}

interface Sources {
  compiled: Compiled
  env: MaskLists & { bad: number }
  file: MaskLists
  /** How many values the purge file adds. */
  purge: number
  /** Why the list file or the purge file could not be used. */
  problems: { file?: unknown; purge?: unknown }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
const hostMask = (match: string) => {
  const last = /[.\]]([^.\]]+)$/.exec(match)
  return last ? `****.${last[1]}` : "****"
}

function compile(lists: MaskLists, texts: string[]): Compiled {
  const blocks = new net.BlockList()
  for (const entry of lists.ips) {
    const [addr, prefix] = entry.split("/")
    const ip = normalizeIp(addr)!
    const family = ip.family === 4 ? "ipv4" : "ipv6"
    if (prefix === undefined) blocks.addAddress(ip.addr, family)
    else blocks.addSubnet(ip.addr, Number(prefix), family)
  }
  const words: Compiled["words"] = []
  // With the names below it: they lead to the same owner.
  for (const h of lists.hostnames) {
    words.push({
      needle: h.toLowerCase().split(".").reduce((a, b) => (b.length > a.length ? b : a)),
      source: `(?<![\\p{L}\\p{N}_-])(?:[\\p{L}\\p{N}_-]{1,63}\\.){0,8}${h.split(".").map(escape).join("(?:\\\\{0,2}\\.|\\[\\.\\])")}(?![\\p{L}\\p{N}_-])`,
      mask: hostMask,
    })
  }
  // One or two letters are in too many words, so those only count as a whole value.
  for (const u of lists.usernames) {
    words.push({ needle: u.toLowerCase(), source: [...u].length < 3 ? `^${escape(u)}$` : `(?<![\\p{L}\\p{N}])${escape(u)}(?![\\p{L}\\p{N}])`, mask: tail })
  }
  for (const s of texts) words.push({ needle: s.toLowerCase(), source: escape(s), mask: tail })
  const byKey = new Map(words.map((w) => [w.source.toLowerCase(), w]))
  return {
    isListed: (raw) => {
      const ip = normalizeIp(raw)
      return ip !== null && blocks.check(ip.addr, ip.family === 4 ? "ipv4" : "ipv6")
    },
    // The longest first, as it can hold a shorter one.
    words: [...byKey.values()].sort((a, b) => b.source.length - a.source.length),
  }
}

/** What identifies the content of a file, without reading it. */
function stamp(file: string | undefined): string {
  if (!file) return ""
  const st = fs.statSync(file, { throwIfNoEntry: false })
  return st ? `${file}\0${st.ino}\0${st.mtimeMs}\0${st.size}` : file
}

let current: { key: string; sources: Sources } | null = null

/** The list, read again when one of its sources changed. A source that broke keeps its last good values. */
function sources(): Sources {
  const listFile = inDataDir(LIST_FILE)
  const purgeFile = gideonEnv("PURGE_FILE")
  const env = process.env.DASHBOARD_OWNER_IDENTIFIERS
  const defaults = process.env.DASHBOARD_OWNER_DEFAULTS !== "false"
  const key = JSON.stringify([env, defaults, stamp(listFile), stamp(purgeFile)])
  if (current?.key === key) return current.sources

  const problems: Sources["problems"] = {}
  const read = <T>(which: "file" | "purge", file: string | undefined, parse: (text: string) => T, last: T | undefined, empty: T): T => {
    if (!file || !fs.existsSync(file)) return empty
    try {
      if (fs.statSync(file).size > MAX_LIST_BYTES) throw new PurgeFileError("too_large")
      return parse(fs.readFileSync(file, "utf8"))
    } catch (e) {
      problems[which] = e instanceof PurgeFileError ? e : new PurgeFileError(e instanceof SyntaxError ? "not_mapping" : "unreadable")
      return last ?? empty
    }
  }
  const file = read("file", listFile, (text) => checkLists(JSON.parse(text)), lastGood.file, noLists())
  const own = read("purge", purgeFile, parseIdentifiers, lastGood.purge, { ips: [], usernames: [], userAgents: [], strings: [] })
  lastGood = { file, purge: own }

  const fromVar = fromEnv(env)
  if (fromVar.bad) console.warn(`DASHBOARD_OWNER_IDENTIFIERS: ${fromVar.bad} entries are not valid and are ignored`)
  // A purge string can be anything; an address or host name among them is masked as one.
  const strings = own.strings.map((s) => s.trim())
  const ips = strings.filter((s) => isIpOrRange(s) && !s.includes("/"))
  const hosts = strings.filter((s) => !ips.includes(s) && s.includes(".") && !s.startsWith(".") && HOSTNAME.test(s))
  const texts = own.strings.filter((s) => !ips.includes(s.trim()) && !hosts.includes(s.trim()))
  const compiled = compile(
    {
      ips: [...(defaults ? DEFAULT_IPS : []), ...fromVar.ips, ...file.ips, ...own.ips, ...ips],
      hostnames: [...fromVar.hostnames, ...file.hostnames, ...hosts],
      usernames: [...fromVar.usernames, ...file.usernames, ...own.usernames],
    },
    [...texts, ...own.userAgents],
  )
  const result = { compiled, env: fromVar, file, purge: Object.values(own).flat().length, problems }
  current = { key, sources: result }
  return result
}
let lastGood: { file?: MaskLists; purge?: ReturnType<typeof parseIdentifiers> } = {}

// ---- References ----

// A reference is the value itself, encrypted: always the same for the same value, so links
// and bookmarks keep working, and to be read with the key only. Nothing has to be
// remembered. The first bytes are a check of the rest, and make each value's keystream its own.

const CHECK = 6
const g = globalThis as unknown as { __maskKeys?: Map<string, Buffer> }
const keys = (g.__maskKeys ??= new Map())

/** The key of this data directory, created the first time one is needed. */
function maskKey(): Buffer {
  const file = inDataDir(KEY_FILE)
  const known = keys.get(file)
  if (known) return known
  const read = () => {
    const hex = fs.readFileSync(file, "utf8").trim()
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`${KEY_FILE} is not a key`)
    return Buffer.from(hex, "hex")
  }
  let key: Buffer
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ dataDir(), { recursive: true })
      const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`
      fs.writeFileSync(tmp, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" })
      try {
        fs.linkSync(tmp, file) // unlike a rename, this never replaces the key of another process
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
      } finally {
        fs.unlinkSync(tmp)
      }
    }
    key = read()
  } catch (e) {
    console.warn(`masking: no usable ${KEY_FILE} (${(e as NodeJS.ErrnoException).code ?? "damaged"}); links with a masked value work until the next restart`)
    key = randomBytes(32)
  }
  keys.set(file, key)
  return key
}

const hmac = (key: Buffer, purpose: string, data: string | Buffer = "") => createHmac("sha256", key).update(`${purpose}\0`).update(data).digest()
function crypt(key: Buffer, check: Buffer, data: Buffer): Buffer {
  const iv = Buffer.alloc(16)
  check.copy(iv)
  return createCipheriv("aes-256-ctr", hmac(key, "encrypt"), iv).update(data)
}

const MAX_KNOWN = 20_000
const known = new Map<string, string>()

function reference(value: string, mask: string): string {
  const key = maskKey()
  const name = `${key.toString("latin1")}${mask}\0${value}`
  let out = known.get(name)
  if (out === undefined) {
    const text = Buffer.from(value, "utf8")
    // Padded, so that its length says little about the value's.
    const data = Buffer.alloc(8 * Math.ceil((text.length + 1) / 8))
    text.copy(data)
    const check = hmac(key, "check", text).subarray(0, CHECK)
    out = withRef(mask, Buffer.concat([check, crypt(key, check, data)]))
    if (known.size >= MAX_KNOWN) known.clear()
    known.set(name, out)
  }
  return out
}

function valueOf(id: Uint8Array): string | null {
  if (id.length <= CHECK) return null
  const key = maskKey()
  const check = Buffer.from(id.subarray(0, CHECK))
  const data = crypt(key, check, Buffer.from(id.subarray(CHECK)))
  const text = data.subarray(0, data.findLastIndex((b) => b !== 0) + 1)
  return hmac(key, "check", text).subarray(0, CHECK).equals(check) ? text.toString("utf8") : null
}

// ---- Masking ----

const V4 = /(?<!\d)\d{1,3}(?:(?:\\{0,2}\.|\[\.\]|-)\d{1,3}){3}(?!\d)/g
const V6 = /[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(?:%\w{1,16})?/g

function maskV4(text: string, { isListed }: Compiled): string {
  let out = ""
  let done = 0
  V4.lastIndex = 0
  for (let m = V4.exec(text); m; m = V4.exec(text)) {
    const ip = m[0].split(/\D+/).map(Number).join(".")
    if (isListed(ip)) {
      out += text.slice(done, m.index) + reference(m[0], v4Mask(ip))
      done = m.index + m[0].length
    } else {
      // The address can start at a later number: "1.2.100.64.0.1".
      V4.lastIndex = m.index + /^\d+/.exec(m[0])![0].length
    }
  }
  return done ? out + text.slice(done) : text
}

/** An address in a run of hex digits and colons, which can have a word before it or a port after it. */
function maskV6(text: string, { isListed }: Compiled): string {
  return text.replace(V6, (run) => {
    const end = run.length - /[:.]*$/.exec(run)![0].length
    const ends = [run.length, end, run.slice(0, end).lastIndexOf(":")]
    for (let from = 0, tries = 0; from >= 0 && from < run.length && tries < 3; from = run.indexOf(":", from) + 1 || -1, tries++) {
      for (const to of ends) {
        const ip = run.slice(from, to)
        if (net.isIPv6(ip) && isListed(ip)) return run.slice(0, from) + reference(ip, v6Mask(ip)) + run.slice(to)
      }
    }
    return run
  })
}

function maskWords(text: string, { words }: Compiled): string {
  if (!words.length) return text
  const lower = text.toLowerCase()
  let out = text
  for (const { needle, source, mask } of words) {
    if (!lower.includes(needle)) continue
    out = aroundRefs(out, (part) => part.replace(new RegExp(source, "giu"), (match) => reference(match, mask(match))))
  }
  return out
}

const TIME = /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/
const HASH = /^[0-9a-f]{32,128}$/i

/** `words`: also the names, not only the addresses. */
function maskText(text: string, list: Compiled, words = true): string {
  if (text.length < 2 || TIME.test(text) || HASH.test(text)) return text
  let out = aroundRefs(text, (part) => maskV6(part, list))
  out = aroundRefs(out, (part) => maskV4(part, list))
  return words ? maskWords(out, list) : out
}

/**
 * Fields whose values are the dashboard's own words, such as {"source": "demo"}. A username
 * can be the same word, and must not change what the page is told. Only a single word is
 * one of those: gideon has fields by these names too, such as the URL in Artifact.Source.
 */
const OWN_WORDS = new Set("source kind type state status severity op view stage protocol code level field groupby window confidence canarytype canaryaction driver reasons".split(" "))
const isOwnWord = (field: string, v: string) => (OWN_WORDS.has(field.toLowerCase()) && /^[\w-]+$/.test(v)) || (field === "id" && isDriverId(v))
const FIELD_NAME = /^[\w$]+$/

/** A JSON value with everything on the list masked, in keys as well. */
export function maskOut<T>(value: T): T {
  const list = sources().compiled
  const walk = (v: unknown, field: string): unknown => {
    if (typeof v === "string") return maskText(v, list, !isOwnWord(field, v))
    if (Array.isArray(v)) return v.map((x) => walk(x, field))
    if (!v || typeof v !== "object") return v
    if ("toJSON" in v && typeof v.toJSON === "function") return walk(v.toJSON(), field)
    // A key that could be the name of a field is one: no record here is keyed by username.
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [maskText(k, list, !FIELD_NAME.test(k)), walk(x, k)]))
  }
  return walk(value, "") as T
}

/** The text with the real values in place of the masks that came from here. */
export const resolveText = (text: string): string => replaceRefs(text, valueOf)
/** The same for every string of a JSON value. */
export const resolveTree = <T>(value: T): T => mapStrings(value, resolveText)

/** The query of a request, with the real values. */
export function queryOf(req: Pick<Request, "url">): URLSearchParams {
  return new URLSearchParams([...new URL(req.url).searchParams].map(([k, v]) => [k, resolveText(v)]))
}

/**
 * The query of a page with references instead of the values on the list, or null when it has
 * none of those. What the page itself offers to choose from stays as it is.
 */
export function safeQuery(sp: URLSearchParams): URLSearchParams | null {
  const before = [...sp]
  const after = before.map(([k, v]) => [k, isPageChoice(k, v) ? v : linkForm(maskOut(v))])
  return after.some(([, v], i) => v !== before[i][1]) ? new URLSearchParams(after) : null
}

// ---- Editing the list ----

export interface ListView {
  lists: MaskLists
  /** Values from elsewhere: the environment variable and the purge file. */
  others: { env: number; purge: number }
  /** Whether shared address space is included. */
  defaults: boolean
  problem: unknown
}

export function readLists(): ListView {
  const s = sources()
  return {
    lists: s.file,
    others: { env: LISTS.reduce((n, k) => n + s.env[k].length, 0), purge: s.purge },
    defaults: process.env.DASHBOARD_OWNER_DEFAULTS !== "false",
    problem: s.problems.file ?? s.problems.purge ?? null,
  }
}

/** Checks the lists and replaces the file: temp file (0600), fsync, rename. Nothing is written when an entry is bad. */
export function saveLists(input: unknown): ListView {
  const text = JSON.stringify({ version: 1, ...checkLists(input) }, null, 2)
  if (Buffer.byteLength(text) > MAX_LIST_BYTES) throw new PurgeFileError("too_large")
  fs.mkdirSync(/*turbopackIgnore: true*/ dataDir(), { recursive: true })
  const file = inDataDir(LIST_FILE)
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`
  try {
    const fd = fs.openSync(tmp, "wx", 0o600)
    try {
      fs.writeFileSync(fd, text)
      fs.fchmodSync(fd, 0o600) // regardless of umask
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
  current = null
  return readLists()
}
