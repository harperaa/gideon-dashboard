import fs from "node:fs/promises"
import path from "node:path"
import type { GideonEvent } from "@/lib/types"
import { readCore } from "./config"
import { GIDEON_ROOT, gideonEnv, LOG_FILE_OVERRIDE } from "./paths"
import { demoEvents } from "./demo"
import { ensureKinds } from "./kinds"

/** Only the tail of the log is parsed; gideon log files grow without bound. */
const MAX_BYTES = Number(gideonEnv("LOG_MAX_BYTES") ?? 64 * 1024 * 1024)

let cache: { file: string; mtimeMs: number; size: number; events: GideonEvent[]; kindSig?: string } | null = null
const demoKinds: { kindSig?: string; events?: GideonEvent[] } = {}

/** Drops the parsed-log cache so the next read goes back to disk (used after a purge). */
export function invalidateEventsCache() {
  cache = null
}

export async function resolveLogFile(): Promise<string> {
  if (LOG_FILE_OVERRIDE) return LOG_FILE_OVERRIDE
  const { config } = await readCore()
  const p = config.core.logging.logsPath || "./logs"
  return path.isAbsolute(p) ? p : path.join(/*turbopackIgnore: true*/ GIDEON_ROOT, p)
}

async function readTail(file: string, size: number): Promise<string> {
  const handle = await fs.open(file, "r")
  try {
    const start = Math.max(0, size - MAX_BYTES)
    const buf = Buffer.alloc(size - start)
    await handle.read(buf, 0, buf.length, start)
    let text = buf.toString("utf8")
    if (start > 0) text = text.slice(text.indexOf("\n") + 1) // drop partial first line
    return text
  } finally {
    await handle.close()
  }
}

function parseLines(text: string): GideonEvent[] {
  const events: GideonEvent[] = []
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue
    try {
      const entry = JSON.parse(line)
      // Debug-level "Event published" lines repeat the same event; keep one copy.
      if (entry.msg !== "New Event" || !entry.event) continue
      events.push(entry.event as GideonEvent)
    } catch {
      // ignore non-JSON / truncated lines
    }
  }
  return events
}

/** Events, newest first. Falls back to generated demo data when no log exists. */
export async function loadEvents(): Promise<{ events: GideonEvent[]; source: "log" | "demo"; file: string }> {
  const file = await resolveLogFile()
  const stat = await fs.stat(file).catch(() => null)
  if (!stat || !stat.isFile()) {
    if (gideonEnv("DEMO") === "false") return { events: [], source: "log", file }
    const events = demoEvents()
    if (demoKinds.events !== events) demoKinds.kindSig = undefined
    demoKinds.events = events
    await ensureKinds(events, demoKinds)
    return { events, source: "demo", file }
  }
  if (cache && cache.file === file && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) {
    await ensureKinds(cache.events, cache)
    return { events: cache.events, source: "log", file }
  }
  // RFC3339 UTC strings sort lexically; tracer workers may write slightly out of order.
  // Reversed first, so events of the same second also end up newest first (the sort is stable).
  const events = parseLines(await readTail(file, stat.size)).reverse().sort((a, b) =>
    a.DateTime < b.DateTime ? 1 : a.DateTime > b.DateTime ? -1 : 0,
  )
  cache = { file, mtimeMs: stat.mtimeMs, size: stat.size, events }
  await ensureKinds(events, cache)
  return { events, source: "log", file }
}
