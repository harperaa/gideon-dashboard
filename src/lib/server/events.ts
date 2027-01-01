import { constants, type Stats } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { crc32 } from "node:zlib"
import type { GideonEvent } from "@/lib/types"
import { readCore } from "./config"
import { GIDEON_ROOT, gideonEnv, LOG_FILE_OVERRIDE } from "./paths"
import { demoEvents } from "./demo"
import { ensureKinds } from "./kinds"
import { isPlausible, oldestTime } from "./stats"

const positiveInt = (raw: string | undefined, fallback: number) => {
  const n = Math.floor(Number(raw))
  return n > 0 && Number.isFinite(n) ? n : fallback
}

// The log and its newest rotated file, "<log>.1", are read as one. Both limits are for the two
// together: the live file comes first, and what is left of them goes to the end of the other.

/** Only the tail of the log is kept; gideon log files grow without bound. */
const MAX_BYTES = positiveInt(gideonEnv("LOG_MAX_BYTES"), 64 * 1024 * 1024)
/** Most events kept in memory, whatever their size; the oldest go first. */
const MAX_EVENTS = positiveInt(gideonEnv("LOG_MAX_EVENTS"), 100_000)

const CHUNK = 256 * 1024
/** Bytes before the read position that are compared to tell an append from a rewrite. */
const ANCHOR = 64 * 1024
/** After this time without a look at the files, everything is compared. */
const LONG_AGO_MS = 60_000
const NEWLINE = 0x0a
const OPEN_BRACE = 0x7b
const NO_BYTES = Buffer.alloc(0)

type LogEvents = {
  events: GideonEvent[]
  source: "log" | "demo"
  file: string
  /** From when on all events are loaded, as far as one can tell. Null without events. */
  dataFrom: number | null
}

/** An unfinished line at the end of what was read. */
interface Partial {
  bytes: Buffer
  /** The start of the line is missing (cut by the window, or too long): ignore it up to its newline. */
  skip: boolean
}

/** How much of the limits a file may use. */
interface Room {
  bytes: number
  events: number
}
const ALL: Room = { bytes: MAX_BYTES, events: MAX_EVENTS }

type FileId = Pick<Stats, "dev" | "ino" | "size" | "mtimeMs">
const idFrom = ({ dev, ino, size, mtimeMs }: Stats): FileId => ({ dev, ino, size, mtimeMs })

/** The parsed tail of one log file, extended in place of re-reading it when the file grows. */
interface Tail extends Omit<FileId, "size"> {
  /** Everything from the first offset to the second has been read, and `crc` is its checksum. */
  from: number
  end: number
  crc: number
  /** The last bytes before `end`. */
  anchor: Buffer
  partial: Partial
  /** Events of complete lines in file order, and the offset each line starts at. */
  rows: GideonEvent[]
  offsets: number[]
  /** Event of an unfinished last line that is already valid JSON. */
  last: GideonEvent | null
  /** A limit left out events of this file. */
  cut: boolean
  /** The newest time of those, or, where they were not read, the time of the first event after them. */
  gone: number | null
}

/** What is loaded: replaced by the next, and never changed but for `lookedAt` and `kindSig`. */
interface Loaded {
  file: string
  /** When the files were last looked at, also when nothing was new. Of `performance.now()`: setting the clock doesn't change it. */
  lookedAt: number
  live: Tail | null
  old: Tail | null
  /** The limits that `old` was cut to. */
  oldRoom: Room
  /** The rotated file as it was, also when it is `ignored`: a copy that the live file wasn't emptied after yet. */
  seen: FileId | null
  ignored: boolean
  /** The rotated file could not be read. It is tried again from then on, or once it has changed. */
  retryAt: number | null
  /**
   * What callers get: newest first, and never changed afterwards. A new array means new
   * content, so callers key derived data (session index, sorted lists) on its identity.
   */
  events: GideonEvent[]
  dataFrom: number | null
  kindSig?: string
  maxBytes: number
  maxEvents: number
}

// On globalThis: route handlers and background jobs can be bundled separately, and must
// not each keep a copy of the log.
const g = globalThis as unknown as {
  __eventsCache?: { loaded: Loaded | null; epoch: number; inflight: { epoch: number; result: Promise<LogEvents> } | null; derived?: Map<string, unknown>; onReplaced?: Map<string, () => void> }
}
const cache = (g.__eventsCache ??= { loaded: null, epoch: 0, inflight: null })

/**
 * For data derived from the events that is carried from one array to the next (the thread
 * index). It is emptied whenever a parsed file is let go (rewritten, purged, or rotated out of
 * what is read), so nothing in it keeps old events in memory next to the new ones.
 */
export const derivedFromEvents = (cache.derived ??= new Map<string, unknown>())

/** By name, so that a reload of a module in development replaces its own. */
const onReplaced = (cache.onReplaced ??= new Map<string, () => void>())
/** Calls `fn` when a file that was read is let go: rotated away, or rewritten by a purge on the host. */
export const whenLogReplaced = (name: string, fn: () => void) => void onReplaced.set(name, fn)

function dropLoaded() {
  if (cache.loaded) {
    derivedFromEvents.clear()
    for (const fn of onReplaced.values()) fn()
  }
  cache.loaded = null
}
const demoKinds: { kindSig?: string; events?: GideonEvent[] } = {}

/** Drops the parsed-log cache so the next read goes back to disk (used after a purge). */
export function invalidateEventsCache() {
  dropLoaded()
  derivedFromEvents.clear()
  cache.epoch++ // a read in progress must not bring the old content back
}

export async function resolveLogFile(): Promise<string> {
  if (LOG_FILE_OVERRIDE) return LOG_FILE_OVERRIDE
  const { config } = await readCore()
  const p = config.core.logging.logsPath || "./logs"
  return path.isAbsolute(p) ? p : path.join(/*turbopackIgnore: true*/ GIDEON_ROOT, p)
}

function parseLine(line: Buffer): GideonEvent | null {
  if (line[0] !== OPEN_BRACE) return null
  try {
    const entry = JSON.parse(line.toString("utf8"))
    // Debug-level "Event published" lines repeat the same event; keep one copy.
    const { msg, event } = entry
    return msg === "New Event" && event && typeof event === "object" && !Array.isArray(event) ? (event as GideonEvent) : null
  } catch {
    return null // non-JSON / truncated line
  }
}

interface Scan {
  rows: GideonEvent[]
  offsets: number[]
  partial: Partial
  end: number
  anchor: Buffer
  crc: number
  /** The newest time of the events that were read and left out again. */
  gone: number | null
}

/** The files changed while they were read. Reading them again helps. */
class MovedError extends Error {}

/** The newest time of these, without impossible ones. */
function newest(rows: GideonEvent[], end = rows.length): number | null {
  let max: number | null = null
  for (let i = 0; i < end; i++) {
    const t = Date.parse(rows[i].DateTime)
    if (isPlausible(t) && (max === null || t > max)) max = t
  }
  return max
}
const later = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b))
/** Where a file begins that was not read from its start. More than one event, for a few are written late. */
const headTime = (rows: GideonEvent[]) => newest(rows, Math.min(20, Math.ceil(rows.length / 100)))

/** Parses [from, to) line by line in fixed-size chunks, continuing the unfinished line `partial`. */
async function scan(handle: fs.FileHandle, from: number, to: number, { partial, anchor, crc }: Pick<Tail, "partial" | "anchor" | "crc">, maxEvents: number): Promise<Scan> {
  let gone: number | null = null
  const rows: GideonEvent[] = []
  const offsets: number[] = []
  let { skip } = partial
  let pieces = partial.bytes.length ? [partial.bytes] : []
  let held = partial.bytes.length
  const buf = Buffer.allocUnsafe(Math.max(0, Math.min(CHUNK, to - from)))
  let pos = from
  while (pos < to) {
    const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, to - pos), pos)
    if (!bytesRead) throw new MovedError() // truncated meanwhile
    const chunk = buf.subarray(0, bytesRead)
    crc = crc32(chunk, crc)
    let at = 0
    for (let nl = chunk.indexOf(NEWLINE); nl !== -1; nl = chunk.indexOf(NEWLINE, at)) {
      if (!skip) {
        const rest = chunk.subarray(at, nl)
        const event = parseLine(held ? Buffer.concat([...pieces, rest]) : rest)
        if (event) {
          rows.push(event)
          offsets.push(pos + at - held)
        }
      }
      skip = false
      pieces = []
      held = 0
      at = nl + 1
    }
    if (!skip && at < bytesRead) {
      pieces.push(Buffer.from(chunk.subarray(at))) // a copy: `buf` is reused
      held += bytesRead - at
      if (held > MAX_BYTES) {
        skip = true // longer than the whole window
        pieces = []
        held = 0
      }
    }
    // Copied out of the (possibly large) chunk.
    anchor = Buffer.concat([anchor, chunk.subarray(-ANCHOR)]).subarray(-ANCHOR)
    pos += bytesRead
    if (rows.length >= 2 * maxEvents) {
      gone = later(gone, newest(rows, rows.length - maxEvents))
      rows.splice(0, rows.length - maxEvents)
      offsets.splice(0, offsets.length - maxEvents)
    }
  }
  return { rows, offsets, partial: { bytes: held ? Buffer.concat(pieces) : NO_BYTES, skip }, end: pos, anchor, crc, gone }
}

/** `tail` within `room`: the oldest lines leave at the front. */
function fit(tail: Tail, room: Room): Tail {
  const { rows, offsets, end } = tail
  const last = room.events > 0 && room.bytes > 0 ? tail.last : null
  let evict = Math.max(0, rows.length + (last ? 1 : 0) - Math.max(0, room.events))
  // Same rule as a first read of the last bytes, which drops the line it starts in.
  const start = end - room.bytes
  if (start > 0) while (evict < rows.length && offsets[evict] <= start) evict++
  if (!evict && last === tail.last) return tail
  return { ...tail, last, rows: rows.slice(evict), offsets: offsets.slice(evict), cut: true, gone: later(tail.gone, newest(rows, evict)) }
}

/** Reads what was added to `known`, or without it the end of the file as far as there is room. */
async function readTail(handle: fs.FileHandle, { size, ...id }: FileId, known: Tail | null, room: Room): Promise<Tail> {
  if (known && size === known.end) return fit({ ...known, ...id }, room)
  const from = known ? known.end : room.events > 0 ? Math.max(0, size - Math.max(0, room.bytes)) : size
  const before = known ?? { partial: { bytes: NO_BYTES, skip: from > 0 }, anchor: NO_BYTES, crc: 0 }
  const read = await scan(handle, from, size, before, Math.max(1, room.events))
  const { partial, end, anchor, crc } = read
  const last = partial.bytes.length ? parseLine(partial.bytes) : null
  const cut = known ? known.cut : from > 0
  const gone = later(read.gone, known ? known.gone : cut ? headTime(read.rows) : null)
  const join = <T>(a: T[] | undefined, b: T[]) => (!a?.length ? b : b.length ? a.concat(b) : a)
  return fit(
    { ...id, from: known?.from ?? from, end, crc, anchor, partial, last, rows: join(known?.rows, read.rows), offsets: join(known?.offsets, read.offsets), cut: cut || read.gone !== null, gone },
    room,
  )
}

/** By its number, which a new file can get from one that was deleted. */
const isSameFile = (a: FileId | Tail | null | undefined, b: FileId | null | undefined) => !!a && !!b && a.dev === b.dev && a.ino === b.ino
const isUnchanged = (a: FileId | null, b: FileId | null) => (!a || !b ? !a === !b : isSameFile(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs)
const idOf = (t: Tail | null): FileId | null => t && { dev: t.dev, ino: t.ino, size: t.end, mtimeMs: t.mtimeMs }

async function readExactly(handle: fs.FileHandle, from: number, length: number): Promise<Buffer> {
  const out = Buffer.allocUnsafe(length)
  for (let at = 0; at < length; ) {
    const { bytesRead } = await handle.read(out, at, length - at, from + at)
    if (!bytesRead) throw new MovedError()
    at += bytesRead
  }
  return out
}

/**
 * Whether the file with the same name is the one that `tail` was read from, with nothing but new
 * lines at its end. It can also have been emptied or purged, and have grown again. A purge takes
 * out whole lines, and all that comes after them moves up: when the last event, with its time and
 * its ID, is where it was, nothing before it is gone, unless more than 64 KiB of the same line
 * follow. Without an event, or when the last line is longer than what is kept of the end, all of
 * it is compared. `isLongAgo`: be sure, whatever it takes.
 */
async function isContinued(handle: fs.FileHandle, stat: FileId, tail: Tail, isLongAgo: boolean): Promise<boolean> {
  if (!isSameFile(tail, stat)) return false
  if (stat.size === tail.end) return stat.mtimeMs === tail.mtimeMs
  if (stat.size < tail.end || stat.size - tail.end > MAX_BYTES) return false // or all of the window is new
  // The start of the last line, which has the ID, can be further back than what is kept of the end.
  const isLineLong = tail.end - (tail.offsets.at(-1) ?? tail.from) > ANCHOR || tail.partial.bytes.length > ANCHOR
  if (isLongAgo || isLineLong) return isCopyOf(handle, stat, tail)
  return (await readExactly(handle, tail.end - tail.anchor.length, tail.anchor.length)).equals(tail.anchor)
}

/**
 * Whether a file has at the same place everything that `tail` was read from: a copy, or the same
 * file by another name. All of it is compared by its checksum, so that what a purge took out is
 * never kept. The file's number proves nothing here: a purged file can get that of the live one.
 */
async function isCopyOf(handle: fs.FileHandle, stat: FileId, tail: Tail): Promise<boolean> {
  if (stat.size < tail.end || stat.size - tail.end > MAX_BYTES || tail.end - tail.from > 2 * MAX_BYTES) return false
  let crc = 0
  for (let at = tail.from; at < tail.end; at += CHUNK) crc = crc32(await readExactly(handle, at, Math.min(CHUNK, tail.end - at)), crc)
  return crc === tail.crc
}

/** The lines with an event that end within these first bytes of a file. */
function eventLines(head: Buffer): string[] {
  const out: string[] = []
  for (let at = 0, nl = head.indexOf(NEWLINE); nl !== -1; at = nl + 1, nl = head.indexOf(NEWLINE, at)) {
    const line = head.subarray(at, nl)
    if (parseLine(line)) out.push(line.toString("latin1"))
  }
  return out
}

/**
 * Whether the rotated file is a copy that the live one was not emptied after yet, so that both
 * have the same events. It can still be growing, and a purge can have taken the first lines out
 * of one of the two. Only events tell: what gideon writes at each start is the same in every log.
 */
async function isPendingCopy(live: fs.FileHandle, liveSize: number, old: fs.FileHandle, oldSize: number): Promise<boolean> {
  if (!liveSize || !oldSize) return false
  const liveHead = await readExactly(live, 0, Math.min(liveSize, CHUNK))
  const oldHead = await readExactly(old, 0, Math.min(oldSize, CHUNK))
  const inLive = eventLines(liveHead)
  const inOld = eventLines(oldHead)
  if (!inLive.length || !inOld.length) {
    const length = Math.min(liveHead.length, oldHead.length)
    return oldSize <= liveSize && liveHead.subarray(0, length).equals(oldHead.subarray(0, length))
  }
  if (inLive.includes(inOld[0])) return true
  const at = inOld.indexOf(inLive[0])
  // The same event again and again, with the rotation in between: the end of one file and the start of the next.
  const isRepeated = oldSize <= CHUNK && inOld.slice(at).every((l) => l === inLive[0])
  return at !== -1 && !isRepeated
}

/** Newest first. */
function merge(old: Tail | null, live: Tail | null): GideonEvent[] {
  const lines = (t: Tail | null) => (!t ? [] : t.last ? [...t.rows, t.last] : t.rows)
  // RFC3339 UTC strings sort lexically; tracer workers may write slightly out of order.
  // Reversed first, so events of the same second also end up newest first (the sort is stable).
  // The input is almost sorted already, which makes this a single cheap pass.
  return lines(old).concat(lines(live)).reverse().sort((a, b) => (a.DateTime < b.DateTime ? 1 : a.DateTime > b.DateTime ? -1 : 0))
}

/** Whether both have the very same lines, in the same order. */
function hasSameLines(a: Loaded, old: Tail | null, live: Tail | null): boolean {
  if ([a.old, a.live, old, live].some((t) => t?.last)) return false
  const of = (...tails: (Tail | null)[]) => tails.flatMap((t) => (t?.rows.length ? [t.rows] : []))
  const [was, is] = [of(a.old, a.live), of(old, live)]
  return was.length === is.length && was.every((rows, i) => rows === is[i])
}

/** Nothing before it is known to be complete: a limit left out events up to then, or there were none. */
function startOf(events: GideonEvent[], old: Tail | null, live: Tail | null): number | null {
  const oldest = oldestTime(events)
  if (oldest === null || !(old?.cut || live?.cut)) return oldest
  const isOldEmpty = !old?.rows.length
  return later(oldest, later(old?.gone ?? null, isOldEmpty && live ? (live.gone ?? headTime(live.rows)) : null))
}

/** Null when there is no such regular file. */
async function openLog(file: string, flags: number): Promise<{ handle: fs.FileHandle; stat: FileId } | null> {
  let handle: fs.FileHandle
  try {
    handle = await fs.open(file, flags)
  } catch (e) {
    if (["ENOENT", "ELOOP"].includes((e as NodeJS.ErrnoException).code ?? "")) return null
    throw e
  }
  let isKept = false
  try {
    const stat = await handle.stat() // of the file actually opened
    isKept = stat.isFile()
    return isKept ? { handle, stat: idFrom(stat) } : null
  } finally {
    if (!isKept) await handle.close()
  }
}
const statOf = (file: string) => fs.stat(file).then((s) => (s.isFile() ? idFrom(s) : null), () => null)
const rotatedName = (file: string) => `${file}.1`
/** Not one behind a link, which could be any file. */
const statRotated = (file: string) => fs.lstat(rotatedName(file)).then((s) => (s.isFile() ? idFrom(s) : null), () => null)
/** How long a rotated file that can't be read is left alone. */
const RETRY_OLD_MS = 60_000

/** Reads what is new. `prev` is not kept by the caller: what can't be used again has to be let go first. */
async function readLog(file: string, prev: Loaded | null, epoch: number): Promise<Loaded> {
  const live = await openLog(file, constants.O_RDONLY)
  // After the live one: a copy made in between then shows as such, and not as events that are missing.
  let old: Awaited<ReturnType<typeof openLog>> = null
  /** Whatever is wrong with the rotated file, the live one is shown all the same. */
  let isUnreadable = false
  const orWithoutOld = async <T>(read: Promise<T>): Promise<T | null> => {
    try {
      return await read
    } catch (e) {
      if (!(e as NodeJS.ErrnoException).code) throw e // not of the file system
      isUnreadable = true
      return null
    }
  }
  try {
    old = await orWithoutOld(openLog(rotatedName(file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
    const now = await statOf(file)
    if (live ? !isSameFile(live.stat, now) : now) throw new MovedError() // renamed in between
    const rotated = old && !isSameFile(live?.stat, old.stat) ? old : null
    const seen = old ? old.stat : isUnreadable ? await statRotated(file) : null

    // What was parsed before and is still there, in the same file or in the one it was moved to.
    const isLongAgo = !!prev && performance.now() - prev.lookedAt > LONG_AGO_MS
    const knownLive = live && prev?.live && (await isContinued(live.handle, live.stat, prev.live, isLongAgo)) ? prev.live : null
    let ignored = false
    let knownOld: Tail | null = null
    let oldRoom = ALL
    const compare = async ({ handle, stat }: NonNullable<typeof rotated>) => {
      const isKnown = !!knownLive && prev!.retryAt === null && isSameFile(prev!.seen, stat)
      if (isKnown && prev!.ignored) ignored = true
      else if (live && !(isKnown && isUnchanged(prev!.seen, stat))) ignored = await isPendingCopy(live.handle, live.stat.size, handle, stat.size)
      if (ignored || !prev) return
      if (prev.old && (await isContinued(handle, stat, prev.old, isLongAgo))) [knownOld, oldRoom] = [prev.old, prev.oldRoom]
      else if (!knownLive && prev.live && (await isCopyOf(handle, stat, prev.live))) knownOld = prev.live
    }
    if (rotated) await orWithoutOld(compare(rotated))

    // The rest is let go before anything is parsed, so old and new events are not in memory together.
    const letGo = () => {
      prev = null
      if (cache.epoch === epoch) dropLoaded()
    }
    if (!prev || [prev.live, prev.old].some((t) => t && t !== knownLive && t !== knownOld)) letGo()
    // Also what a new live file leaves no room for.
    if (live && knownOld && !knownLive) {
      const left = fit(knownOld, { bytes: MAX_BYTES - Math.min(live.stat.size, MAX_BYTES), events: MAX_EVENTS })
      if (left !== knownOld) letGo()
      knownOld = left
    }

    const liveTail = live && (await readTail(live.handle, live.stat, knownLive, ALL))
    const room: Room = {
      bytes: MAX_BYTES - Math.min(liveTail?.end ?? 0, MAX_BYTES),
      events: MAX_EVENTS - (liveTail ? liveTail.rows.length + (liveTail.last ? 1 : 0) : 0),
    }
    // It was cut for a longer live file than there is now, so more of it can be shown.
    if (knownOld?.cut && !knownLive && (room.bytes > oldRoom.bytes || room.events > oldRoom.events)) {
      knownOld = null
      letGo()
    }
    const oldTail = rotated && !ignored && !isUnreadable ? await orWithoutOld(readTail(rotated.handle, rotated.stat, knownOld, room)) : null
    if (knownOld && !oldTail) letGo()

    const before = prev as Loaded | null
    const isSame = !!before && hasSameLines(before, oldTail, liveTail)
    const events = isSame ? before.events : merge(oldTail, liveTail)
    return {
      file, lookedAt: performance.now(), live: liveTail, old: oldTail, oldRoom: room, seen, ignored, retryAt: isUnreadable ? Date.now() + RETRY_OLD_MS : null, events,
      dataFrom: startOf(events, oldTail, liveTail),
      kindSig: isSame ? before.kindSig : undefined,
      maxBytes: MAX_BYTES, maxEvents: MAX_EVENTS,
    }
  } finally {
    await live?.handle.close()
    await old?.handle.close()
  }
}

/** A rotation takes a moment in which the files don't fit together. */
const TRIES = 10
const RETRY_MS = 20

async function load(epoch: number): Promise<LogEvents> {
  const file = await resolveLogFile()
  // Read by another file name or with other limits (tests, dev reloads): start over.
  const usable = () => {
    const c = cache.epoch === epoch ? cache.loaded : null
    return c?.file === file && c.maxBytes === MAX_BYTES && c.maxEvents === MAX_EVENTS ? c : null
  }
  for (let i = 1; ; i++) {
    const [stat, rotated] = [await statOf(file), await statRotated(file)]
    if (!stat && !rotated) break
    let loaded = usable()
    const isDue = loaded?.retryAt != null && Date.now() >= loaded.retryAt
    if (!loaded || isDue || !isUnchanged(idOf(loaded.live), stat) || !isUnchanged(loaded.seen, rotated)) {
      loaded = null
      try {
        loaded = await readLog(file, usable(), epoch)
      } catch (e) {
        if (!(e instanceof MovedError) || i === TRIES) throw e
        await sleep(RETRY_MS)
        continue
      }
      if (cache.epoch === epoch) cache.loaded = loaded
    }
    loaded.lookedAt = performance.now()
    await ensureKinds(loaded.events, loaded)
    return { events: loaded.events, source: "log", file, dataFrom: loaded.dataFrom }
  }
  if (cache.epoch === epoch) dropLoaded()
  if (gideonEnv("DEMO") === "false") return { events: [], source: "log", file, dataFrom: null }
  const events = demoEvents()
  if (demoKinds.events !== events) demoKinds.kindSig = undefined
  demoKinds.events = events
  await ensureKinds(events, demoKinds)
  return { events, source: "demo", file, dataFrom: oldestTime(events) }
}

/**
 * Events, newest first. Falls back to generated demo data when no log exists.
 * One load runs at a time: concurrent callers share it, and all get the same array.
 */
export function loadEvents(): Promise<LogEvents> {
  const { epoch, inflight } = cache
  if (inflight?.epoch === epoch) return inflight.result
  // After an invalidation, wait for the outdated read to end rather than parse next to it.
  const result = inflight ? inflight.result.then(() => load(epoch), () => load(epoch)) : load(epoch)
  const mine = { epoch, result }
  cache.inflight = mine
  const done = () => {
    if (cache.inflight === mine) cache.inflight = null
  }
  result.then(done, done)
  return result
}
