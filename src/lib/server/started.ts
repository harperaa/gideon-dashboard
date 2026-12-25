import fs from "node:fs/promises"
import { resolveLogFile } from "./events"

// Tells when gideon is back after a restart: once its services listen, it logs
// "Started <n> of <m> service(s)". The log may have no timestamps, so only what was
// written after a known position counts.

export interface Started {
  started: number
  total: number
}

/** More than gideon writes in the minute that a restart is waited for. */
const MAX_BYTES = 16 * 1024 * 1024
const MARK = /^Started (\d+) of (\d+) service\(s\)$/

/** The current end of gideon's log, or null when that can't be told. */
export async function logPosition(): Promise<string | null> {
  try {
    const stat = await fs.stat(await resolveLogFile())
    return stat.isFile() ? `${stat.ino}:${stat.size}` : null
  } catch (e) {
    // gideon creates the file when it starts, so all of it will be new.
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "0:0" : null
  }
}

/** Whether gideon has started since `position`. */
export async function startedSince(position: string): Promise<Started | null> {
  const m = /^(\d{1,20}):(\d{1,15})$/.exec(position)
  if (!m) return null
  let handle: fs.FileHandle | undefined
  try {
    handle = await fs.open(await resolveLogFile(), "r")
    const stat = await handle.stat()
    if (!stat.isFile()) return null
    // Another or a shorter file is one that was begun after the position was taken.
    const from = String(stat.ino) === m[1] && stat.size >= Number(m[2]) ? Number(m[2]) : 0
    if (from >= stat.size) return null
    let found: Started | null = null
    for await (const line of handle.readLines({ start: from, end: from + MAX_BYTES - 1, autoClose: false })) {
      found = parse(line) ?? found
    }
    return found
  } catch {
    return null
  } finally {
    await handle?.close()
  }
}

function parse(line: string): Started | null {
  if (!line.includes('"Started ')) return null
  try {
    // What clients send is inside `event` of other messages, never in `msg`.
    const m = MARK.exec(JSON.parse(line).msg)
    return m && { started: Number(m[1]), total: Number(m[2]) }
  } catch {
    return null
  }
}
