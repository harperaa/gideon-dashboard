// The only way to AlienVault OTX. Its host, the API key and the requests are in this file, and
// every value that a request carries goes through `pass` right before it is sent: a value of
// the operator, or one that might be, never gets out. tests/otx-client.test.ts checks that
// nothing else in the code names the host or reads the key.
import { createHash } from "node:crypto"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import { Readable } from "node:stream"
import type { OtxProblem, OtxStatus, OtxTest } from "@/lib/otx"
import { DEFAULT_IPS, isIp, isIpOrRange } from "@/lib/purge/core"
import { hasHidden, lettersOf } from "@/lib/purge/hidden-chars"
import { NAME_LENGTH, PUBLIC_TLPS, SHARE_TEXT, type IndicatorType, type Tlp } from "@/lib/share"
import { listSources, maskOut, resolveText, type ListSources } from "../always-mask"
import { parseObject, readBounded } from "../analyst"
import { parseRetryAfter } from "../endpoint"
import { gideonEnv } from "../paths"
import { onStop } from "../shutdown"
import { looksBroken } from "./broken-address"
import { mentionedIn, mentionsAny, readings } from "./mentions"
import { publicIp } from "./public-ip"
import { checkReadable, deleteKey, isPulseId, listFile, markOf, ownUrls, readKey, readSettings, saveKey, writeSettings, type Settings } from "./store"

const OTX = "https://otx.alienvault.com"
/** With the time for reading the answer. No page waits for it. */
const TIMEOUT_MS = 15_000
/** For a request that changes something: giving up on one leaves open whether it did. */
const CHANGE_TIMEOUT_MS = 30_000
/** An address that is in many pulses has a long answer. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024
const MAX_WAIT_MS = 24 * 60 * 60_000

/**
 * Where requests go. A production build knows one host: `next build` puts "production" in
 * place of NODE_ENV, so the rest of this function isn't even in it. Anything else, `next dev`
 * and the tests, only ever talks to a stand-in on this machine, and never to OTX.
 */
function base(): { url: string; standIn: boolean } | null {
  if (process.env.NODE_ENV === "production") return { url: OTX, standIn: false }
  const url = process.env.DASHBOARD_DEV_OTX_URL ?? ""
  return /^http:\/\/127\.0\.0\.1:\d+(?:\/[\w/-]*)?$/.test(url) ? { url, standIn: true } : null
}

// ---- What may be sent ----

export interface Gate {
  /** A key is stored. */
  set: boolean
  /** Why nothing may be sent. */
  problems: OtxProblem[]
  paused: boolean
  /** Changes with the masking list and with this machine's own addresses. */
  stamp: string
  /**
   * The value as it may be sent, or null. Only a public IP address or a SHA-256 hash that is on
   * no list and isn't this machine's gets through. Always null while there are `problems`.
   */
  pass: (value: string) => string | null
  /** Whether a pulse can have this name. The owner typed it, so anything can be in it. */
  passName: (name: string) => boolean
}

interface Mentions {
  /** Changes with the texts. */
  stamp: string
  has: (ip: string) => boolean
}
/** Reading the texts takes a moment, and they are the same most of the time. */
function remembered() {
  let last: Mentions | undefined
  return (stamp: string, texts: () => string[], min?: Parameters<typeof mentionedIn>[1]) => (last = last?.stamp === stamp ? last : { stamp, has: mentionedIn(texts(), min) })
}
const mentionedByOwn = remembered()
const mentionedByList = remembered()

/** This machine's addresses, and those in its environment and in the dashboard's own settings. */
function ownAddresses(): Mentions {
  const interfaces = Object.values(os.networkInterfaces()).flatMap((list) => list?.map((a) => a.address) ?? [])
  const texts = [...interfaces, ...Object.values(process.env).map(String), ownUrls()]
  // A setting such as 0.0.0.0/0 is no range of the owner's.
  return mentionedByOwn(createHash("sha256").update(texts.join("\n")).digest("hex"), () => texts, { ipv4: 16, ipv6: 32 })
}

/** Whether a listed value has something to do with this one. Too much is harmless here, too little isn't. */
function isListed(value: string, list: ListSources): boolean {
  if (net.isIP(value)) {
    if (list.addresses.has(value)) return true
    const entries = () => [...DEFAULT_IPS, ...[list.env, list.file, list.purge].flatMap((l) => Object.values(l).flat().map(String))]
    if (mentionedByList(list.stamp, entries).has(value)) return true
  }
  // For names and what else is listed. It leaves alone what looks like a hash, so more follows.
  if (maskOut(value) !== value) return true
  const { texts, names, whole } = textsOf(list)
  const v = value.toLowerCase()
  if (texts.some((t) => v.includes(t.trim()) || t.includes(v)) || names.some((n) => n.includes(v))) return true
  return !net.isIP(value) && whole.some((t) => t.includes(v) || (/^[0-9a-f]{8,}$/.test(t) && v.includes(t)))
}

interface Texts {
  stamp: string
  /** What is a part of a value, or has one in it, in small letters. */
  texts: string[]
  /** What can have a value in it. */
  names: string[]
  /** Both without separators, for a hash in groups, such as ab:cd:ef or 0xab, 0xcd, or a longer part of one. */
  whole: string[]
}
/** The letters and digits alone, without what says that they are hexadecimal. */
const joinedOf = (text: string) => text.replace(/0x|\\x/g, " ").replace(/[^\p{L}\p{N}]+/gu, "")
let lastTexts: Texts | undefined
/** All that is listed besides addresses. Read once for each state of the lists: thousands of values can be compared in a row. */
function textsOf(list: ListSources): Texts {
  if (lastTexts?.stamp === list.stamp) return lastTexts
  // With different characters that don't show, only the letters and digits alone are sure to have
  // the value. An entry of nothing but those has an empty reading, which is in every value.
  const read = (entries: string[]) => entries.flatMap((e) => [...readings(e), ...(hasHidden(e) ? [lettersOf(e, false)] : [])]).filter((text) => text.trim()).map((text) => text.toLowerCase())
  const texts = read([...list.purge.strings, ...list.purge.userAgents])
  const names = read([list.env, list.file].flatMap((l) => [...l.hostnames, ...l.usernames]).concat(list.purge.usernames))
  const whole = [...texts, ...names].map(joinedOf)
  return (lastTexts = { stamp: list.stamp, texts, names, whole })
}

/** Entries in the environment are told apart by their form alone, so one with a mistake in it passes for a name. */
function hasBrokenEntry(): boolean {
  return envEntries().some((entry) => {
    if (isIpOrRange(entry)) return false // ./always-mask checks these
    // Digits and dots alone, or hexadecimal with colons, are meant as an address.
    if (looksBroken(entry) || /^[\d/]*\.[\d./]*$/.test(entry) || /^[\da-f:./%]*:[\da-f:./%]*$/i.test(entry)) return true
    return !/^[\p{L}\p{M}\p{N}_.@\\+$-]+$/u.test(entry)
  })
}
const envEntries = () => (process.env.DASHBOARD_OWNER_IDENTIFIERS ?? "").split(",").map((s) => s.trim()).filter(Boolean)

/** How many entries look like a mistyped address, by source. Those among the addresses can't: a file with a wrong one there isn't used at all. */
export function brokenEntries(): OtxStatus["broken"] {
  const { file, purge } = listSources()
  const count = (entries: string[]) => entries.filter(looksBroken).length
  return { env: count(envEntries()), file: count([...file.hostnames, ...file.usernames]), purge: count([...purge.usernames, ...purge.strings]) }
}

/** A mask, with or without its reference, or a line break and the like. */
const NOT_IN_NAME = /[\p{C}\p{Zl}\p{Zp}]|\*{2}|…|•{2}/u

/** Plain words only: no address, hash or key, nothing that doesn't show, and nothing that is masked, or would be. */
function isNeutral(name: string, list: ListSources): boolean {
  const { texts, names, whole } = textsOf(list)
  const plain = [...texts, ...names].map((t) => t.trim())
  // What is listed can also stand there with something between its letters, or in hexadecimal.
  const inHex = [...plain, ...whole].flatMap((t) => [t, t.toUpperCase()]).map((t) => Buffer.from(t).toString("hex"))
  const listed = [...plain, ...whole, ...inHex, ...keyParts()].filter((t) => t.length >= 3)
  return [name, name.normalize("NFKC")].every((n) => {
    const small = n.toLowerCase()
    const joined = joinedOf(small)
    return n === n.trim() && n.length >= NAME_LENGTH.min && n.length <= NAME_LENGTH.max && !NOT_IN_NAME.test(n) && !hasHidden(n) && resolveText(n) === n && !isListed(n, list) &&
      !listed.some((l) => small.includes(l) || joined.includes(l)) && !mentionsAny(n) && !/[0-9a-f]{32}/.test(joined) && !hasKey(n)
  })
}

const KEY_PART = 8
/** Every part of the key that is long enough to be of use to someone. */
function keyParts(): string[] {
  const key = joinedOf((readKey() ?? "").toLowerCase())
  return Array.from({ length: Math.max(0, key.length - KEY_PART + 1) }, (_, i) => key.slice(i, i + KEY_PART))
}

/** The masking list has to be in order, with the sensor's own addresses on it. */
function listProblems(list: ListSources, seen: Settings["seen"] | undefined, examples: boolean): OtxProblem[] {
  const out: OtxProblem[] = []
  if (list.problems.file) out.push("file_bad")
  if (list.problems.purge) out.push("purge_bad")
  if (list.env.bad || hasBrokenEntry()) out.push("env_bad")
  if (seen?.env && !list.there.env) out.push("env_missing")
  if (seen?.file && !list.there.file) out.push("file_missing")
  // One that is set has to be there, whether it was before or not.
  if (!list.there.purge && (seen?.purge || gideonEnv("PURGE_FILE"))) out.push("purge_missing")
  if (![{ ...list.env, bad: [] }, list.file, list.purge].some((l) => Object.values(l).flat().length)) out.push("no_entries")
  if (process.env.DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED !== "true") out.push("sensor_unconfirmed")
  const sensor = [...list.file.maskOnlyIps, ...[...list.file.hostnames, ...list.env.hostnames].filter(isIp)]
  if (!sensor.some((entry) => publicIp(entry.split("/")[0], examples))) out.push("sensor_unlisted")
  return out
}

/** `value`, or the problem that `work` runs into. */
function attempt<T>(problems: OtxProblem[], problem: OtxProblem, work: () => T): T | undefined {
  try {
    return work()
  } catch {
    problems.push(problem)
  }
}

/**
 * All that decides whether something may be sent, as it is now. `keyless`: also without a key,
 * for a file that the owner gives to others. Which lists there were is remembered then as well.
 */
export function gate({ keyless = false } = {}): Gate {
  const problems: OtxProblem[] = []
  const to = base()
  if (!to) problems.push("no_stand_in")
  const key = attempt(problems, "key_bad", readKey)
  const settings = key || keyless ? attempt(problems, "settings_bad", () => {
    const s = readSettings()
    if (!s && key) throw new Error("missing")
    return s ?? { seen: { env: false, file: false, purge: false }, paused: false }
  }) : null
  // Each time: ../always-mask doesn't read a file again that looks the same from outside.
  attempt(problems, "file_bad", () => checkReadable(listFile()))
  attempt(problems, "purge_bad", () => checkReadable(gideonEnv("PURGE_FILE") ?? ""))
  const list = attempt(problems, "file_bad", listSources)
  if (list) {
    problems.push(...listProblems(list, settings?.seen, to?.standIn ?? false))
    const { env, file, purge } = list.there
    const seen = settings?.seen
    if (seen && ((env && !seen.env) || (file && !seen.file) || (purge && !seen.purge))) {
      attempt(problems, "settings_bad", () => writeSettings({ ...settings, seen: { env: env || seen.env, file: file || seen.file, purge: purge || seen.purge } }))
    }
  }
  const own = attempt(problems, "config_bad", ownAddresses)
  return {
    set: key !== null,
    passName: (name) => !problems.length && !!list && (name === SHARE_TEXT.name || isNeutral(name, list)),
    problems: [...new Set(problems)],
    paused: settings?.paused ?? false,
    stamp: `${list?.stamp}\n${own?.stamp}`,
    pass(value) {
      if (problems.length || !to || !list || !own) return null
      const v = /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : publicIp(value, to.standIn)
      return v === null || (net.isIP(v) && own.has(v)) || isListed(v, list) || (value !== v && isListed(value, list)) ? null : v
    },
  }
}

// ---- Requests ----

const g = globalThis as unknown as { __otxRequests?: Set<AbortController> }
const running = (g.__otxRequests ??= new Set())
/** Ends what is on its way. */
const stopRequests = () => running.forEach((r) => r.abort())
onStop(stopRequests)

type Reply =
  | { kind: "answer"; status: number; body: Record<string, unknown> | null }
  | { kind: "limited"; retryAfterMs: number | null }
  /**
   * `answered`: with an error of its own, so that the next request may well succeed.
   * `unsure`: it was to change something and may have got there, so OTX may have done it.
   */
  | { kind: "unavailable"; answered: boolean; unsure?: boolean }
  | { kind: "rejected" }
  | { kind: "off" }

/**
 * One request. `path` and `change` have nothing in them that didn't go through `pass`, and that in
 * the same turn of the event loop. This uses node:https and not fetch, because fetch can't be told
 * to use IPv4 only: where IPv6 leads nowhere it may give up before it gets to an address that works.
 * A redirect is never followed. `change`: it changes something at OTX, so its end matters.
 * `until`: when whoever asked stops waiting, if that is sooner than it would be given up.
 */
async function send(path: string, change?: { method: "GET" | "POST" | "PATCH"; body?: object }, until = Infinity): Promise<Reply> {
  const to = base()
  const key = readKey()
  if (!to || !key) return { kind: "off" }
  const time = Math.min(change ? CHANGE_TIMEOUT_MS : TIMEOUT_MS, until - Date.now())
  if (time <= 0) return { kind: "unavailable", answered: false }
  const stop = new AbortController()
  let late = false
  const timer = setTimeout(() => {
    late = true
    stop.abort()
  }, time)
  running.add(stop)
  const body = change?.body && Buffer.from(JSON.stringify(change.body))
  let connected = false
  let answered = false
  try {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const options: https.RequestOptions = {
        method: change?.method ?? "GET",
        headers: {
          "X-OTX-API-KEY": key, Accept: "application/json", "User-Agent": "node",
          ...(body && { "Content-Type": "application/json", "Content-Length": body.length }),
        },
        family: 4,
        agent: false,
        rejectUnauthorized: true, // whatever the environment says
        signal: stop.signal,
      }
      const req = (to.standIn ? http : https).request(`${to.url}${path}`, options, resolve)
      req.on("error", reject)
      // An answer that switches protocols (101) ends the request without an error and without an answer.
      req.on("close", () => reject(new Error("closed")))
      // Before this, nothing of the request has left.
      req.on("socket", (socket) => socket.once(to.standIn ? "connect" : "secureConnect", () => (connected = true)))
      req.end(body)
    })
    res.on("error", () => {}) // the reader below hears of it
    answered = true
    const status = res.statusCode ?? 0
    const text = await readBounded(Readable.toWeb(res) as ReadableStream<Uint8Array>, MAX_ANSWER_BYTES, stop.signal)
    // Replaced or removed meanwhile. What was changed is changed all the same.
    if (!change && readKey() !== key) return { kind: "off" }
    if (status === 429) return { kind: "limited", retryAfterMs: parseRetryAfter(res.headers["retry-after"], Date.now(), MAX_WAIT_MS) }
    if (status === 401 || status === 403) {
      setPaused(true)
      console.warn("otx: the API key was refused; nothing more is asked until it is tested or replaced")
      return { kind: "rejected" }
    }
    if (status < 200 || (status >= 300 && status < 400) || status >= 500) return { kind: "unavailable", answered, ...(change && { unsure: true }) }
    return { kind: "answer", status, body: parseObject(text) }
  } catch {
    if (stop.signal.aborted && !late && !(change && connected)) return { kind: "off" } // stopRequests
    // The reason can have the address in it, so nothing is made of it.
    return { kind: "unavailable", answered: answered && !late, ...(change && connected ? { unsure: true } : {}) }
  } finally {
    clearTimeout(timer)
    running.delete(stop)
  }
}

function setPaused(paused: boolean) {
  const settings = readSettings()
  if (settings && settings.paused !== paused) writeSettings({ ...settings, paused })
}

export type Lookup = Reply | { kind: "refused" }

/** What OTX has about an IP address, unchecked. */
export async function lookupIp(ip: string): Promise<Lookup> {
  const { set, paused, pass } = gate()
  if (!set || paused) return { kind: "off" }
  const value = pass(ip)
  if (value === null || !net.isIP(value)) return { kind: "refused" }
  return send(`/api/v1/indicators/${net.isIPv4(value) ? "IPv4" : "IPv6"}/${value}/general`)
}

/** What OTX has about a file with this SHA-256, unchecked. Only asked before it is shared: OTX learns from it that somebody has the file. */
export async function lookupFile(sha256: string): Promise<Lookup> {
  const { set, paused, pass } = gate()
  if (!set || paused) return { kind: "off" }
  const value = pass(sha256)
  if (value === null || net.isIP(value)) return { kind: "refused" }
  return send(`/api/v1/indicators/file/${value}/general`)
}

/** The page about an IP address at OTX, for a link. */
export function pageOf(ip: string, { pass }: Pick<Gate, "pass">): string | undefined {
  const value = pass(ip)
  return value !== null && net.isIP(value) ? `${OTX}/indicator/ip/${value}` : undefined
}

// ---- Pulses ----

export interface NewPulse {
  name: string
  public: boolean
  tlp: Tlp
  items: { type: IndicatorType; value: string; until?: string }[]
}
/** Why it didn't come to a change. After "unsure" it may have; after the others it did not. */
export type NoChange = "blocked" | "off" | "rejected" | "limited" | "unavailable" | "unsure" | "invalid"

const noChange = (reply: Exclude<Reply, { kind: "answer" }>): NoChange => (reply.kind === "unavailable" && reply.unsure ? "unsure" : reply.kind)

/** With these, a server says that it didn't do what it was asked for. */
const REFUSALS = [400, 404, 405, 413, 415, 422]

const typeOf = (v: string) => (net.isIPv4(v) ? "IPv4" : net.isIPv6(v) ? "IPv6" : "FileHash-SHA256")

/**
 * Creates a pulse, or sends nothing at all when a single value or the name may not go out.
 * `asAsked`: OTX says that it has the visibility and the marking that were asked for.
 */
export async function createPulse({ name, public: open, tlp, items }: NewPulse): Promise<{ id: string; asAsked: boolean } | NoChange> {
  const { set, paused, pass, passName } = gate()
  if (!set || paused) return "off"
  if (!items.length || !passName(name) || (open && !PUBLIC_TLPS.includes(tlp))) return "blocked"
  if (items.some(({ type, value }) => pass(value) !== value || (type === "ip") !== (net.isIP(value) > 0))) return "blocked"
  const reply = await send("/api/v1/pulses/create", {
    method: "POST",
    body: {
      name,
      description: SHARE_TEXT.description,
      public: open,
      TLP: tlp,
      indicators: items.map(({ type, value, until }) => ({
        indicator: value, type: typeOf(value), description: SHARE_TEXT[type], ...(until && { expiration: `${until}T00:00:00` }),
      })),
    },
  })
  if (reply.kind !== "answer") return noChange(reply)
  if (REFUSALS.includes(reply.status)) return "invalid"
  // Anything else but the documented answer leaves open what it did.
  if (reply.status !== 201 || !isPulseId(reply.body?.id) || reply.body.name !== name) return "unsure"
  return { id: reply.body.id, asAsked: reply.body.public === open && reply.body.TLP === tlp }
}

/** A pulse of ours, by the record of it. */
export interface OwnPulse {
  /** Of the record. */
  id: string
  /** `accountMark` of the account that it was shared with. */
  account?: string
  pulse: string | null
}

/** Whose key it is. Only for the key that OTX said it about. */
let account: { key: string; id: number } | null = null
/**
 * Asks OTX whose key is set, which `accountMark` goes by from then on. OTX doesn't show a pulse
 * that isn't public to other accounts, so what it says about one of ours counts only when it says
 * it to the same account. A new key of that account is as good as the one before.
 */
export async function readAccount(until?: number): Promise<"known" | "unknown" | "down"> {
  const key = readKey()
  const reply = await ask("/api/v1/users/me", undefined, undefined, until)
  account = null
  if (isDown(reply)) return "down"
  const id = reply.kind === "answer" && reply.status === 200 && typeof reply.body?.username === "string" ? reply.body.user_id : null
  if (!key || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return "unknown"
  account = { key, id }
  return "known"
}
/** Null while it isn't known whose the key is that is set now. */
export function accountMark(record: string): string | null {
  if (!account || account.key !== readKey()) return null
  try {
    return markOf("account", record, String(account.id))
  } catch {
    return null
  }
}

/** OTX can't be asked now, for this or for anything else. */
const isDown = (reply: Reply) => reply.kind !== "answer" && !(reply.kind === "unavailable" && reply.answered)

/** Runs only when requests are allowed at all, though these have no value in them. `own`: what it is about. */
async function ask(path: string, own?: OwnPulse, change?: Parameters<typeof send>[1], until?: number): Promise<Reply> {
  const { set, paused, problems } = gate()
  if (!set || paused || problems.length) return { kind: "off" }
  // The key was replaced since `readAccount`.
  if (own && (!own.account || own.account !== accountMark(own.id))) return { kind: "off" }
  return send(path, change, until)
}

const PAGE_SIZE = 100
/** Twice what a share can have. */
const MAX_PAGES = 10
/**
 * All that a list at OTX has. "gone": there is no such list. Null when that can't be told from the
 * answer: something may be missing from it then. Its `next` is a URL, and is never followed: only
 * whether there is one counts.
 */
async function listOf(path: string, own?: OwnPulse, until?: number): Promise<Record<string, unknown>[] | "gone" | "down" | null> {
  const out: Record<string, unknown>[] = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const reply = await ask(`${path}?limit=${PAGE_SIZE}&page=${page}`, own, undefined, until)
    if (isDown(reply)) return "down"
    if (reply.kind === "answer" && reply.status === 404 && page === 1) return "gone"
    if (reply.kind !== "answer" || reply.status !== 200 || !Array.isArray(reply.body?.results)) return null
    const { results, next, count } = reply.body
    if (!results.every((r) => typeof r === "object" && r !== null) || (next !== null && typeof next !== "string")) return null
    out.push(...results)
    if (next === null) return count === out.length ? out : null
  }
  return null
}

/** OTX may write an address in another way than it got it. */
const commonForm = (value: string) => (net.isIPv6(value) ? new net.SocketAddress({ address: value.split("%")[0], family: "ipv6" }).address : value.toLowerCase())

/** What is in a pulse of ours, by OTX's own IDs. */
export async function pulseContents(own: OwnPulse, until?: number): Promise<Map<number, string> | "gone" | "down" | null> {
  const list = isPulseId(own.pulse) ? await listOf(`/api/v1/pulses/${own.pulse}/indicators`, own, until) : null
  if (!Array.isArray(list)) return list
  const out = new Map<number, string>()
  for (const { id, indicator } of list) {
    if (typeof indicator !== "string" || !Number.isSafeInteger(id) || (id as number) <= 0) return null
    out.set(id as number, commonForm(indicator))
  }
  return out
}

/** Our pulses whose name `is` the one. The name isn't sent. */
export async function pulsesNamed(is: (name: string) => boolean): Promise<{ id: string; public: boolean; tlp: string }[] | "down" | null> {
  const list = await listOf("/api/v1/pulses/my")
  if (!Array.isArray(list)) return list === "down" ? list : null
  const out: { id: string; public: boolean; tlp: string }[] = []
  for (const { id, name, public: open, TLP } of list) {
    // Here, `public` can be a number.
    if (!isPulseId(id) || typeof name !== "string" || ![true, false, 0, 1].includes(open as boolean) || typeof TLP !== "string") return null
    if (is(name)) out.push({ id, public: !!open, tlp: TLP })
  }
  return out
}

/** Asks OTX to change a pulse of ours. Whether it did only `pulseContents` can tell, whatever it answers. */
async function changePulse(own: OwnPulse, path: string, change: Parameters<typeof send>[1], until?: number): Promise<"asked" | "down"> {
  return isPulseId(own.pulse) && isDown(await ask(`/api/v1/pulses/${own.pulse}${path}`, own, change, until)) ? "down" : "asked"
}

/** By OTX's IDs of them, never by value: one can be of the owner by now. */
export const removeIndicators = (own: OwnPulse, refs: number[], until?: number) =>
  changePulse(own, "", { method: "PATCH", body: { indicators: { remove: refs.map((id) => ({ id })) } } }, until)

/** OTX has this as a GET request. */
export const deletePulse = (own: OwnPulse, until?: number) => changePulse(own, "/delete", { method: "GET" }, until)

export const pulsePage = (pulse: string | null) => (isPulseId(pulse) ? `${OTX}/pulse/${pulse}` : undefined)

// ---- The key ----

/** Stores a key in place of the one before. */
export function setKey(key: string) {
  stopRequests()
  let seen = { env: false, file: false, purge: false }
  try {
    seen = readSettings()?.seen ?? seen
  } catch {
    // damaged: they start over
  }
  saveKey(key, { seen, paused: false })
  gate() // notes which lists there are
}

export function removeKey() {
  stopRequests()
  deleteKey()
}

/** Whether OTX takes the key. This sends nothing but the key. */
export async function testKey(): Promise<OtxTest> {
  const { set, problems } = gate()
  if (!set || problems.length) return "off"
  const reply = await send("/api/v1/users/me")
  if (reply.kind !== "answer") return reply.kind
  if (reply.status !== 200 || typeof reply.body?.username !== "string") return "invalid"
  setPaused(false)
  return "ok"
}

/** Whether a text has the key in it. */
export function hasKey(text: string): boolean {
  const key = readKey()
  return key !== null && text.includes(key)
}
