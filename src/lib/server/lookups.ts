// What another service knows about addresses and files: a queue and a cache for each service
// (./otx/counts, ./opencti/known). Pages read what is known and never wait for a service: what is
// missing is put in the queue, and looked up in the background, one at a time.
//
// What comes of it is for people to look at. It is added to the answers of a few routes, and
// nothing that scores, judges, alerts or asks a model may use it (tests/otx-separate.test.ts).
import fs from "node:fs"
import { loadEvents } from "./events"
import { LOKI_URL } from "./loki"
import { readFile, removeUnfinished, writePrivate } from "./private-file"
import type { Own } from "./purge-stores"
import { isStopping, onStop } from "./shutdown"
import { SLICE_MS } from "./slices"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** At most 30 requests a minute. */
const GAP_MS = 2000
/** Something is asked for again after this, and an answer without anything valid in it after RETRY_MS. */
export const FRESH_MS = 24 * HOUR
const RETRY_MS = HOUR
const SAVE_MS = 10_000
const SWEEP_GAP_MS = 50
const MAX_ENTRIES = 10_000
const MAX_QUEUE = 1000
/** Larger than MAX_ENTRIES of them. */
const MAX_FILE_BYTES = 32 * 1024 * 1024

/** What came of a request. */
export type Found =
  | { kind: "answer"; status: number; body: Record<string, unknown> | null }
  | { kind: "limited"; retryAfterMs: number | null }
  /** `answered`: with an error about this value alone, so that the next request may well succeed. */
  | { kind: "unavailable"; answered: boolean }
  /** Nothing more is asked until that is solved. */
  | { kind: "rejected" }
  | { kind: "off" }
  /** The value may not be sent. */
  | { kind: "refused" }

export interface Gate {
  /** The service is set up. */
  set: boolean
  /** Why nothing may be sent. */
  problems: string[]
  paused: boolean
  /** Changes with the masking list and with this machine's own addresses. */
  stamp: string
  pass: (value: string) => string | null
}

export interface Service<E extends { at: number }> {
  /** For the log. */
  name: string
  /** Where its state is on globalThis. */
  key: string
  file: () => string
  /** What the entries are called in the file. */
  field: string
  isEntry: (v: unknown) => v is E
  /** The entry has something valid in it. */
  isKnown: (e: E) => boolean
  gate: () => Gate
  lookup: (value: string) => Promise<Found>
  entryOf: (value: string, body: Record<string, unknown> | null, at: number) => E
  /** What of an entry can have a listed value in it. */
  texts: (e: E) => string[]
  /** The longest pause while there is no answer. */
  maxPauseMs?: number
  /** The same while there is a value that wasn't tried yet. */
  maxRestMs?: number
}

interface State<E> {
  file: string
  entries: Map<string, E>
  /** Values to look up, the next one first. */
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
  /** No request before this: what the service asked for, and the rate. */
  nextAt: number
  /** After a request without an answer: when it ended, and how long to wait for the next one. See readyAt. */
  failedAt: number
  restMs: number
  /** Requests in a row that got no answer, and those that were told to wait. */
  failures: number
  limits: number
  down: boolean
}

/** The demo's addresses are never looked up. */
export const isDemo = async () => (LOKI_URL ? "log" : (await loadEvents()).source) === "demo"

export function lookupsOf<E extends { at: number }>(service: Service<E>) {
  const { name, gate } = service
  const maxPauseMs = service.maxPauseMs ?? HOUR
  const maxRestMs = service.maxRestMs ?? maxPauseMs

  // On globalThis, because route handlers can be bundled separately.
  const g = globalThis as unknown as Record<string, State<E> | undefined>
  onStop(() => {
    const s = g[service.key]
    if (s) stop(s)
  })

  function state(): State<E> {
    const file = service.file()
    let s = g[service.key]
    if (s?.file !== file) {
      if (s) clearTimers(s)
      s = g[service.key] = { file, entries: load(file), queue: new Set(), since: new Map(), later: new Map(), stamp: "", busy: false, nextAt: 0, failedAt: 0, restMs: 0, failures: 0, limits: 0, down: false }
    }
    return s
  }

  // ---- The file ----

  /** One that is damaged is started over: everything in it can be looked up again. */
  function load(file: string): Map<string, E> {
    try {
      if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE_BYTES) return new Map()
      const data = JSON.parse(readFile(file) ?? "{}") as Record<string, object | undefined> | null
      return new Map(Object.entries(data?.[service.field] ?? {}).filter((e): e is [string, E] => service.isEntry(e[1])))
    } catch {
      return new Map()
    }
  }

  function write(s: State<E>) {
    clearTimeout(s.saveTimer)
    s.saveTimer = undefined
    writePrivate(s.file, JSON.stringify({ version: 1, [service.field]: Object.fromEntries(s.entries) }))
  }
  function save(s: State<E>) {
    try {
      write(s)
    } catch (e) {
      console.error(`${name}: what was looked up could not be saved:`, (e as NodeJS.ErrnoException).code ?? "error")
    }
  }
  function saveSoon(s: State<E>) {
    s.saveTimer ??= setTimeout(() => save(s), SAVE_MS).unref()
  }
  function clearTimers(s: State<E>) {
    clearTimeout(s.timer)
    clearTimeout(s.saveTimer)
    clearTimeout(s.sweepTimer)
    s.timer = undefined
    s.saveTimer = undefined
  }
  function stop(s: State<E>) {
    const unsaved = s.saveTimer !== undefined
    clearTimers(s)
    setQueue(s, [])
    if (unsaved) save(s)
  }

  /** What waits, and with it what is known of tries: a value that is not in the queue is not in `later` or `since`. */
  function setQueue(s: State<E>, values: string[]) {
    const now = Date.now()
    s.queue = new Set(values)
    s.since = new Map(values.map((value) => [value, s.since.get(value) ?? now]))
    for (const value of s.later.keys()) if (!s.queue.has(value)) s.later.delete(value)
  }
  function leaveQueue(s: State<E>, value: string) {
    for (const all of [s.queue, s.since, s.later]) all.delete(value)
  }

  // ---- Reading ----

  const isDue = (e: E | undefined, now: number) => !e || now - e.at >= (service.isKnown(e) ? FRESH_MS : RETRY_MS)

  /**
   * Drops what may no longer be asked: the masking list or this machine's own addresses changed since
   * the entry was made. No page waits for all of them: `read` and `service.lookup` compare each value
   * themselves, so the rest of a long list is done in the background, a few at a time.
   */
  function sweep(s: State<E>, now: Gate) {
    if (s.stamp === now.stamp) return
    s.stamp = now.stamp
    clearTimeout(s.sweepTimer)
    sweepPart(s, now, [...s.queue, ...s.entries.keys()], 0)
  }
  /** Drops those for which `isOut`, from the one at `from` on and for SLICE_MS. Gives where it got to. */
  function slice(s: State<E>, values: string[], from: number, isOut: (value: string) => boolean): number {
    const end = performance.now() + SLICE_MS
    let at = from
    for (; at < values.length && (at === from || performance.now() < end); at++) {
      if (!isOut(values[at])) continue
      leaveQueue(s, values[at])
      s.entries.delete(values[at])
    }
    return at
  }
  function sweepPart(s: State<E>, now: Gate, values: string[], from: number) {
    const { size } = s.entries
    const to = slice(s, values, from, (value) => now.pass(value) === null)
    const isLast = to >= values.length
    const dropped = s.entries.size < size
    if (dropped && isLast) save(s)
    else if (dropped) saveSoon(s)
    if (isLast) return
    s.sweepTimer = setTimeout(() => {
      const next = gate()
      // While something is wrong with the lists nothing gets through, which says nothing about an entry.
      if (next.stamp === s.stamp && next.set && !next.problems.length) sweepPart(s, next, values, to)
      else s.stamp = "" // the next page starts over
    }, SWEEP_GAP_MS).unref()
  }

  /** What `view` makes of each value that may be asked for, by the value as it was given; undefined while the service is off. */
  function read<V>(values: string[], enqueue: boolean, view: (e: E | undefined, due: boolean, value: string, now: Gate) => V): Record<string, V> | undefined {
    const now = gate()
    if (!now.set || now.problems.length) return undefined
    const s = state()
    sweep(s, now)
    const time = Date.now()
    const out = new Map<string, V>()
    const due: string[] = []
    for (const raw of new Set(values)) {
      const value = now.pass(raw)
      if (value === null) continue
      const entry = s.entries.get(value)
      out.set(raw, view(entry, isDue(entry, time), value, now))
      if (isDue(entry, time)) due.push(value)
    }
    if (enqueue && due.length && !now.paused && !isStopping()) {
      // The page someone looks at goes first.
      setQueue(s, [...new Set([...due, ...s.queue])].slice(0, MAX_QUEUE))
      schedule(s)
    }
    return Object.fromEntries(out)
  }

  /** A page is shown with or without this. */
  async function orNothing<T>(work: () => Promise<T | undefined>): Promise<T | undefined> {
    try {
      return await work()
    } catch (e) {
      console.error(`${name}: reading what was looked up:`, (e as NodeJS.ErrnoException).code ?? "error")
      return undefined
    }
  }

  // ---- Looking up ----

  function schedule(s: State<E>) {
    // Again each time: what was just added can go before what the timer was set for.
    clearTimeout(s.timer)
    s.timer = undefined
    if (s.busy || !s.queue.size || isStopping()) return
    const first = Math.min(...[...s.queue].map((value) => s.later.get(value)?.at ?? 0))
    s.timer = setTimeout(() => {
      s.timer = undefined
      void step(s)
    }, Math.max(0, readyAt(s) - Date.now(), first - Date.now())).unref()
  }

  /** 1, 2, 4 … minutes, up to the longest pause. */
  const backOff = (tries: number) => Math.min(maxPauseMs, MINUTE * 2 ** (tries - 1))

  /**
   * When the next request may be made. The service can be down, or need too long for one value alone.
   * Only another value tells which, so one that wasn't tried yet doesn't have to wait longer than `maxRestMs`.
   */
  function readyAt(s: State<E>): number {
    const isUntried = [...s.queue].some((value) => !s.later.has(value))
    return Math.max(s.nextAt, s.failedAt + (isUntried ? Math.min(s.restMs, maxRestMs) : s.restMs))
  }

  /**
   * The one with the fewest tries, and of those the first: one that never gets an answer can't hold
   * up the others. After a request without an answer it is the one that has waited longest, for new
   * ones that get none either could go before all others again and again.
   */
  function nextOf(s: State<E>, now: number): string | undefined {
    const tries = (value: string) => s.later.get(value)?.tries ?? 0
    const goesFirst = (a: string, b: string) => tries(a) - tries(b) || (s.restMs ? s.since.get(a)! - s.since.get(b)! : 0)
    let next: string | undefined
    for (const value of s.queue) if ((s.later.get(value)?.at ?? 0) <= now && (next === undefined || goesFirst(value, next) < 0)) next = value
    return next
  }

  async function step(s: State<E>) {
    const now = Date.now()
    const value = nextOf(s, now)
    if (value === undefined) return schedule(s)
    s.busy = true
    s.nextAt = now + GAP_MS
    try {
      finish(s, value, await service.lookup(value))
    } catch {
      leaveQueue(s, value) // nothing of it is logged: the reason can have the value in it
    } finally {
      s.busy = false
      schedule(s)
    }
  }

  function finish(s: State<E>, value: string, found: Found) {
    const now = Date.now()
    const { down } = s
    if (found.kind === "off") return setQueue(s, [])
    // Purged or removed while it was on its way.
    if (!s.queue.has(value)) return
    if (found.kind === "rejected") return
    if (found.kind === "limited") {
      s.limits++
      s.nextAt = now + Math.max(GAP_MS, found.retryAfterMs ?? backOff(s.limits))
      return
    }
    if (found.kind === "unavailable") {
      s.down = true
      if (!down) console.warn(`${name}: no answer; the last counts stay`)
      s.failures = found.answered ? 0 : s.failures + 1
      s.failedAt = now
      s.restMs = backOff(Math.max(1, s.failures))
      const tries = (s.later.get(value)?.tries ?? 0) + 1
      s.later.set(value, { tries, at: now + backOff(tries) })
      return
    }
    leaveQueue(s, value)
    if (found.kind === "refused") {
      if (s.entries.delete(value)) save(s)
      return
    }
    if (down) console.warn(`${name}: answers again`)
    Object.assign(s, { restMs: 0, failures: 0, limits: 0, down: false })
    // It may have been listed while it was on its way.
    if (gate().pass(value) === null) return void (s.entries.delete(value) && save(s))
    s.entries.delete(value) // the newest are last
    s.entries.set(value, service.entryOf(value, found.status === 200 ? found.body : null, now))
    for (const oldest of s.entries.keys()) {
      if (s.entries.size <= MAX_ENTRIES) break
      s.entries.delete(oldest)
    }
    saveSoon(s)
  }

  // ---- Removing ----

  function deleteFile(s: State<E>) {
    removeUnfinished(s.file)
    fs.rmSync(s.file, { force: true, recursive: true })
  }

  /**
   * Deletes what a purge is about, and all else that the list has by now: it is done when this is,
   * and not in the background. The file is always replaced, for it can have something that isn't in
   * memory: one that is damaged or too large isn't read. Throws when that fails, so that the purge
   * doesn't say it is done. `isToo`: values that go as well.
   */
  async function purge(own: Own, isToo: (value: string) => boolean): Promise<void> {
    const s = state()
    // Until this is through: should it be cut off, the next page compares everything.
    s.stamp = ""
    const values = [...s.queue, ...s.entries.keys()]
    let now = gate()
    for (let at = 0; at < values.length; ) {
      const isUnusable = now.problems.length > 0 // then nothing gets through, which says nothing
      at = slice(s, values, at, (value) => {
        const e = s.entries.get(value)
        return isToo(value) || [value, ...(e ? service.texts(e) : [])].some(own.text.match) || (!isUnusable && now.pass(value) === null)
      })
      await new Promise((next) => setImmediate(next))
      const { stamp } = now
      now = gate()
      if (now.stamp !== stamp) at = 0
    }
    // The service was removed meanwhile, and all of this with it. What there is by now is gone through instead.
    if (g[service.key] !== s) return purge(own, isToo)
    if (!now.problems.length) s.stamp = now.stamp
    deleteFile(s)
    if (s.entries.size) write(s)
  }

  return {
    read,
    orNothing,
    entryFor: (value: string): E | undefined => state().entries.get(value),
    isWaiting: (value: string) => state().queue.has(value),
    status(): { down: boolean; retryAt: number | null } {
      const s = state()
      const at = readyAt(s)
      return { down: s.down, retryAt: at > Date.now() + GAP_MS ? at : null }
    },

    purge,

    /** After the service was removed. */
    forget() {
      const s = state()
      clearTimers(s)
      setQueue(s, []) // a request that is on its way must not bring the next one
      g[service.key] = undefined
      deleteFile(s)
    },

    /** After the service was tested or set up again: what waited goes on at once. */
    resume() {
      const s = state()
      Object.assign(s, { restMs: 0, failures: 0, limits: 0, down: false, nextAt: Math.min(s.nextAt, Date.now() + GAP_MS) })
      s.later.clear()
      clearTimeout(s.timer)
      s.timer = undefined
      schedule(s)
    },
  }
}
