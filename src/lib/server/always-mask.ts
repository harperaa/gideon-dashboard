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
import path from "node:path"
import { tail, v4Mask, v6Mask } from "@/lib/mask"
import { aroundRefs, linkForm, mapStrings, refParts, replaceRefs, withRef } from "@/lib/mask-ref"
import { isPageChoice } from "@/lib/page-choices"
import {
  checkLists, dataDir, DEFAULT_IPS, HOSTNAME, isIp, isIpOrRange, LIST_FILE, LISTS, noIdentifiers, noLists, parseIdentifiers, parseListVar, PurgeFileError,
  type AddressSpan, type Identifiers, type MaskLists,
} from "@/lib/purge/core"
import { isDriverId } from "@/lib/threads/automation-report"
import { addressList, findMaskedV4, findMaskedV6, type AddressList } from "./mask-addresses"
import { canaryIdFinder } from "./mask-canary-ids"
import { wordEnd } from "./mask-cut"
import { findBase64, findCoded, isLineGap, type Finder } from "./mask-encoded"
import { isGlued, nameFinder } from "./mask-names"
import { gideonEnv } from "./paths"
import { writePrivate } from "./private-file"

const KEY_FILE = "mask.key"
const MAX_LIST_BYTES = 256 * 1024

const inDataDir = (name: string) => path.join(/*turbopackIgnore: true*/ dataDir(), name)

// ---- The list ----

interface Word {
  /** Lowercase: a text without it is not searched with `find`. */
  needle: string
  find: (text: string) => AddressSpan[]
  mask: (match: string) => string
}
interface Compiled {
  addresses: AddressList
  /** In the IDs of canaries, where a value has dashes only and can be cut. `ip` is the mask. */
  canaryIds: (text: string) => AddressSpan[]
  /** Names with a listed address in them, such as a provider's reverse name. They go before the addresses, or the rest of the name would stay. */
  first: Word[]
  words: Word[]
  /** All of these, for a text without references. */
  all: Finder[]
  /** Names of fields that have nothing of the list in them: every record has the same ones. */
  clean: Set<string>
}

interface Sources {
  compiled: Compiled
  env: MaskLists & { bad: number }
  file: MaskLists
  /** What the purge file adds. */
  purge: Identifiers
  /** Which sources there are. A file that can't be used is there. */
  there: Record<"env" | "file" | "purge", boolean>
  /** Why the list file or the purge file could not be used. */
  problems: { file?: unknown; purge?: unknown }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
/** Finds what a regular expression matches. */
const finder = (source: string) => (text: string): AddressSpan[] =>
  [...text.matchAll(new RegExp(source, "giu"))].map((m) => ({ from: m.index, to: m.index + m[0].length, ip: m[0] }))

function compile(lists: MaskLists, texts: string[]): Compiled {
  // An address among the host names is matched as an address. It is on that list so that no
  // purge selects it (see loadPurgeList), which is what `maskOnlyIps` is for as well.
  const ips = [...lists.ips, ...lists.maskOnlyIps, ...lists.hostnames.filter(isIp)]
  const addresses = addressList(ips)
  const canaryIds = canaryIdFinder(ips, lists.hostnames.filter((h) => !isIp(h)))
  const words: (Word & { text: string; host?: boolean })[] = []
  // With the names below it: they lead to the same owner.
  for (const h of new Set(lists.hostnames.filter((h) => !isIp(h)))) {
    const labels = h.toLowerCase().split(".")
    const last = labels[labels.length - 1]
    words.push({
      text: h,
      host: true,
      needle: labels.reduce((a, b) => (b.length > a.length ? b : a)),
      find: nameFinder(h),
      mask: (match) => (match.length > last.length ? `****.${match.slice(-last.length)}` : "****"),
    })
  }
  // One or two letters are in too many words, so those only count as a whole value.
  for (const u of new Set(lists.usernames)) {
    const find = finder([...u].length < 3 ? `^${escape(u)}$` : `${escape(u)}(?![\\p{L}\\p{N}])`)
    words.push({ text: u, needle: u.toLowerCase(), find: (text) => find(text).filter((s) => !isGlued(text, s.from)), mask: tail })
  }
  for (const s of texts) words.push({ text: s, needle: s.toLowerCase(), find: finder(escape(s)), mask: tail })
  // Host names before the others, for a username can be a part of one. Then the longest first, as it can hold a shorter one.
  const sorted = words.sort((a, b) => Number(b.host ?? false) - Number(a.host ?? false) || b.text.length - a.text.length)
  const hasAddress = (w: { text: string }) => findMaskedV6(w.text, addresses).length > 0 || findMaskedV4(w.text, addresses).length > 0
  const first = sorted.filter(hasAddress)
  const others = sorted.filter((w) => !hasAddress(w))
  const masked = (find: Finder, mask: (value: string) => string): Finder => (text) => find(text).map((s) => ({ ...s, ip: mask(s.ip) }))
  const inWords = (list: Word[]) => list.map(({ needle, find, mask }) => {
    const all = masked(find, mask)
    return (text: string) => (text.toLowerCase().includes(needle) ? all(text) : [])
  })
  const inAddresses = [masked((text) => findMaskedV6(text, addresses), v6Mask), masked((text) => findMaskedV4(text, addresses), v4Mask)]
  return { addresses, canaryIds, first, words: others, all: [...inWords(first), ...inAddresses, ...inWords(others)], clean: new Set() }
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
  const there = { env: !!env?.trim(), file: false, purge: false }
  const read = <T>(which: "file" | "purge", file: string | undefined, parse: (text: string) => T, last: T | undefined, empty: T): T => {
    if (!file || !fs.existsSync(file)) return empty
    there[which] = true
    try {
      if (fs.statSync(file).size > MAX_LIST_BYTES) throw new PurgeFileError("too_large")
      return parse(fs.readFileSync(file, "utf8"))
    } catch (e) {
      problems[which] = e instanceof PurgeFileError ? e : new PurgeFileError(e instanceof SyntaxError ? "not_mapping" : "unreadable")
      return last ?? empty
    }
  }
  const file = read("file", listFile, (text) => checkLists(JSON.parse(text)), lastGood.file, noLists())
  const own = read("purge", purgeFile, parseIdentifiers, lastGood.purge, noIdentifiers())
  lastGood = { file, purge: own }

  const fromVar = parseListVar(env)
  if (fromVar.bad) console.warn(`DASHBOARD_OWNER_IDENTIFIERS: ${fromVar.bad} entries are not valid and are ignored`)
  // A purge string can be anything; an address or host name among them is masked as one.
  const strings = own.strings.map((s) => s.trim())
  const ips = strings.filter((s) => isIpOrRange(s) && !s.includes("/"))
  const hosts = strings.filter((s) => !ips.includes(s) && s.includes(".") && !s.startsWith(".") && HOSTNAME.test(s))
  const texts = own.strings.filter((s) => !ips.includes(s.trim()) && !hosts.includes(s.trim()))
  const compiled = compile(
    {
      ips: [...(defaults ? DEFAULT_IPS : []), ...fromVar.ips, ...file.ips, ...own.ips, ...ips],
      maskOnlyIps: [...fromVar.maskOnlyIps, ...file.maskOnlyIps],
      hostnames: [...fromVar.hostnames, ...file.hostnames, ...hosts],
      usernames: [...fromVar.usernames, ...file.usernames, ...own.usernames],
    },
    [...texts, ...own.userAgents],
  )
  const result = { compiled, env: fromVar, file, purge: own, there, problems }
  current = { key, sources: result }
  return result
}
let lastGood: { file?: MaskLists; purge?: ReturnType<typeof parseIdentifiers> } = {}

/**
 * The same sources for ./otx/client, which sends values away. Masking goes on with what it has
 * when a source is missing or broken; there, that has to stop everything.
 */
export interface ListSources extends Pick<Sources, "env" | "file" | "purge" | "there" | "problems"> {
  /** Every listed address and range, also those that are only masked and those among the host names. */
  addresses: AddressList
  /** Changes with every source. */
  stamp: string
}
export function listSources(): ListSources {
  const { compiled, ...rest } = sources()
  return { ...rest, addresses: compiled.addresses, stamp: current!.key }
}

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

/** The text with a reference in place of each address that was found. */
function maskSpans(text: string, spans: AddressSpan[], mask: (ip: string) => string): string {
  let out = ""
  let done = 0
  for (const { from, to, ip } of spans) {
    out += text.slice(done, from) + reference(text.slice(from, to), mask(ip))
    done = to
  }
  return done ? out + text.slice(done) : text
}

function maskWords(text: string, words: Word[]): string {
  if (!words.length) return text
  const lower = text.toLowerCase()
  let out = text
  for (const { needle, find, mask } of words) {
    if (lower.includes(needle)) out = aroundRefs(out, (part) => maskSpans(part, find(part), mask))
  }
  return out
}

const TIME = /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/
const HASH = /^[0-9a-f]{32,128}$/i

const BAIT = /bait-/i
/** Of base64 nothing is shown: its last characters are a part of the value. */
const BASE64_MASK = "***"
const itself = (mask: string) => mask
/** `words`: also the names, not only the addresses. */
function maskText(text: string, list: Compiled, words = true): string {
  if (text.length < 2 || TIME.test(text) || HASH.test(text)) return text
  // Few texts have an ID of a canary in them, and every string of an answer comes through here.
  let out = BAIT.test(text) ? aroundRefs(text, (part) => maskSpans(part, list.canaryIds(part), itself)) : text
  // With the names in any case: what is encoded is no word of the dashboard.
  const locate = (decoded: string) => {
    const found: AddressSpan[] = []
    for (const find of list.all) for (const span of find(decoded)) found.push(span)
    for (const span of findCoded(decoded, list.all)) found.push(span)
    return found
  }
  out = aroundRefs(out, (part) => maskSpans(part, findBase64(part, locate, BASE64_MASK), itself))
  out = aroundRefs(out, (part) => maskSpans(part, findCoded(part, list.all), itself))
  if (words) out = maskWords(out, list.first)
  out = aroundRefs(out, (part) => maskSpans(part, findMaskedV6(part, list.addresses), v6Mask))
  out = aroundRefs(out, (part) => maskSpans(part, findMaskedV4(part, list.addresses), v4Mask))
  return words ? maskWords(out, list.words) : out
}

/**
 * At most the first `max` characters of a text that is masked later. A listed value is never
 * cut in two, for what is left of it would no longer be recognised. Null when nothing is cut.
 */
export function cutText(text: string, max: number): string | null {
  if ([...text].length <= max) return null
  const list = sources().compiled
  let room = max
  let out = ""
  // A value in base64 can have several lines, each with a mask of its own. Then none of them is kept.
  let first = 0
  let last = -1
  const parts = refParts(maskText(text, list))
  for (const [i, part] of parts.entries()) {
    if (part.id) {
      if (last < 0 || !isLineGap(parts.slice(last + 1, i).map((p) => p.text).join(""))) first = out.length
      last = i
    }
    const real = [...(part.id ? (valueOf(part.id) ?? "") : part.text)]
    if (real.length > room) {
      if (part.id) return out.slice(0, first)
      return parts[i + 1]?.id && last === i - 1 && last >= 0 && isLineGap(part.text) ? out.slice(0, first) : out + real.slice(0, room).join("")
    }
    out += real.join("")
    room -= real.length
  }
  return out
}

/**
 * The part of a text from `from` to `to`, masked. Of a listed value that is only partly in it,
 * at its start or its end, the whole mask is there. To be shortened with clipText.
 */
export function maskedPart(text: string, from = 0, to = text.length): string {
  let out = ""
  let at = 0
  for (const part of refParts(maskText(text, sources().compiled))) {
    if (at >= to) break
    const end = at + (part.id ? (valueOf(part.id) ?? part.text) : part.text).length
    if (end > from) out += part.id ? part.text : part.text.slice(Math.max(0, from - at), to - at)
    at = end
  }
  return out
}

/**
 * A text that was cut after `max` characters when it was saved, without the word it ends in:
 * that can be the start of a listed value, which no longer looks like one. See ./mask-cut.
 */
export function wholeWords(text: string, max: number): string {
  if ([...text].length < max) return text
  // A listed text can have spaces and other characters that end a word.
  const lower = text.toLowerCase()
  let end = text.length
  for (const { needle } of [...sources().compiled.first, ...sources().compiled.words]) {
    for (let n = Math.min(needle.length, lower.length); n > 0; n--) {
      if (!lower.endsWith(needle.slice(0, n))) continue
      end = Math.min(end, text.length - n)
      break
    }
  }
  return text.slice(0, wordEnd(text.slice(0, end)))
}

/**
 * Fields whose values are the dashboard's own words, such as {"source": "demo"}. A username
 * can be the same word, and must not change what the page is told. Only a single word is
 * one of those: gideon has fields by these names too, such as the URL in Artifact.Source.
 */
const OWN_WORDS = new Set("source kind type state status severity op view stage protocol code level field groupby window confidence canarytype canaryaction driver reasons".split(" "))
const isOwnWord = (field: string, v: string) => (OWN_WORDS.has(field.toLowerCase()) && /^[\w-]+$/.test(v)) || (field === "id" && isDriverId(v))
const FIELD_NAME = /^[\w$]+$/
/** How many names of fields are remembered as clean, and how long they are at most: a sender can choose some. */
const MAX_CLEAN = 2000
const MAX_CLEAN_LENGTH = 64

const PAIR = /^(credential:)?(\["[^]*"\])$/
/**
 * A pair as the notebook has it, in JSON (see credentialValue), with `fn` applied to the two
 * texts in it, or null when `text` is no pair. In JSON a backslash or line break is escaped: a
 * listed value may not be recognised there, and one that has either can't take the place of a mask.
 */
function inPair(text: string, fn: (part: string) => string): string | null {
  const m = PAIR.exec(text)
  if (!m) return null
  let pair: unknown
  try {
    pair = JSON.parse(m[2])
  } catch {
    return null
  }
  if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((p) => typeof p === "string")) return null
  // Any other way to write it would be lost.
  return JSON.stringify(pair) === m[2] ? (m[1] ?? "") + JSON.stringify(pair.map(fn)) : null
}

/** A JSON value with everything on the list masked, in keys as well. */
export function maskOut<T>(value: T): T {
  const list = sources().compiled
  const maskValue = (text: string, words: boolean) => maskText(inPair(text, (part) => maskText(part, list)) ?? text, list, words)
  // A key that could be the name of a field is one: no record here is keyed by username.
  const maskField = (k: string) => {
    if (list.clean.has(k)) return k
    const out = maskValue(k, !FIELD_NAME.test(k))
    if (out === k && k.length <= MAX_CLEAN_LENGTH && list.clean.size < MAX_CLEAN) list.clean.add(k)
    return out
  }
  const walk = (v: unknown, field: string): unknown => {
    if (typeof v === "string") return maskValue(v, !isOwnWord(field, v))
    if (Array.isArray(v)) return v.map((x) => walk(x, field))
    if (!v || typeof v !== "object") return v
    if ("toJSON" in v && typeof v.toJSON === "function") return walk(v.toJSON(), field)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [maskField(k), walk(x, k)]))
  }
  return walk(value, "") as T
}

/** The text with the real values in place of the masks that came from here. */
export const resolveText = (text: string): string => {
  const resolve = (part: string) => replaceRefs(part, valueOf)
  return inPair(text, resolve) ?? resolve(text)
}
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
    others: { env: LISTS.reduce((n, k) => n + s.env[k].length, 0), purge: Object.values(s.purge).flat().length },
    defaults: process.env.DASHBOARD_OWNER_DEFAULTS !== "false",
    problem: s.problems.file ?? s.problems.purge ?? null,
  }
}

/** Checks the lists and replaces the file: temp file (0600), fsync, rename. Nothing is written when an entry is bad. */
export function saveLists(input: unknown): ListView {
  const { maskOnlyIps, ...lists } = checkLists(input)
  // Releases before this key refuse a file that has it, and then mask nothing of it. So it is
  // written only when it has entries, and without any, going back to one stays safe.
  const text = JSON.stringify({ version: 1, ...lists, ...(maskOnlyIps.length ? { maskOnlyIps } : {}) }, null, 2)
  if (Buffer.byteLength(text) > MAX_LIST_BYTES) throw new PurgeFileError("too_large")
  writePrivate(inDataDir(LIST_FILE), text)
  current = null
  return readLists()
}
