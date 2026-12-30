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
import type { OtxProblem, OtxTest } from "@/lib/otx"
import { DEFAULT_IPS, isIp, isIpOrRange } from "@/lib/purge/core"
import { hasHidden, lettersOf } from "@/lib/purge/hidden-chars"
import { listSources, maskOut, type ListSources } from "../always-mask"
import { parseObject, readBounded } from "../analyst"
import { parseRetryAfter } from "../endpoint"
import { gideonEnv } from "../paths"
import { onStop } from "../shutdown"
import { mentionedIn, readings } from "./mentions"
import { publicIp } from "./public-ip"
import { checkReadable, deleteKey, listFile, ownUrls, readKey, readSettings, saveKey, writeSettings, type Settings } from "./store"

const OTX = "https://otx.alienvault.com"
/** With the time for reading the answer. No page waits for it. */
const TIMEOUT_MS = 15_000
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
let lastTexts: Texts | undefined
/** All that is listed besides addresses. Read once for each state of the lists: thousands of values can be compared in a row. */
function textsOf(list: ListSources): Texts {
  if (lastTexts?.stamp === list.stamp) return lastTexts
  // With different characters that don't show, only the letters and digits alone are sure to have
  // the value. An entry of nothing but those has an empty reading, which is in every value.
  const read = (entries: string[]) => entries.flatMap((e) => [...readings(e), ...(hasHidden(e) ? [lettersOf(e, false)] : [])]).filter((text) => text.trim()).map((text) => text.toLowerCase())
  const texts = read([...list.purge.strings, ...list.purge.userAgents])
  const names = read([list.env, list.file].flatMap((l) => [...l.hostnames, ...l.usernames]).concat(list.purge.usernames))
  const whole = [...texts, ...names].map((t) => t.replace(/0x|\\x/g, " ").replace(/[^\p{L}\p{N}]+/gu, ""))
  return (lastTexts = { stamp: list.stamp, texts, names, whole })
}

/** Entries in the environment are told apart by their form alone, so one with a mistake in it passes for a name. */
function hasBrokenEntry(raw: string): boolean {
  return raw.split(",").map((s) => s.trim()).filter(Boolean).some((entry) => {
    if (isIpOrRange(entry)) return false // ./always-mask checks these
    // Digits and dots alone, or hexadecimal with colons, are meant as an address.
    if (/^[\d/]*\.[\d./]*$/.test(entry) || /^[\da-f:./%]*:[\da-f:./%]*$/i.test(entry)) return true
    return !/^[\p{L}\p{M}\p{N}_.@\\+$-]+$/u.test(entry)
  })
}

/** The masking list has to be in order, with the sensor's own addresses on it. */
function listProblems(list: ListSources, seen: Settings["seen"] | undefined, examples: boolean): OtxProblem[] {
  const out: OtxProblem[] = []
  if (list.problems.file) out.push("file_bad")
  if (list.problems.purge) out.push("purge_bad")
  if (list.env.bad || hasBrokenEntry(process.env.DASHBOARD_OWNER_IDENTIFIERS ?? "")) out.push("env_bad")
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

/** All that decides whether something may be sent, as it is now. */
export function gate(): Gate {
  const problems: OtxProblem[] = []
  const to = base()
  if (!to) problems.push("no_stand_in")
  const key = attempt(problems, "key_bad", readKey)
  const settings = key ? attempt(problems, "settings_bad", () => {
    const s = readSettings()
    if (!s) throw new Error("missing")
    return s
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
  /** `answered`: with an error of its own, so that the next request may well succeed. */
  | { kind: "unavailable"; answered: boolean }
  | { kind: "rejected" }
  | { kind: "off" }

/**
 * One GET request. `path` has nothing in it that didn't go through `pass`, and that in the same
 * turn of the event loop. This uses node:https and not fetch, because fetch can't be told to use
 * IPv4 only: where IPv6 leads nowhere it may give up before it gets to an address that works.
 * A redirect is never followed.
 */
async function send(path: string): Promise<Reply> {
  const to = base()
  const key = readKey()
  if (!to || !key) return { kind: "off" }
  const stop = new AbortController()
  let late = false
  const timer = setTimeout(() => {
    late = true
    stop.abort()
  }, TIMEOUT_MS)
  running.add(stop)
  let answered = false
  try {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const options: https.RequestOptions = {
        method: "GET",
        headers: { "X-OTX-API-KEY": key, Accept: "application/json", "User-Agent": "node" },
        family: 4,
        agent: false,
        rejectUnauthorized: true, // whatever the environment says
        signal: stop.signal,
      }
      const req = (to.standIn ? http : https).request(`${to.url}${path}`, options, resolve)
      req.on("error", reject)
      // An answer that switches protocols (101) ends the request without an error and without an answer.
      req.on("close", () => reject(new Error("closed")))
      req.end()
    })
    res.on("error", () => {}) // the reader below hears of it
    answered = true
    const status = res.statusCode ?? 0
    const text = await readBounded(Readable.toWeb(res) as ReadableStream<Uint8Array>, MAX_ANSWER_BYTES, stop.signal)
    if (readKey() !== key) return { kind: "off" } // replaced or removed meanwhile
    if (status === 429) return { kind: "limited", retryAfterMs: parseRetryAfter(res.headers["retry-after"], Date.now(), MAX_WAIT_MS) }
    if (status === 401 || status === 403) {
      setPaused(true)
      console.warn("otx: the API key was refused; nothing more is asked until it is tested or replaced")
      return { kind: "rejected" }
    }
    if (status < 200 || (status >= 300 && status < 400) || status >= 500) return { kind: "unavailable", answered }
    return { kind: "answer", status, body: parseObject(text) }
  } catch {
    if (stop.signal.aborted && !late) return { kind: "off" } // stopRequests
    // The reason can have the address in it, so nothing is made of it.
    return { kind: "unavailable", answered: answered && !late }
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

/** The page about an IP address at OTX, for a link. */
export function pageOf(ip: string, { pass }: Pick<Gate, "pass">): string | undefined {
  const value = pass(ip)
  return value !== null && net.isIP(value) ? `${OTX}/indicator/ip/${value}` : undefined
}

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
