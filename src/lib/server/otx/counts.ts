// In how many OTX pulses the source addresses are. Pages read what is known and never wait for
// OTX: what is missing is put in a queue, and looked up in the background, one at a time.
//
// The numbers are for people to look at. They are added to the answers of a few routes, and
// nothing that scores, judges, alerts or asks a model may use them (tests/otx-separate.test.ts).
import fs from "node:fs"
import type { OtxStatus, Pulses, PulsesByIp } from "@/lib/otx"
import { clipText } from "@/lib/mask-ref"
import { formsForMasking } from "@/lib/purge/hidden-chars"
import { maskOut } from "../always-mask"
import { loadEvents } from "../events"
import { LOKI_URL } from "../loki"
import { removeUnfinished, writePrivate } from "../private-file"
import type { Own } from "../purge-stores"
import { ownPulses, type OwnPulses } from "../share/ledger"
import { isStopping, onStop } from "../shutdown"
import { gate, hasKey, lookupIp, pageOf, type Gate, type Lookup } from "./client"
import { hiddenInWord, readings } from "./mentions"
import { countsFile, readFile } from "./store"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** At most 30 requests a minute. */
const GAP_MS = 2000
/** A count is asked for again after this, and an answer without a valid one after RETRY_MS. */
const FRESH_MS = 24 * HOUR
const RETRY_MS = HOUR
const SAVE_MS = 10_000
const MAX_ENTRIES = 10_000
const MAX_QUEUE = 1000
const MAX_NAMES = 10
const MAX_NAME_LENGTH = 120
/** How much of a name is looked at: enough to recognise a value that begins in what is shown. */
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
  /** Those of them that got no answer or an error, and when to try again. */
  later: Map<string, { tries: number; at: number }>
  /** What the entries were last compared with: see Gate. */
  stamp: string
  busy: boolean
  timer?: ReturnType<typeof setTimeout>
  saveTimer?: ReturnType<typeof setTimeout>
  /** No request before this. */
  nextAt: number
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
    g.__otxCounts = { file, entries: load(file), queue: new Set(), later: new Map(), stamp: "", busy: false, nextAt: 0, failures: 0, limits: 0, down: false }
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
  s.timer = undefined
  s.saveTimer = undefined
}
function stop(s: State) {
  const unsaved = s.saveTimer !== undefined
  clearTimers(s)
  setQueue(s, [])
  if (unsaved) save(s)
}

/** What waits, and with it what is known of tries: an address that is not in the queue is not in `later`. */
function setQueue(s: State, ips: string[]) {
  s.queue = new Set(ips)
  for (const ip of s.later.keys()) if (!s.queue.has(ip)) s.later.delete(ip)
}
function leaveQueue(s: State, ip: string) {
  s.queue.delete(ip)
  s.later.delete(ip)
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

/** Drops what may no longer be asked: the masking list or this machine's own addresses changed since the entry was made. */
function sweep(s: State, { stamp, pass }: Gate) {
  if (s.stamp === stamp) return
  s.stamp = stamp
  setQueue(s, [...s.queue].filter((ip) => pass(ip) !== null))
  let dropped = false
  for (const ip of s.entries.keys()) if (pass(ip) === null) dropped = s.entries.delete(ip)
  if (dropped) save(s)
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
 * Whether OTX has something against sharing these addresses, by its last valid answer. One without
 * an answer from the last 24 hours, or whose answer can't be read, is "unchecked", and looked up
 * with `enqueue`. `waiting`: how many of them are in the queue.
 */
export function checkedFlags(ips: string[], enqueue: boolean): { flags: Map<string, "clear" | "flagged" | "unchecked">; waiting: number } {
  read(ips, false, enqueue)
  const s = state()
  const now = Date.now()
  const flag = (e: Entry | undefined) => {
    if (!e || now - e.at >= FRESH_MS) return "unchecked"
    if (e.falsePositive || e.whitelisted) return "flagged"
    return e.flagsKnown && e.count !== null ? "clear" : "unchecked"
  }
  return { flags: new Map(ips.map((ip) => [ip, flag(s.entries.get(ip))])), waiting: ips.filter((ip) => s.queue.has(ip)).length }
}

export function queueStatus(): Pick<OtxStatus, "down" | "retryAt"> {
  const { down, nextAt } = state()
  return { down, retryAt: nextAt > Date.now() + GAP_MS ? nextAt : null }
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
  }, Math.max(0, s.nextAt - Date.now(), first - Date.now())).unref()
}

/** 1, 2, 4 … minutes, up to an hour. */
const backOff = (tries: number) => Math.min(HOUR, MINUTE * 2 ** (tries - 1))

async function step(s: State) {
  const now = Date.now()
  const ip = [...s.queue].find((q) => (s.later.get(q)?.at ?? 0) <= now)
  if (ip === undefined) return schedule(s)
  s.busy = true
  s.nextAt = now + GAP_MS
  try {
    finish(s, ip, await lookupIp(ip))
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
    // OTX can be down, or need too long for this address alone. The next request is about
    // another one, so that one address can't hold up the others.
    s.failures = found.answered ? 0 : s.failures + 1
    s.nextAt = now + backOff(Math.max(1, s.failures))
    const tries = (s.later.get(ip)?.tries ?? 0) + 1
    s.queue.delete(ip)
    s.queue.add(ip) // at the end
    s.later.set(ip, { tries, at: now + backOff(tries) })
    return
  }
  leaveQueue(s, ip)
  if (found.kind === "refused") {
    if (s.entries.delete(ip)) save(s)
    return
  }
  if (down) console.warn("otx: answers again")
  Object.assign(s, { failures: 0, limits: 0, down: false })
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
 * With such a character inside a word it isn't kept at all.
 */
function nameOf(name: unknown): string {
  if (typeof name !== "string" || hiddenInWord(name) || readings(name).some(hasKey)) return ""
  const start = (formsForMasking(name)[0]?.text ?? name).slice(0, MAX_RAW_NAME)
  return maskOut(start) === start ? clipText(start, MAX_NAME_LENGTH) : ""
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
  const names = (count === null ? [] : pulses!)
    .filter((p) => !own.ids.has(idOf(p) as string))
    .slice(0, MAX_NAMES)
    .map((p) => nameOf(asObject(p)?.name))
    .filter((name) => name.trim())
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
 * Deletes what a purge is about. A listed address is dropped anyway; a name in a pulse isn't. The
 * file is always replaced, for it can have something that isn't in memory: one that is damaged or
 * too large isn't read. Throws when that fails, so that the purge doesn't say it is done.
 */
export function purgeCounts({ text }: Own) {
  const s = state()
  for (const [ip, { names }] of s.entries) if ([ip, ...names].some(text.match)) s.entries.delete(ip)
  setQueue(s, [...s.queue].filter((ip) => !text.match(ip)))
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
  Object.assign(s, { failures: 0, limits: 0, down: false, nextAt: Math.min(s.nextAt, Date.now() + GAP_MS) })
  s.later.clear()
  clearTimeout(s.timer)
  s.timer = undefined
  schedule(s)
}
