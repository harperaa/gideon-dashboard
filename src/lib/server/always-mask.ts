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
import { hasRef, linkForm, mapStrings, refParts, valueParts, withRef } from "@/lib/mask-ref"
import { isPageChoice } from "@/lib/page-choices"
import { findAsciiForMasking, findForMasking, formsForMasking, hasForms, lettersOf, type Edge } from "@/lib/purge/hidden-chars"
import {
  checkLists, dataDir, DEFAULT_IPS, HOSTNAME, isIp, isIpOrRange, LIST_FILE, LISTS, noIdentifiers, noLists, parseIdentifiers, parseListVar, PurgeFileError,
  type AddressSpan, type Identifiers, type MaskLists,
} from "@/lib/purge/core"
import { isDriverId } from "@/lib/threads/automation-report"
import { addressList, arpaEnd, findMaskedV4, findMaskedV6, findV6Alone, mayHaveV6, type AddressList } from "./mask-addresses"
import { canaryIdFinder } from "./mask-canary-ids"
import { wordEnd } from "./mask-cut"
import { beside, codedFinder, findBase64, hasCode, IN_VALUE, isLineGap, newReserve, UNKNOWN_MASK, wordsAround, type Finder, type Listed, type Locate, type Reserve } from "./mask-encoded"
import { nameFinder, textFinder, userFinder } from "./mask-names"
import { gideonEnv } from "./paths"
import { writePrivate } from "./private-file"

const KEY_FILE = "mask.key"
const MAX_LIST_BYTES = 256 * 1024

const inDataDir = (name: string) => path.join(/*turbopackIgnore: true*/ dataDir(), name)

// ---- The list ----

interface Word {
  /** Lowercase: a text without it is not searched with `find`. */
  needle: string
  /** The same for a text that has more than one form (lettersOf). */
  letters: string
  find: Finder
  mask: (match: string) => string
}
interface Compiled {
  addresses: AddressList
  /** In the IDs of canaries, where a value has dashes only and can be cut. `ip` is the mask. */
  canaryIds: Finder
  /** Names with a listed address in them, such as a provider's reverse name. They go before the addresses, or the rest of the name would stay. */
  first: Word[]
  words: Word[]
  /** For a text, and whether it has more than one form: whether a word can be in it. */
  wordsIn: (text: string, hidden: boolean) => (word: Word) => boolean
  /** All of these, for a text without references. */
  all: Finder[]
  /** The same, for the search in encoded text. */
  listed: Listed[]
  /** Whether a name or text on the list has a blank in it. */
  hasBlank: boolean
  /** Those of them that are looked for later than IPv6 and IPv4 addresses (withNext). */
  next: { v6: Finder[]; v4: Finder[] }
  /** Whether a name or text on the list has fewer than three characters, or some that are not in ASCII. */
  hasOdd: boolean
  /** Names of fields that have nothing of the list in them: every record has the same ones. */
  clean: Set<string>
  /** The same for names that a client chose, such as those of headers, which can be a listed name too. */
  cleanNames: Set<string>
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

function compile(lists: MaskLists, texts: string[]): Compiled {
  // An address among the host names is matched as an address. It is on that list so that no
  // purge selects it (see loadPurgeList), which is what `maskOnlyIps` is for as well.
  const ips = [...lists.ips, ...lists.maskOnlyIps, ...lists.hostnames.filter(isIp)]
  const addresses = addressList(ips)
  const canaryIds = canaryIdFinder(ips, lists.hostnames.filter((h) => !isIp(h)))
  const words: (Omit<Word, "letters"> & { text: string; host?: boolean })[] = []
  // Accents in one way, as the forms of a text have them that are searched (lib/purge/hidden-chars).
  const each = (list: string[]) => new Set(list.map((s) => s.normalize("NFC")))
  // With the names below it: they lead to the same owner.
  for (const h of each(lists.hostnames.filter((h) => !isIp(h)))) {
    const labels = h.toLowerCase().split(".")
    const last = labels[labels.length - 1]
    // Of a name with one label, the last one is all of it: www.node7 is no "****.node7". One or two letters say little.
    const showsLast = labels.length > 1 || [...h].length < 3
    words.push({
      text: h,
      host: true,
      needle: labels.reduce((a, b) => (b.length > a.length ? b : a)),
      find: nameFinder(h),
      mask: (match) => (showsLast && match.length > last.length ? `****.${match.slice(-last.length)}` : "****"),
    })
  }
  // One or two letters are in too many words, so those only count as a whole value.
  for (const u of each(lists.usernames)) {
    words.push({ text: u, needle: u.toLowerCase(), find: [...u].length < 3 ? textFinder(u, true) : userFinder(u), mask: tail })
  }
  for (const s of each(texts)) words.push({ text: s, needle: s.toLowerCase(), find: textFinder(s), mask: tail })
  // Host names before the others, for a username can be a part of one. Then the longest first, as it can hold a shorter one.
  const accents = words.some((w) => /[^\x00-\x7f]/.test(w.needle))
  const sorted = words.sort((a, b) => Number(b.host ?? false) - Number(a.host ?? false) || b.text.length - a.text.length).map((w) => ({ ...w, letters: lettersOf(w.needle, accents) }))
  const hasAddress = (w: { text: string }) => findMaskedV6(w.text, addresses).length > 0 || findMaskedV4(w.text, addresses).length > 0
  const first = sorted.filter(hasAddress)
  const others = sorted.filter((w) => !hasAddress(w))
  const masked = (find: Finder, mask: (value: string) => string): Finder => (text, edge) => find(text, edge).map((s) => ({ ...s, ip: mask(s.ip) }))
  // Each text is given to all of them.
  const hasBlank = words.some((w) => /\s/.test(w.needle))
  const wordsIn: Compiled["wordsIn"] = (text, hidden) => {
    const lower = text.toLowerCase()
    const letters = hidden ? lettersOf(text, accents, !hasBlank) : ""
    return (word) => lower.includes(word.needle) || (hidden && letters.includes(word.letters))
  }
  let last: { text: string; has: (word: Word) => boolean } = { text: "", has: () => false }
  const inWords = (list: Word[]) => list.map((word): Listed => ({
    find: masked(word.find, word.mask),
    inForms: findForMasking,
    hasMore: /[^\p{L}\p{M}\p{N}.:_-]/u.test(word.needle),
    mayBeIn: (text) => {
      if (last.text !== text) last = { text, has: wordsIn(text, hasForms(text)) }
      return last.has(word)
    },
  }))
  const inAddresses: Listed[] = [
    { find: masked((text, edge) => findMaskedV6(text, addresses, edge), v6Mask), inForms: findAsciiForMasking, isWork: mayHaveV6 },
    { find: masked((text, edge) => findMaskedV4(text, addresses, edge), v4Mask), inForms: findAsciiForMasking, isWork: () => true },
  ]
  const inTexts = (list: Listed[]) => list.map(({ find, inForms, mayBeIn }): Finder => (text, edge) => (mayBeIn && !mayBeIn(text) ? [] : inForms(text, find, edge)))
  const [last4] = inTexts(inAddresses.slice(1))
  const inOthers = inTexts(inWords(others))
  const listed = [...inWords(first), ...inAddresses, ...inWords(others)]
  return { addresses, canaryIds, first, words: others, wordsIn, all: inTexts(listed), listed, hasBlank, next: { v6: [last4, ...inOthers], v4: inOthers }, hasOdd: words.some((w) => !/^[ -~]{3,}$/.test(w.text)), clean: new Set(), cleanNames: new Set() }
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
const g = globalThis as unknown as { __maskKeys?: Map<string, Buffer>; __masksMade?: Map<string, string> }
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
/**
 * Masks with their references that were made here, each with its value. Only these are left
 * alone when a text is masked again: a text from outside can have the characters of a
 * reference in it, or a real one with other text in place of its mask.
 */
const made = (g.__masksMade ??= new Map())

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
    if (known.size >= MAX_KNOWN) for (const cache of [known, made]) cache.clear()
    known.set(name, out)
    made.set(out, value)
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

/** A part of a text: a mask that was made here, with its value, or what is still to be looked at. */
interface Part {
  text: string
  value?: string
}

/** The text in parts. What only looks like a mask is text like any other. */
function partsOf(text: string): Part[] {
  if (!hasRef(text)) return [{ text }]
  const out: Part[] = []
  let open = ""
  for (const { text: part, id } of refParts(text)) {
    const value = id && made.get(part)
    if (value === undefined) open += part
    else {
      out.push({ text: open }, { text: part, value })
      open = ""
    }
  }
  return [...out, { text: open }]
}

/** The parts with a mask in place of each value that `find` finds. */
function maskParts(parts: Part[], find: Finder, mask: (ip: string) => string): Part[] {
  // Nearly always nothing is found, and then nothing is made.
  let out: Part[] | null = null
  for (const [i, part] of parts.entries()) {
    const spans = part.value === undefined ? find(part.text) : []
    if (!spans.length) {
      out?.push(part)
      continue
    }
    out ??= parts.slice(0, i)
    let done = 0
    for (const { from, to: end, ip } of spans) {
      // A reference has no NUL at its end (see `reference`), and no value does.
      let to = end
      while (to > from + 1 && part.text[to - 1] === "\0") to--
      const value = part.text.slice(from, to)
      out.push({ text: part.text.slice(done, from) }, { text: reference(value, mask(ip)), value })
      done = to
    }
    out.push({ text: part.text.slice(done) })
  }
  return out ?? parts
}

const GLUED = /^[0-9a-z]*$/i
const GOES_ON = /^\.?[0-9a-z]/i
/**
 * The spans, each together with what `next` finds that starts or ends in it. Without a character
 * that shows as nothing, the end of an address and the start of what is behind it can look like
 * one address. Then both have one mask: of the other value the rest would stay, or be what the
 * mask shows. The zone of an IPv6 address can take the start of what follows too: %0host. And with
 * a character that shows as nothing in front of it, its first digit can be the last one of another.
 */
function withNext(text: string, spans: AddressSpan[], next: Finder[]): AddressSpan[] {
  const goesBefore = (from: number) => from > 0 && (GLUED.test(text[from - 1]) || hasForms(text.slice(Math.max(0, from - 2), from)))
  const mayCut = ({ from, to }: AddressSpan) => goesBefore(from) || GOES_ON.test(text.slice(to, to + 2)) || text.slice(from, to).includes("%") || hasForms(text.slice(from, to))
  if (!spans.some(mayCut)) return spans
  const others = next.flatMap((find) => find(text))
  if (!others.length) return spans
  const out: AddressSpan[] = []
  let isOwn = false
  const isFound = new Set(spans)
  for (const s of [...spans, ...others].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1)
    if (last && s.from < last.to) {
      // The mask shows the end of the last one.
      out[out.length - 1] = { from: last.from, to: Math.max(last.to, s.to), ip: s.to >= last.to ? s.ip : last.ip }
      isOwn ||= isFound.has(s)
      continue
    }
    // What has nothing to do with these is found when it is its turn. But what only letters or digits keep apart from one has to be found now: once that is a mask, they would make another value of it.
    const isGlued = last !== undefined && GLUED.test(text.slice(last.to, s.from))
    if (last && !isOwn && !isGlued) out.pop()
    out.push(s)
    isOwn = isFound.has(s) || (isOwn && isGlued)
  }
  if (!isOwn) out.pop()
  return out
}

const anywhere: Edge = () => true
/** Letters and digits, also encoded ones, and what doesn't show: none of this surely ends a value. */
const NO_END = /^[^\s!"$'()*+,./:<>?@\]^_`{|}~-]*$/
const standsAlone = (text: string, { from, to }: AddressSpan) => !/\S/.test((text[from - 1] ?? "") + (text[to] ?? ""))
/**
 * The base64 in `spans`, with every one of `values` that is in one chain with it: that overlaps it or the
 * next one of the chain, or the in-addr.arpa behind it does, or has nothing but NO_END between them. Of a value directly
 * beside base64, some characters were taken for base64, and of the one beside that, some for the
 * first value, and so on. Where each starts and ends can't be told, and the rest would stay.
 */
function withChain(text: string, spans: AddressSpan[], values: AddressSpan[]): AddressSpan[] {
  const isBase64 = new Set(spans)
  const out: AddressSpan[] = []
  let first = 0
  let isOwn = false
  for (const s of [...spans, ...values].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1)
    if (last && s.from < last.to) {
      // The mask shows the end of the last one.
      if (s.to > last.to) out[out.length - 1] = { from: last.from, to: s.to, ip: s.ip }
    } else {
      if (last && !NO_END.test(text.slice(last.to, s.from)) && arpaEnd(text, last.to) <= s.from) {
        // What has nothing to do with base64 is found when it is its turn.
        if (!isOwn) out.length = first
        first = out.length
        isOwn = false
      }
      out.push(s)
    }
    isOwn ||= isBase64.has(s)
  }
  if (!isOwn) out.length = first
  return out
}

/** Longer than any address, also with most of its separators encoded. */
const SEAM = 80
/**
 * The spans, each together with every value that is partly in it: one reading of a text with codes
 * can take the start of the next value for the end of the one before it. What is left of that is no
 * value by itself, and would stay. So where a span has a letter, digit or separator beside it, all
 * that can start before that place and end behind it is looked for, whatever is around it. Each
 * part of the text is searched once more at most.
 */
function withSeams(text: string, spans: AddressSpan[], finders: Finder[]): AddressSpan[] {
  const seams: number[] = []
  for (const [i, { from, to }] of spans.entries()) {
    // Not between two that touch: nothing of either is shown.
    if (spans[i - 1]?.to !== from && IN_VALUE.test(text[from - 1] ?? "")) seams.push(from)
    if (spans[i + 1]?.from !== to && IN_VALUE.test(text[to] ?? "")) seams.push(to)
  }
  if (!seams.length) return spans
  const more = finders.map((): AddressSpan[] => [])
  for (let first = 0, last = 0; first < seams.length; first = ++last) {
    while (last + 1 < seams.length && seams[last + 1] - seams[last] <= 2 * SEAM) last++
    const start = Math.max(0, seams[first] - SEAM)
    const part = text.slice(start, seams[last] + SEAM)
    for (const [i, find] of finders.entries()) {
      let k = first
      for (const s of find(part, anywhere)) {
        const [from, to] = [start + s.from, start + s.to]
        while (k <= last && seams[k] <= from) k++
        if (k <= last && seams[k] < to) more[i].push({ from, to, ip: s.ip })
      }
    }
  }
  return more.reduce((all, found) => beside(all, found), spans)
}

/** A time as every record has one. Nothing listed fits in it. */
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/
const HASH = /^[0-9a-f]{32,128}$/i

const BAIT = /bait-/i
/** Of base64 nothing is shown: its last characters are a part of the value. */
const BASE64_MASK = "***"
const itself = (mask: string) => mask
/** Every address has these, and every name and text but for `hasOdd`. */
const THREE = /[ -~]{3}/
/** `words`: also the names, not only the addresses. `reserve`: of the record that the text is in, or else it has one to itself. */
function maskedParts(text: string, list: Compiled, words = true, reserve?: Reserve): Part[] {
  let out = partsOf(text)
  if (text.length < 2 || TIME.test(text)) return out
  // Nothing listed is written so, but for an IPv6 address without its colons.
  if (HASH.test(text)) return text.length === 32 ? maskParts(out, (part) => findV6Alone(part, list.addresses), v6Mask) : out
  // In the text as it is, and in its other forms. Nearly every text has none of those, which is settled once.
  const hidden = hasForms(text)
  const mask = (find: Finder, by: (ip: string) => string, inForms = findAsciiForMasking<AddressSpan>) => {
    out = maskParts(out, hidden ? (part) => inForms(part, find) : find, by)
  }
  let has: ((word: Word) => boolean) | undefined
  const maskWords = (words: Word[]) => {
    if (!words.length) return
    has ??= list.wordsIn(text, hidden)
    for (const word of words) if (has(word)) mask(word.find, word.mask, findForMasking)
  }
  // Few texts have an ID of a canary in them, and every string of an answer comes through here.
  if (hidden || BAIT.test(text)) mask(list.canaryIds, itself)
  const inCodes = codedFinder(list.listed, text.length, list.hasBlank, reserve)
  // With the names in any case: what is encoded is no word of the dashboard.
  const locate: Locate = (decoded, edge) => {
    const found: AddressSpan[] = []
    // As base64, most words say a few characters of any script, and this says sooner that they are nothing listed.
    if (!list.hasOdd &&!THREE.test(decoded) && !hasForms(decoded)) return found
    const coded = inCodes(decoded, edge) ?? []
    // Nothing of this base64 is shown then, so the rest needs no search.
    if (coded[0]?.ip === UNKNOWN_MASK) return [{ from: 0, to: decoded.length }]
    for (const find of list.all) for (const span of find(decoded, edge)) found.push(span)
    for (const span of coded) found.push(span)
    return found
  }
  // With all that isn't encoded: \0203 can be \020 and 3, or \0 and 203, and a value that only letters or digits keep apart from a mask would be another one behind it.
  const withOthers = (part: string, spans: AddressSpan[]) => {
    const found = list.all.reduce((all, find) => beside(all, find(part)), spans)
    if (!found.length) return found
    // A name can end where one of these starts, and have its first letter in the one before it: 2001:db8::1\2bob192.0.2.1.
    const [starts, ends] = [new Set(found.map((s) => s.from)), new Set(found.map((s) => s.to))]
    return withSeams(part, list.next.v4.reduce((all, find) => beside(all, find(part, (at, side) => (side === "end" ? starts : ends).has(at))), found), list.all)
  }
  out = maskParts(out, (part) => {
    const spans = findAsciiForMasking(part, (form, edge) => findBase64(form, locate, BASE64_MASK, edge))
    // Nearly always. The rest takes about as long as all other searches together.
    if (!spans.length) return spans
    // Each finder looks through all forms by itself, so this is done once, with the base64 of all of them.
    if (!hidden && !list.hasBlank && spans.every((s) => standsAlone(part, s))) return spans
    const finders: Finder[] = [...list.all, (text, edge) => inCodes(text, edge) ?? []]
    // No chain goes on in another word.
    const words: [number, number][] = list.hasBlank ? [[0, part.length]] : wordsAround(part, spans)
    const chain = withChain(part, spans, words.flatMap(([from, to]) => {
      const word = part.slice(from, to)
      return finders.flatMap((find) => find(word, anywhere).map((s) => ({ ...s, from: from + s.from, to: from + s.to })))
    }))
    // The rest of a word whose codes are all in the chain is still searched like one with a code (withOthers).
    const rest: AddressSpan[] = []
    let next = 0
    for (const [from, to] of words) {
      const isWithCode = hasCode(part.slice(from, to))
      for (let done = from; done < to; next++) {
        // Each is in one word.
        const span = next < chain.length && chain[next].from < to ? chain[next] : null
        const gap = isWithCode ? part.slice(done, span?.from ?? to) : ""
        if (gap && !hasCode(gap)) for (const s of withOthers(gap, [])) rest.push({ ...s, from: done + s.from, to: done + s.to })
        if (!span) break
        done = span.to
      }
    }
    return withSeams(part, beside(chain, rest), list.all)
  }, itself)
  out = maskParts(out, (part) => inCodes(part, undefined, withOthers) ?? [], itself)
  if (words) maskWords(list.first)
  const maskAddresses = (find: Finder, by: (ip: string) => string, next: Finder[]) => {
    out = maskParts(out, (part) => withNext(part, findAsciiForMasking(part, find).map((s) => ({ ...s, ip: by(s.ip) })), next), itself)
  }
  maskAddresses((part, edge) => findMaskedV6(part, list.addresses, edge), v6Mask, words ? list.next.v6 : list.next.v6.slice(0, 1))
  maskAddresses((part, edge) => findMaskedV4(part, list.addresses, edge), v4Mask, words ? list.next.v4 : [])
  if (words) maskWords(list.words)
  return out
}
function maskText(text: string, list: Compiled, words: boolean, reserve: Reserve): string {
  const parts = maskedParts(text, list, words, reserve)
  return parts.length > 1 ? parts.map((p) => p.text).join("") : text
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
  const parts = maskedParts(text, list).filter((p) => p.text)
  const isMask = (part: Part | undefined) => part?.value !== undefined
  for (const [i, part] of parts.entries()) {
    if (isMask(part)) {
      if (last < 0 || !isLineGap(parts.slice(last + 1, i).map((p) => p.text).join(""))) first = out.length
      last = i
    }
    const real = [...(part.value ?? part.text)]
    if (real.length > room) {
      if (isMask(part)) return out.slice(0, first)
      return isMask(parts[i + 1]) && last === i - 1 && last >= 0 && isLineGap(part.text) ? out.slice(0, first) : out + real.slice(0, room).join("")
    }
    out += real.join("")
    room -= real.length
  }
  return out
}

/**
 * The part of a text from `from` to `to`, masked. Of a listed value that is only partly in it,
 * at its start or its end, the whole mask is there. To be shortened with clipText. `reserve`: the
 * one for all texts of the same record (newReserve).
 */
export function maskedPart(text: string, reserve: Reserve, from = 0, to = text.length): string {
  let out = ""
  let at = 0
  for (const part of maskedParts(text, sources().compiled, true, reserve)) {
    if (at >= to) break
    const end = at + (part.value ?? part.text).length
    if (end > from) out += part.value === undefined ? part.text.slice(Math.max(0, from - at), to - at) : part.text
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
  const { first, words } = sources().compiled
  /** Without the start of a listed text at its end, which can have spaces and other characters that end a word. */
  const withoutStart = (text: string) => {
    const lower = text.toLowerCase()
    let end = text.length
    for (const { needle } of [...first, ...words]) {
      for (let n = Math.min(needle.length, lower.length); n > 0; n--) {
        if (!lower.endsWith(needle.slice(0, n))) continue
        end = Math.min(end, text.length - n)
        break
      }
    }
    return end
  }
  const endOf = (text: string) => {
    let end = wordEnd(text.slice(0, withoutStart(text)))
    // What was taken for base64 is cut anywhere in it, and can have been a listed name.
    for (;;) {
      const next = withoutStart(text.slice(0, end))
      if (next === end) return end
      end = wordEnd(text.slice(0, next))
    }
  }
  // The word can have characters in it that show as nothing. What is in front of it stays.
  return text.slice(0, Math.min(endOf(text), ...formsForMasking(text).map((f) => {
    const end = endOf(f.text)
    return end < f.text.length ? f.start(end) : text.length
  })))
}

/**
 * Fields whose values are the dashboard's own words, such as {"source": "demo"}. A username
 * can be the same word, and must not change what the page is told. Only a single word is
 * one of those: gideon has fields by these names too, such as Protocol. What a client chose
 * is never one: see `isForeign`.
 */
const OWN_WORDS = new Set("source kind type state status severity op view stage protocol code level field groupby window confidence canarytype canaryaction driver reasons".split(" "))
const isOwnWord = (field: string, v: string) => (OWN_WORDS.has(field.toLowerCase()) && /^[\w-]+$/.test(v)) || (field === "id" && isDriverId(v))
/**
 * Whether all in `field` of a record comes from outside, names and values alike: the headers of a
 * request, by name, and where a file came from. gideon chooses the names in Metadata itself.
 */
const isForeign = (parent: string, field: string) => field === "HeadersMap" || (parent === "Artifact" && field === "Source")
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

/**
 * A JSON value with everything on the list masked, in keys as well. Each object in an outermost list
 * is a record, such as an event, with a reserve of its own for the search in encoded texts, for it
 * and all that is in it. So one that somebody made to take long can't use up what the others have.
 * What all records take together has a limit too. After many such records, or in another answer, the
 * same text can therefore have more of it masked, but never less of what is on the list.
 */
export const maskOut = <T>(value: T): T => maskWith(value, newReserve())
/**
 * The same for a part of a larger answer, or null when what is masked in it can depend on what
 * else is in that answer: then something in it takes all of its own share of the search, or more.
 */
export function maskAlone<T>(value: T): T | null {
  const reserve = newReserve()
  const out = maskWith(value, reserve)
  return reserve.all.isAsked ? null : out
}
/** `outside`: for what is in no record. */
function maskWith<T>(value: T, outside: Reserve): T {
  const list = sources().compiled
  const maskValue = (text: string, words: boolean, reserve: Reserve) => maskText(inPair(text, (part) => maskText(part, list, true, reserve)) ?? text, list, words, reserve)
  // A key that could be the name of a field is one, unless a client chose it: no other record here is keyed by username.
  const maskField = (k: string, foreign: boolean, reserve: Reserve) => {
    const clean = foreign ? list.cleanNames : list.clean
    if (clean.has(k)) return k
    const out = maskValue(k, foreign || !FIELD_NAME.test(k), reserve)
    if (out === k && k.length <= MAX_CLEAN_LENGTH && clean.size < MAX_CLEAN) clean.add(k)
    return out
  }
  const walk = (v: unknown, field: string, foreign: boolean, reserve: Reserve): unknown => {
    if (typeof v === "string") return maskValue(v, foreign || !isOwnWord(field, v), reserve)
    if (Array.isArray(v)) return v.map((x) => walk(x, field, foreign, reserve === outside && x && typeof x === "object" ? newReserve(outside.all) : reserve))
    if (!v || typeof v !== "object") return v
    if ("toJSON" in v && typeof v.toJSON === "function") return walk(v.toJSON(), field, foreign, reserve)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [maskField(k, foreign, reserve), walk(x, k, foreign || isForeign(field, k), reserve)]))
  }
  return walk(value, "", false, outside) as T
}

/** Where a text can still be read when it is shown, in order. */
function readableIn(text: string, list: Compiled): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  let at = 0
  for (const part of maskedParts(text, list)) {
    const from = at
    at += (part.value ?? part.text).length
    if (part.value === undefined && at > from) out.push({ from, to: at })
  }
  return out
}

/** What can be a line of base64, of which a value may be readable only together with the other lines. A word in lower case is none. */
const isBase64Line = (value: string) => /^(?:[\w+/-]|%(?:25){0,3}2[bf])+(?:=|%(?:25){0,3}3d){0,2}$/i.test(value) && /[A-Z=]/.test(value)

/**
 * Whether anything on the list can be the reason for the mask of `value`: in any text, or only
 * where it was. A username of two letters is masked by itself only, a reversed address of a range
 * only as a reverse DNS name, and a part of a name only in the ID of a canary.
 */
function isListed(value: string, list: Compiled): boolean {
  const isMaskedIn = (before: string, after: string) => readableIn(before + value + after, list).every((r) => r.to <= before.length || r.from >= before.length + value.length)
  return (
    isMaskedIn(" ", " ") || isMaskedIn("", "") || isMaskedIn(" ", ".in-addr.arpa") || isBase64Line(value) ||
    ["", "-0123456789"].some((hash) => list.canaryIds(`prompt-bait-x-${value}${hash}`).length > 0)
  )
}

/**
 * The text with the values that the masks stand for. A mask with something beside it that would
 * leave its value readable stays as it is: 192.0.2.10 is listed, and with a 0 after it, it is
 * another address, which nothing masks. A value that is no longer on the list doesn't.
 */
function resolve(text: string): string {
  const parts: (Part & { stays?: boolean })[] = valueParts(text, valueOf)
  if (parts.length === 1) return parts[0].value ?? text
  if (!parts.some((p) => p.value !== undefined)) return text
  const list = sources().compiled
  // More than once, for without the ones that stay, others can have something else beside them.
  for (let round = 0; round < 4; round++) {
    const real = (p: (typeof parts)[number]) => (p.stays ? p.text : (p.value ?? p.text))
    const out = parts.map(real).join("")
    const open = readableIn(out, list)
    let good = true
    let next = 0
    let at = 0
    for (const part of parts) {
      const end = at + real(part).length
      if (part.value !== undefined && !part.stays) {
        while (next < open.length && open[next].to <= at) next++
        if (open[next]?.from < end && isListed(part.value, list)) {
          part.stays = true
          good = false
        }
      }
      at = end
    }
    if (good) return out
  }
  return text
}

/** The text with the real values in place of the masks that came from here. */
export const resolveText = (text: string): string => inPair(text, resolve) ?? resolve(text)
/** With all of them, readable or not. For the purge, which looks for values and shows none. */
export const resolveAll = (text: string): string => valueParts(text, valueOf).map((p) => p.value ?? p.text).join("")
/** Whether each mask in the text came from here, so that one which stayed can still be told. */
export const areOwnMasks = (text: string): boolean => refParts(text).every((p) => !p.id || valueOf(p.id) !== null)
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
