import fs from "node:fs/promises"
import path from "node:path"
import type { GideonEvent } from "@/lib/types"
import { readCore } from "./config"
import { GIDEON_ROOT, gideonEnv, LOG_FILE_OVERRIDE } from "./paths"
import { demoEvents } from "./demo"
import { ensureKinds } from "./kinds"

const positiveInt = (raw: string | undefined, fallback: number) => {
  const n = Math.floor(Number(raw))
  return n > 0 && Number.isFinite(n) ? n : fallback
}

/** Only the tail of the log is kept; gideon log files grow without bound. */
const MAX_BYTES = positiveInt(gideonEnv("LOG_MAX_BYTES"), 64 * 1024 * 1024)
/** Most events kept in memory, whatever their size; the oldest go first. */
const MAX_EVENTS = positiveInt(gideonEnv("LOG_MAX_EVENTS"), 100_000)

const CHUNK = 256 * 1024
/** Bytes before the read position that are compared to tell an append from a rewrite. */
const ANCHOR = 256
const NEWLINE = 0x0a
const OPEN_BRACE = 0x7b
const NO_BYTES = Buffer.alloc(0)

type LogEvents = { events: GideonEvent[]; source: "log" | "demo"; file: string }

/** An unfinished line at the end of what was read. */
interface Partial {
  bytes: Buffer
  /** The start of the line is missing (cut by the window, or too long): ignore it up to its newline. */
  skip: boolean
}

/** The parsed tail of one log file, extended in place of re-reading it when the file grows. */
interface Tail {
  file: string
  dev: number
  ino: number
  mtimeMs: number
  /** Everything before this offset has been read. */
  end: number
  /** The last bytes before `end`. */
  anchor: Buffer
  partial: Partial
  /** Events of complete lines in file order, and the offset each line starts at. */
  rows: GideonEvent[]
  offsets: number[]
  /** Event of an unfinished last line that is already valid JSON. */
  last: GideonEvent | null
  /**
   * What callers get: newest first, and never changed afterwards. A new array means new
   * content, so callers key derived data (session index, sorted lists) on its identity.
   */
  events: GideonEvent[]
  kindSig?: string
  maxBytes: number
  maxEvents: number
}

// On globalThis: route handlers and background jobs can be bundled separately, and must
// not each keep a copy of the log.
const g = globalThis as unknown as {
  __eventsCache?: { tail: Tail | null; epoch: number; inflight: { epoch: number; result: Promise<LogEvents> } | null; derived?: Map<string, unknown>; onReplaced?: Map<string, () => void> }
}
const cache = (g.__eventsCache ??= { tail: null, epoch: 0, inflight: null })

/**
 * For data derived from the events that is carried from one array to the next (the thread
 * index). It is emptied whenever the parsed log is let go (rotation, rewrite, purge), so
 * nothing in it keeps old events in memory next to the new ones.
 */
export const derivedFromEvents = (cache.derived ??= new Map<string, unknown>())

/** By name, so that a reload of a module in development replaces its own. */
const onReplaced = (cache.onReplaced ??= new Map<string, () => void>())
/** Calls `fn` when the log is not the one read before: rotated, or rewritten by a purge on the host. */
export const whenLogReplaced = (name: string, fn: () => void) => void onReplaced.set(name, fn)

function dropTail() {
  if (cache.tail) {
    derivedFromEvents.clear()
    for (const fn of onReplaced.values()) fn()
  }
  cache.tail = null
}
const demoKinds: { kindSig?: string; events?: GideonEvent[] } = {}

/** Drops the parsed-log cache so the next read goes back to disk (used after a purge). */
export function invalidateEventsCache() {
  dropTail()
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
}

/** Parses [from, to) line by line in fixed-size chunks, continuing the unfinished line `partial`. */
async function scan(handle: fs.FileHandle, from: number, to: number, partial: Partial, anchor: Buffer): Promise<Scan> {
  const rows: GideonEvent[] = []
  const offsets: number[] = []
  let { skip } = partial
  let pieces = partial.bytes.length ? [partial.bytes] : []
  let held = partial.bytes.length
  const buf = Buffer.allocUnsafe(Math.max(0, Math.min(CHUNK, to - from)))
  let pos = from
  while (pos < to) {
    const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, to - pos), pos)
    if (!bytesRead) break // truncated meanwhile
    const chunk = buf.subarray(0, bytesRead)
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
    if (rows.length >= 2 * MAX_EVENTS) {
      rows.splice(0, rows.length - MAX_EVENTS)
      offsets.splice(0, offsets.length - MAX_EVENTS)
    }
  }
  return { rows, offsets, partial: { bytes: held ? Buffer.concat(pieces) : NO_BYTES, skip }, end: pos, anchor }
}

/** The tail after reading further: old lines leave the window at the front as new ones arrive. */
function extend(prev: Tail | null, read: Scan, stat: { dev: number; ino: number; mtimeMs: number }, file: string): Tail {
  const total = (prev?.rows.length ?? 0) + read.rows.length
  const rowAt = (i: number) => (prev && i < prev.rows.length ? prev.offsets[i] : read.offsets[i - (prev?.rows.length ?? 0)])
  const last = read.partial.bytes.length ? parseLine(read.partial.bytes) : null
  // Same rule as a first read of the last MAX_BYTES, which drops the line it starts in.
  const start = read.end - MAX_BYTES
  let evict = Math.max(0, total + (last ? 1 : 0) - MAX_EVENTS)
  if (start > 0) while (evict < total && rowAt(evict) <= start) evict++

  const base = { file, dev: stat.dev, ino: stat.ino, mtimeMs: stat.mtimeMs, end: read.end, anchor: read.anchor, partial: read.partial, last, maxBytes: MAX_BYTES, maxEvents: MAX_EVENTS }
  if (prev && !read.rows.length && !evict && !last && !prev.last) {
    return { ...base, rows: prev.rows, offsets: prev.offsets, events: prev.events, kindSig: prev.kindSig }
  }
  const join = <T>(a: T[], b: T[]) => (evict < a.length ? a.slice(evict).concat(b) : b.slice(evict - a.length))
  const rows = join(prev?.rows ?? [], read.rows)
  const offsets = join(prev?.offsets ?? [], read.offsets)
  // RFC3339 UTC strings sort lexically; tracer workers may write slightly out of order.
  // Reversed first, so events of the same second also end up newest first (the sort is stable).
  // The input is almost sorted already, which makes this a single cheap pass.
  const events = (last ? [...rows, last] : rows.slice()).reverse().sort((a, b) =>
    a.DateTime < b.DateTime ? 1 : a.DateTime > b.DateTime ? -1 : 0,
  )
  return { ...base, rows, offsets, events }
}

/** Reads only what was appended to `prev`, or null when the file is not a continuation of it. */
async function readAppended(handle: fs.FileHandle, prev: Tail, size: number): Promise<Scan | null> {
  const known = prev.anchor.length
  if (size - prev.end > MAX_BYTES) return null // all of the window is new
  const check = Buffer.alloc(known)
  const { bytesRead } = await handle.read(check, 0, known, prev.end - known)
  if (bytesRead !== known || !check.equals(prev.anchor)) return null
  return scan(handle, prev.end, size, prev.partial, prev.anchor)
}

async function readLog(file: string, prev: Tail | null, epoch: number): Promise<Tail> {
  const handle = await fs.open(file, "r")
  try {
    const stat = await handle.stat() // of the file actually opened
    if (prev && prev.dev === stat.dev && prev.ino === stat.ino && stat.size > prev.end) {
      const read = await readAppended(handle, prev, stat.size)
      if (read) return extend(prev, read, stat, file)
    }
    // Rotated, truncated or rewritten (or the first read). The old events are let go before
    // the new ones are parsed, so the two are not in memory together.
    prev = null
    if (cache.epoch === epoch) dropTail()
    const start = Math.max(0, stat.size - MAX_BYTES)
    return extend(null, await scan(handle, start, stat.size, { bytes: NO_BYTES, skip: start > 0 }, NO_BYTES), stat, file)
  } finally {
    await handle.close()
  }
}

async function load(epoch: number): Promise<LogEvents> {
  const file = await resolveLogFile()
  const stat = await fs.stat(file).catch(() => null)
  if (!stat || !stat.isFile()) {
    if (cache.epoch === epoch) dropTail()
    if (gideonEnv("DEMO") === "false") return { events: [], source: "log", file }
    const events = demoEvents()
    if (demoKinds.events !== events) demoKinds.kindSig = undefined
    demoKinds.events = events
    await ensureKinds(events, demoKinds)
    return { events, source: "demo", file }
  }
  // Read by another file name or with other limits (tests, dev reloads): start over.
  const usable = cache.epoch === epoch && cache.tail?.file === file && cache.tail.maxBytes === MAX_BYTES && cache.tail.maxEvents === MAX_EVENTS
  let tail = usable ? cache.tail : null
  if (!tail || tail.dev !== stat.dev || tail.ino !== stat.ino || tail.mtimeMs !== stat.mtimeMs || tail.end !== stat.size) {
    tail = await readLog(file, tail, epoch)
    if (cache.epoch === epoch) cache.tail = tail
  }
  await ensureKinds(tail.events, tail)
  return { events: tail.events, source: "log", file }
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
