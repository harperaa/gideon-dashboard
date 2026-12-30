// In how many OTX pulses the source addresses are. Pages read what is known and never wait for
// OTX: what is missing is put in a queue, and looked up in the background, one at a time.
//
// The numbers are for people to look at. They are added to the answers of a few routes, and
// nothing that scores, judges, alerts or asks a model may use them (tests/otx-separate.test.ts).
import fs from "node:fs"
import net from "node:net"
import type { OtxStatus, Pulses, PulsesByIp } from "@/lib/otx"
import { clipText } from "@/lib/mask-ref"
import { formsForMasking, hasHidden } from "@/lib/purge/hidden-chars"
import { maskOut } from "../always-mask"
import { loadEvents } from "../events"
import { LOKI_URL } from "../loki"
import { removeUnfinished, writePrivate } from "../private-file"
import type { Own } from "../purge-stores"
import { ownPulses, type OwnPulses } from "../share/ledger"
import { isStopping, onStop } from "../shutdown"
import { SLICE_MS } from "../slices"
import { gate, hasKey, lookupFile, lookupIp, pageOf, type Gate, type Lookup } from "./client"
import { hiddenInWord, readings } from "./mentions"
import { countsFile, readFile } from "./store"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** At most 30 requests a minute. */
const GAP_MS = 2000
/** A count is asked for again after this, and an answer without a valid one after RETRY_MS. */
const FRESH_MS = 24 * HOUR
const RETRY_MS = HOUR
/** The longest wait after requests without an answer, while there is an address that wasn't tried yet. */
const MAX_REST_MS = 2 * MINUTE
const SAVE_MS = 10_000
const SWEEP_GAP_MS = 50
/** So many addresses and hashes are looked up in what is known at a time, when there can be thousands. */
const READ_PART = 100
const MAX_ENTRIES = 10_000
const MAX_QUEUE = 1000
const MAX_NAMES = 10
const MAX_NAME_LENGTH = 120
/** For all names of an address, as they are in the file. With MAX_ENTRIES of them it has to stay below MAX_FILE_BYTES. */
const MAX_NAMES_BYTES = 2500
/** A longer name isn't looked at. It is far more than is shown, so that a value that begins there is recognised. */
const MAX_RAW_NAME = 2000
/** More than there can be. */
const MAX_COUNT = 1_000_000
/** Larger than MAX_ENTRIES of them. */
const MAX_FILE_BYTES = 32 * 1024 * 1024

export interface Entry {
  /** When OTX answered. */
  at: number
  /** Null: the answer had no valid count. */
  count: number | null
  names: string[]
  falsePositive: boolean
  whitelisted: boolean
  /** The answer had both lists that say so. */
  flagsKnown: boolean
  /** A pulse of ours may be among `count`: OTX didn't list them all. */
  atMost?: boolean
}

interface State {
  file: string
  entries: Map<string, Entry>
  /** Addresses to look up, the next one first. */
  queue: Set<string>
  /** Since when each of them waits. */
  since: Map<string, number>
  /** Those of them that got no answer or an error, and when to try again. */
  later: Map<string, { tries: number; at: number }>
  /** What the entries were last compared with: see Gate. */
  stamp: string
  busy: boolean
  timer?: ReturnType<typeof setTimeout>
  saveTimer?: ReturnType<typeof setTimeout>
  sweepTimer?: ReturnType<typeof setTimeout>
  /** No request before this: what OTX asked for, and the rate. */
  nextAt: number
  /** After a request without an answer: when it ended, and how long to wait for the next one. See readyAt. */
  failedAt: number
  restMs: number
  /** Requests in a row that got no answer, and those that were told to wait. */
  failures: number
  limits: number
  down: boolean
}

// On globalThis, because route handlers can be bundled separately.
const g = globalThis as unknown as { __otxCounts?: State }
onStop(() => g.__otxCounts && stop(g.__otxCounts))

function state(): State {
  const file = countsFile()
  if (g.__otxCounts?.file !== file) {
    if (g.__otxCounts) clearTimers(g.__otxCounts)
    g.__otxCounts = { file, entries: load(file), queue: new Set(), since: new Map(), later: new Map(), stamp: "", busy: false, nextAt: 0, failedAt: 0, restMs: 0, failures: 0, limits: 0, down: false }
  }
  return g.__otxCounts
}

// ---- The file ----

const isEntry = (v: unknown): v is Entry => {
  const e = v as Entry | null
  return (
    Number.isFinite(e?.at) && (e!.count === null || isCount(e!.count)) && Array.isArray(e!.names) && e!.names.every((n) => typeof n === "string") &&
    [e!.falsePositive, e!.whitelisted, e!.flagsKnown].every((b) => typeof b === "boolean")
  )
}

/** One that is damaged is started over: everything in it can be looked up again. */
function load(file: string): Map<string, Entry> {
  try {
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE_BYTES) return new Map()
    const data: unknown = JSON.parse(readFile(file) ?? "{}")
    return new Map(Object.entries((data as { ips?: object } | null)?.ips ?? {}).filter((e): e is [string, Entry] => isEntry(e[1])))
  } catch {
    return new Map()
  }
}

function write(s: State) {
  clearTimeout(s.saveTimer)
  s.saveTimer = undefined
  writePrivate(s.file, JSON.stringify({ version: 1, ips: Object.fromEntries(s.entries) }))
}
function save(s: State) {
  try {
    write(s)
  } catch (e) {
    console.error("otx: the counts could not be saved:", (e as NodeJS.ErrnoException).code ?? "error")
  }
}
function saveSoon(s: State) {
  s.saveTimer ??= setTimeout(() => save(s), SAVE_MS).unref()
}
function clearTimers(s: State) {
  clearTimeout(s.timer)
  clearTimeout(s.saveTimer)
  clearTimeout(s.sweepTimer)
  s.timer = undefined
  s.saveTimer = undefined
}
function stop(s: State) {
  const unsaved = s.saveTimer !== undefined
  clearTimers(s)
  setQueue(s, [])
  if (unsaved) save(s)
}

/** What waits, and with it what is known of tries: an address that is not in the queue is not in `later` or `since`. */
function setQueue(s: State, ips: string[]) {
  const now = Date.now()
  s.queue = new Set(ips)
  s.since = new Map(ips.map((ip) => [ip, s.since.get(ip) ?? now]))
  for (const ip of s.later.keys()) if (!s.queue.has(ip)) s.later.delete(ip)
}
function leaveQueue(s: State, ip: string) {
  for (const all of [s.queue, s.since, s.later]) all.delete(ip)
}

// ---- Reading ----

const isDue = (e: Entry | undefined, now: number) => !e || now - e.at >= (e.count === null ? RETRY_MS : FRESH_MS)

function view(e: Entry | undefined, now: number): Pulses {
  if (!e) return { count: null }
  return {
    count: e.count,
    at: e.at,
    ...(e.count !== null && isDue(e, now) && { old: true }),
    ...(e.atMost && { atMost: true }),
    ...(e.falsePositive && { falsePositive: true }),
    ...(e.whitelisted && { whitelisted: true }),
  }
}

/**
 * Drops what may no longer be asked: the masking list or this machine's own addresses changed since
 * the entry was made. No page waits for all of them: `read` and `lookupIp` compare each address
 * themselves, so the rest of a long list is done in the background, a few at a time.
 */
function sweep(s: State, now: Gate) {
  if (s.stamp === now.stamp) return
  s.stamp = now.stamp
  clearTimeout(s.sweepTimer)
  sweepPart(s, now, [...s.queue, ...s.entries.keys()], 0)
}
/** Drops those for which `isOut`, from the one at `from` on and for SLICE_MS. Gives where it got to. */
function slice(s: State, ips: string[], from: number, isOut: (ip: string) => boolean): number {
  const end = performance.now() + SLICE_MS
  let at = from
  for (; at < ips.length && (at === from || performance.now() < end); at++) {
    if (!isOut(ips[at])) continue
    leaveQueue(s, ips[at])
    s.entries.delete(ips[at])
  }
  return at
}
function sweepPart(s: State, now: Gate, ips: string[], from: number) {
  const { size } = s.entries
  const to = slice(s, ips, from, (ip) => now.pass(ip) === null)
  const isLast = to >= ips.length
  const dropped = s.entries.size < size
  if (dropped && isLast) save(s)
  else if (dropped) saveSoon(s)
  if (isLast) return
  s.sweepTimer = setTimeout(() => {
    const next = gate()
    // While something is wrong with the lists nothing gets through, which says nothing about an entry.
    if (next.stamp === s.stamp && next.set && !next.problems.length) sweepPart(s, next, ips, to)
    else s.stamp = "" // the next page starts over
  }, SWEEP_GAP_MS).unref()
}

/** What is known of these addresses, or undefined while OTX is off. */
function read(ips: string[], detail: boolean, enqueue: boolean): PulsesByIp | undefined {
  const now = gate()
  if (!now.set || now.problems.length) return undefined
  const s = state()
  sweep(s, now)
  const time = Date.now()
  const out = new Map<string, Pulses>()
  const due: string[] = []
  for (const raw of new Set(ips)) {
    const ip = now.pass(raw)
    if (ip === null) continue
    const entry = s.entries.get(ip)
    out.set(raw, { ...view(entry, time), ...(detail && { names: entry?.names ?? [], page: pageOf(ip, now) }) })
    if (isDue(entry, time)) due.push(ip)
  }
  if (enqueue && due.length && !now.paused && !isStopping()) {
    // The page someone looks at goes first.
    setQueue(s, [...new Set([...due, ...s.queue])].slice(0, MAX_QUEUE))
    schedule(s)
  }
  return Object.fromEntries(out)
}

/** A page is shown with or without this. */
const orNothing = async (work: () => Promise<PulsesByIp | undefined>) => {
  try {
    return await work()
  } catch (e) {
    console.error("otx: reading the counts:", (e as NodeJS.ErrnoException).code ?? "error")
    return undefined
  }
}

/**
 * For the addresses that a page shows, which have to come from the log: never from a request.
 * What isn't known is looked up later, but not when they are those of the demo.
 */
export const pulsesOf = (ips: string[], { detail = false } = {}) =>
  orNothing(async () => ((LOKI_URL ? "log" : (await loadEvents()).source) === "demo" ? undefined : read(ips, detail, true)))

/** The same without looking anything up, for any address. */
export const knownPulses = (ips: string[], { detail = false } = {}) => orNothing(async () => read(ips, detail, false))

/**
 * Whether OTX has something against sharing these addresses and hashes, by its last valid answer.
 * One without an answer from the last 24 hours, or whose answer can't be read, is "unchecked", and
 * looked up with `enqueue`. `waiting`: how many of them are in the queue. This is the only place
 * that has a hash looked up.
 */
export async function checkedFlags(values: string[], enqueue: boolean): Promise<{ flags: Map<string, "clear" | "flagged" | "unchecked">; waiting: number }> {
  // A few at a time, and the last ones first: what is read later goes before it in the queue.
  for (let end = values.length; end > 0; end -= READ_PART) {
    // Without a key nothing counts, whatever is still there.
    if (!read(values.slice(Math.max(0, end - READ_PART), end), false, enqueue)) return { flags: new Map(), waiting: 0 }
    if (enqueue) await new Promise((next) => setImmediate(next)) // else it is for a share, which nothing may come in between of
  }
  const s = state()
  const now = Date.now()
  const flag = (e: Entry | undefined) => {
    if (!e || now - e.at >= FRESH_MS) return "unchecked"
    if (e.falsePositive || e.whitelisted) return "flagged"
    return e.flagsKnown && e.count !== null ? "clear" : "unchecked"
  }
  return { flags: new Map(values.map((v) => [v, flag(s.entries.get(v))])), waiting: values.filter((v) => s.queue.has(v)).length }
}

export function queueStatus(): Pick<OtxStatus, "down" | "retryAt"> {
  const s = state()
  const at = readyAt(s)
  return { down: s.down, retryAt: at > Date.now() + GAP_MS ? at : null }
}

// ---- Looking up ----

function schedule(s: State) {
  // Again each time: what was just added can go before what the timer was set for.
  clearTimeout(s.timer)
  s.timer = undefined
  if (s.busy || !s.queue.size || isStopping()) return
  const first = Math.min(...[...s.queue].map((ip) => s.later.get(ip)?.at ?? 0))
  s.timer = setTimeout(() => {
    s.timer = undefined
    void step(s)
  }, Math.max(0, readyAt(s) - Date.now(), first - Date.now())).unref()
}

/** 1, 2, 4 … minutes, up to an hour. */
const backOff = (tries: number) => Math.min(HOUR, MINUTE * 2 ** (tries - 1))

/**
 * When the next request may be made. OTX can be down, or need too long for one address alone.
 * Only another address tells which, so one that wasn't tried yet doesn't wait for long.
 */
function readyAt(s: State): number {
  const isUntried = [...s.queue].some((ip) => !s.later.has(ip))
  return Math.max(s.nextAt, s.failedAt + (isUntried ? Math.min(s.restMs, MAX_REST_MS) : s.restMs))
}

/**
 * The one with the fewest tries, and of those the first: one that never gets an answer can't hold
 * up the others. After a request without an answer it is the one that has waited longest, for new
 * ones that get none either could go before all others again and again.
 */
function nextOf(s: State, now: number): string | undefined {
  const tries = (ip: string) => s.later.get(ip)?.tries ?? 0
  const goesFirst = (a: string, b: string) => tries(a) - tries(b) || (s.restMs ? s.since.get(a)! - s.since.get(b)! : 0)
  let next: string | undefined
  for (const ip of s.queue) if ((s.later.get(ip)?.at ?? 0) <= now && (next === undefined || goesFirst(ip, next) < 0)) next = ip
  return next
}

async function step(s: State) {
  const now = Date.now()
  const ip = nextOf(s, now)
  if (ip === undefined) return schedule(s)
  s.busy = true
  s.nextAt = now + GAP_MS
  try {
    finish(s, ip, await (net.isIP(ip) ? lookupIp(ip) : lookupFile(ip)))
  } catch {
    leaveQueue(s, ip) // nothing of it is logged: the reason can have the address in it
  } finally {
    s.busy = false
    schedule(s)
  }
}

function finish(s: State, ip: string, found: Lookup) {
  const now = Date.now()
  const { down } = s
  if (found.kind === "off") return setQueue(s, [])
  // Purged or removed while it was on its way.
  if (!s.queue.has(ip)) return
  if (found.kind === "rejected") return
  if (found.kind === "limited") {
    s.limits++
    s.nextAt = now + Math.max(GAP_MS, found.retryAfterMs ?? backOff(s.limits))
    return
  }
  if (found.kind === "unavailable") {
    s.down = true
    if (!down) console.warn("otx: no answer; the last counts stay")
    s.failures = found.answered ? 0 : s.failures + 1
    s.failedAt = now
    s.restMs = backOff(Math.max(1, s.failures))
    const tries = (s.later.get(ip)?.tries ?? 0) + 1
    s.later.set(ip, { tries, at: now + backOff(tries) })
    return
  }
  leaveQueue(s, ip)
  if (found.kind === "refused") {
    if (s.entries.delete(ip)) save(s)
    return
  }
  if (down) console.warn("otx: answers again")
  Object.assign(s, { restMs: 0, failures: 0, limits: 0, down: false })
  // It may have been listed while it was on its way.
  if (gate().pass(ip) === null) return void (s.entries.delete(ip) && save(s))
  s.entries.delete(ip) // the newest are last
  s.entries.set(ip, entryOf(found.status === 200 ? found.body : null, now, ownPulses(ip)))
  for (const oldest of s.entries.keys()) {
    if (s.entries.size <= MAX_ENTRIES) break
    s.entries.delete(oldest)
  }
  saveSoon(s)
}

const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_COUNT
const asObject = (v: unknown) => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/**
 * A name as it is kept, or "". Anyone can choose one, so it is looked at without the characters
 * that can't be seen, and before it is cut: neither the key nor a listed value may be in it.
 * With such a character inside a word it isn't kept at all. Nor is one that is too long, before
 * anything reads it: some of that takes the square of its length.
 */
function nameOf(name: unknown): string {
  if (typeof name !== "string" || name.length > MAX_RAW_NAME || hiddenInWord(name) || readings(name).some(hasKey)) return ""
  const forms = formsForMasking(name).map((f) => f.text)
  // The first form is the name without what can't be seen. Where all of it can be, a form only has other characters, such as "1" for a full-width one.
  const start = ((hasHidden(name) ? forms[0] : undefined) ?? name).slice(0, MAX_RAW_NAME)
  // In one form a listed value can have something in front of it that isn't there in another, such as the rest of a colour.
  return [name, start, ...forms].every((text) => maskOut(text) === text) ? clipText(start, MAX_NAME_LENGTH) : ""
}

/**
 * Reads an answer that can have anything in it. Only a valid number is a count; everything else is
 * unknown, and never 0. Our own pulses are left out of it.
 */
export function entryOf(body: Record<string, unknown> | null, at: number, own: OwnPulses = { ids: new Set(), holding: [], unsure: false }): Entry {
  const info = asObject(body?.pulse_info)
  const pulses = Array.isArray(info?.pulses) ? info.pulses : null
  // Fewer than are listed is no count.
  const total = isCount(info?.count) && pulses && pulses.length <= info.count ? info.count : null
  const idOf = (p: unknown) => asObject(p)?.id
  const listed = new Set(pulses?.map(idOf))
  const count = total === null ? null : Math.max(0, total - [...own.ids].filter((id) => listed.has(id)).length)
  const hidden = total !== null && pulses!.length < total && own.holding.some((id) => !listed.has(id))
  let room = MAX_NAMES_BYTES
  const names = (count === null ? [] : pulses!)
    .filter((p) => !own.ids.has(idOf(p) as string))
    .slice(0, MAX_NAMES)
    .map((p) => nameOf(asObject(p)?.name))
    .filter((name) => name.trim() && (room -= Buffer.byteLength(JSON.stringify(name)) + 1) >= 0)
  const validation = Array.isArray(body?.validation) ? body.validation.map((v) => asObject(v)?.source) : null
  const falsePositives = Array.isArray(body?.false_positive) ? body.false_positive : null
  return {
    at,
    count,
    ...(!!count && (hidden || own.unsure) && { atMost: true }),
    names,
    falsePositive: !!validation?.includes("false_positive") || !!falsePositives?.length,
    whitelisted: !!validation?.includes("whitelist"),
    flagsKnown: !!validation?.every((source) => typeof source === "string") && falsePositives !== null,
  }
}

// ---- Removing ----

/**
 * Deletes what a purge is about, and all else that the list has by now: it is done when this is,
 * and not in the background. Nor does a hash stay, for nothing here says who left the file. The
 * file is always replaced, for it can have something that isn't in memory: one that is damaged or
 * too large isn't read. Throws when that fails, so that the purge doesn't say it is done.
 */
export async function purgeCounts(own: Own): Promise<void> {
  const { text } = own
  const s = state()
  // Until this is through: should it be cut off, the next page compares everything.
  s.stamp = ""
  const ips = [...s.queue, ...s.entries.keys()]
  let now = gate()
  for (let at = 0; at < ips.length; ) {
    const isUnusable = now.problems.length > 0 // then nothing gets through, which says nothing
    at = slice(s, ips, at, (ip) => !net.isIP(ip) || [ip, ...(s.entries.get(ip)?.names ?? [])].some(text.match) || (!isUnusable && now.pass(ip) === null))
    await new Promise((next) => setImmediate(next))
    const { stamp } = now
    now = gate()
    if (now.stamp !== stamp) at = 0
  }
  // The key was removed meanwhile, and all of this with it. What there is by now is gone through instead.
  if (g.__otxCounts !== s) return purgeCounts(own)
  if (!now.problems.length) s.stamp = now.stamp
  deleteFile(s)
  if (s.entries.size) write(s)
}
function deleteFile(s: State) {
  removeUnfinished(s.file)
  fs.rmSync(s.file, { force: true, recursive: true })
}

/** After the key was removed. */
export function forgetCounts() {
  const s = state()
  clearTimers(s)
  setQueue(s, []) // a request that is on its way must not bring the next one
  g.__otxCounts = undefined
  deleteFile(s)
}

/** After the key was tested or replaced: what waited goes on at once. */
export function resumeCounts() {
  const s = state()
  Object.assign(s, { restMs: 0, failures: 0, limits: 0, down: false, nextAt: Math.min(s.nextAt, Date.now() + GAP_MS) })
  s.later.clear()
  clearTimeout(s.timer)
  s.timer = undefined
  schedule(s)
}
