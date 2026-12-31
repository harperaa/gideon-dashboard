// What a purge would delete from gideon's log and its rotated files. The count on the button
// and the preview both come from here, and it decides by the same `lineEvent` and matcher as
// the rewrite on the host (lib/purge/core).
//
// A log can be large and grows all the time, so each file is read once and then only what was
// appended to it. Only what matched is kept.
import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { artifactOf } from "@/lib/artifacts"
import { isAnnotation } from "@/lib/analysis"
import {
  distinct, identKey, isBeingWritten, isMoving, lineEvent, lineReader, listLogFiles, LogMovedError, sameFiles, withoutCopies, type Ident, type ListedFile, type LogFile, type Matcher,
} from "@/lib/purge/core"
import { sessionIdOf } from "@/lib/threads/types"
import type { GideonEvent } from "@/lib/types"
import { GAP_MINUTES } from "./threads"

const GAP_MS = GAP_MINUTES * 60_000
/** The `ID` of these is that of a whole connection; others have a new one for each request. */
const CONNECTIONS = /^(?:SSH|TELNET|FTP|TCP)/i
const NEWLINE = 0x0a
/** Bytes before the read position that are compared to tell an append from a rewrite. */
const ANCHOR = 256

/** Records that matched the same identifiers. */
type Groups = Map<string, { idents: Ident[]; n: number }>

class Found {
  events: Groups = new Map()
  /** By session and by file hash: all that their events matched. */
  sessions = new Map<string, Ident[]>()
  files = new Map<string, Ident[]>()
  /** The last request of each client to a service without connections, to tell sessions by time. */
  private lanes = new Map<string, { n: number; at: number }>()

  add(e: GideonEvent, idents: Ident[]) {
    const key = idents.map(identKey).sort().join("\u0001")
    const group = this.events.get(key)
    if (group) group.n++
    else this.events.set(key, { idents, n: 1 })
    if (isAnnotation(e)) return
    join(this.sessions, this.sessionOf(e), idents)
    const sha = artifactOf(e)?.sha256
    if (sha) join(this.files, sha, idents)
  }

  private sessionOf(e: GideonEvent): string {
    const id = sessionIdOf(e) || (CONNECTIONS.test(e.Protocol ?? "") && e.ID)
    if (id) return `id\0${id}`
    const name = `${e.SourceIp}\0${e.Protocol}\0${e.Description}`
    const at = Date.parse(e.DateTime) || 0
    const lane = this.lanes.get(name) ?? { n: 0, at }
    if (at - lane.at > GAP_MS) lane.n++
    lane.at = Math.max(lane.at, at)
    this.lanes.set(name, lane)
    return `time\0${name}\0${lane.n}`
  }
}
const join = (map: Map<string, Ident[]>, key: string, idents: Ident[]) => void map.set(key, distinct([...(map.get(key) ?? []), ...idents]))

interface Scan {
  size: number
  mtimeMs: number
  /** Everything before this offset is in `found`; what follows is a line without its end. */
  end: number
  anchor: Buffer
  found: Found
  /** The match of that last line, if it is complete but for its end. */
  last: Found | null
}

/** By device and inode: a file that was only renamed by the rotation is not read again. */
let scans = new Map<string, Scan>()
let scannedFor: Matcher | null = null

function look(line: string, matcher: Matcher, found: Found) {
  const e = lineEvent(line)
  if (!e) return
  const idents = matcher.identify(e)
  if (idents.length) found.add(e as unknown as GideonEvent, idents)
}

async function continues(file: string, scan: Scan): Promise<boolean> {
  const handle = await fs.open(file, "r")
  try {
    const known = scan.anchor.length
    const check = Buffer.alloc(known)
    const { bytesRead } = await handle.read(check, 0, known, scan.end - known)
    return bytesRead === known && check.equals(scan.anchor)
  } finally {
    await handle.close()
  }
}

async function scanFile(f: LogFile, matcher: Matcher, before: Scan | undefined): Promise<Scan> {
  const stat = await fs.stat(f.path)
  if (before && before.size === stat.size && before.mtimeMs === stat.mtimeMs) return before
  const at: Pick<Scan, "size" | "mtimeMs" | "last"> = { size: stat.size, mtimeMs: stat.mtimeMs, last: null }
  if (f.gzip) {
    const found = new Found()
    for await (const line of lineReader(f.path, true)) look(line.toString("utf8"), matcher, found)
    return { ...at, end: 0, anchor: Buffer.alloc(0), found }
  }
  const known = before && stat.size > before.size && (await continues(f.path, before)) ? before : null
  const scan: Scan = { ...at, end: known?.end ?? 0, anchor: known?.anchor ?? Buffer.alloc(0), found: known?.found ?? new Found() }
  let held: Buffer[] = []
  if (stat.size > scan.end) {
    for await (const chunk of createReadStream(f.path, { start: scan.end, end: stat.size - 1 }) as AsyncIterable<Buffer>) {
      let from = 0
      for (let nl = chunk.indexOf(NEWLINE); nl !== -1; nl = chunk.indexOf(NEWLINE, from)) {
        const line = Buffer.concat([...held, chunk.subarray(from, nl + 1)])
        look(line.toString("utf8"), matcher, scan.found)
        scan.end += line.length
        scan.anchor = Buffer.from(line.length >= ANCHOR ? line.subarray(-ANCHOR) : Buffer.concat([scan.anchor, line]).subarray(-ANCHOR))
        held = []
        from = nl + 1
      }
      if (from < chunk.length) held.push(chunk.subarray(from))
    }
  }
  if (held.length) look(Buffer.concat(held).toString("utf8"), matcher, (scan.last = new Found()))
  return scan
}

export interface LogMatches {
  events: { idents: Ident[]; n: number }[]
  /** One entry each: what the events of a session, or with a captured file, matched. */
  sessions: Ident[][]
  files: Ident[][]
  /** Log files that were read, and that could not be (links, other compression). */
  read: number
  skipped: number
  /** Compressed files that aren't finished yet: what is in them isn't known. */
  unfinished: number
}

/** How often to look again when the log is rotated meanwhile, and after how long. */
const TRIES = 5
const RETRY_MS = 200

/** One at a time (see ./purge-stores): it carries on from what the last one read. */
export async function scanLogs(logFile: string, matcher: Matcher): Promise<LogMatches> {
  if (scannedFor !== matcher) scans.clear()
  scannedFor = matcher
  const list = async () => withoutCopies(await listLogFiles(logFile))
  for (let i = 1; ; i++) {
    try {
      const files = await list()
      const result = await scanAll(files, matcher)
      // Files that were rotated meanwhile can be missing from it, or be in it twice.
      if (i === TRIES || sameFiles(files, await list())) return result
    } catch (e) {
      if (i === TRIES || !isMoving(e)) throw e
    }
    await sleep(RETRY_MS)
  }
}

async function scanAll(files: ListedFile[], matcher: Matcher): Promise<LogMatches> {
  const next: typeof scans = new Map()
  const all: Found[] = []
  let skipped = 0
  let unfinished = 0
  for (const f of files) {
    if (f.skip) {
      skipped++
      continue
    }
    const { dev, ino } = await fs.stat(f.path)
    const key = `${dev}:${ino}`
    const before = scans.get(key)
    scans.delete(key) // it is changed in place, so of no use should this fail
    let scan: Scan
    try {
      scan = await scanFile(f, matcher, before)
    } catch (e) {
      // It is made from a file that is still there, and counted once it is finished.
      if (!isBeingWritten(e, f)) throw e
      unfinished++
      continue
    }
    const now = await fs.stat(f.path)
    if (now.dev !== dev || now.ino !== ino || now.size < scan.size) throw new LogMovedError(f.path)
    scans.set(key, scan)
    next.set(key, scan)
    all.push(scan.found, ...(scan.last ? [scan.last] : []))
  }
  scans = next
  // A session or a file can be in more than one log file.
  const merged = (of: (f: Found) => Map<string, Ident[]>) => {
    const out = new Map<string, Ident[]>()
    for (const f of all) for (const [k, idents] of of(f)) join(out, k, idents)
    return [...out.values()]
  }
  return { events: all.flatMap((f) => [...f.events.values()]), sessions: merged((f) => f.sessions), files: merged((f) => f.files), read: next.size, skipped, unfinished }
}
