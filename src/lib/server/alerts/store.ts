import fs from "node:fs/promises"
import path from "node:path"
import { newId, type AlertRule, type AlertsConfig, type Channel, type HistoryEntry } from "@/lib/alerts/types"
import { atomicWrite } from "../config"
import { st } from "@/lib/server/lang"
import { writing } from "@/lib/server/shutdown"

const DIR = process.env.DASHBOARD_DATA_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "data")
const CONFIG_FILE = path.join(/*turbopackIgnore: true*/ DIR, "alerts.json")
export const HISTORY_FILE_NAME = "alert-history.json"
const HISTORY_FILE = path.join(/*turbopackIgnore: true*/ DIR, HISTORY_FILE_NAME)
const HISTORY_MAX = 500

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T
  } catch {
    return fallback
  }
}

function sanitizeRule(r: Partial<AlertRule>): AlertRule {
  const num = (v: unknown, d: number, min: number) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= min ? n : d
  }
  return {
    id: r.id || newId(),
    name: String(r.name ?? "").trim() || st("未命名规则"),
    enabled: r.enabled !== false,
    severity: r.severity ?? "warning",
    conditions: (r.conditions ?? []).filter((c) => c && c.field && c.op),
    window: r.window ?? "5m",
    thresholdOp: r.thresholdOp ?? "gte",
    threshold: num(r.threshold, 1, 0),
    groupBy: r.groupBy || null,
    intervalSeconds: num(r.intervalSeconds, 60, 15),
    cooldownMinutes: num(r.cooldownMinutes, 30, 0),
    channels: r.channels ?? [],
  }
}

function sanitizeChannel(c: Partial<Channel>): Channel {
  if (!c.url || !/^https?:\/\//.test(c.url)) throw new Error(st("渠道「{name}」的 URL 无效", { name: String(c.name ?? "") }))
  return {
    id: c.id || newId(),
    name: String(c.name ?? "").trim() || st("未命名渠道"),
    type: c.type ?? "webhook",
    enabled: c.enabled !== false,
    url: c.url.trim(),
    secret: c.secret?.trim() || undefined,
    chatId: c.chatId?.trim() || undefined,
    headers: c.headers && Object.keys(c.headers).length ? c.headers : undefined,
  }
}

export async function readAlertsConfig(): Promise<AlertsConfig> {
  const c = await readJson<AlertsConfig>(CONFIG_FILE, { rules: [], channels: [] })
  return { rules: c.rules ?? [], channels: c.channels ?? [] }
}

export async function writeAlertsConfig(input: AlertsConfig): Promise<AlertsConfig> {
  const channels = (input.channels ?? []).map(sanitizeChannel)
  const ids = new Set(channels.map((c) => c.id))
  const rules = (input.rules ?? []).map((r) => {
    const rule = sanitizeRule(r)
    rule.channels = rule.channels.filter((id) => ids.has(id)) // drop deleted channels
    return rule
  })
  const config = { rules, channels }
  await atomicWrite(CONFIG_FILE, JSON.stringify(config, null, 2))
  return config
}

// History writes are serialized so concurrent rule firings don't drop entries.
let historyLock: Promise<unknown> = Promise.resolve()

export function readHistory(): Promise<HistoryEntry[]> {
  return readJson<HistoryEntry[]>(HISTORY_FILE, [])
}

/**
 * Replaces the history with `fn(current)` under the same lock as appendHistory,
 * so a purge cannot race a rule firing. Returns whatever `fn` reports.
 */
export function rewriteHistory<R>(fn: (list: HistoryEntry[]) => { list: HistoryEntry[] | null; result: R }): Promise<R> {
  const run = writing(() =>
    historyLock.then(async () => {
      const { list, result } = fn(await readHistory())
      if (list) await atomicWrite(HISTORY_FILE, JSON.stringify(list))
      return result
    }),
  )
  historyLock = run.catch(() => {})
  return run
}

export function appendHistory(entry: HistoryEntry) {
  const run = writing(() =>
    historyLock.then(async () => {
      const list = await readHistory()
      list.unshift(entry)
      await atomicWrite(HISTORY_FILE, JSON.stringify(list.slice(0, HISTORY_MAX)))
    }),
  )
  historyLock = run.catch(() => {})
  return run
}
