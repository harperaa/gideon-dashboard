import { newId, type AlertRule, type Channel, type HistoryEntry } from "@/lib/alerts/types"
import { isStopping, writing } from "../shutdown"
import { byLevel, evaluateRule, sampleEvents, type Part } from "./evaluate"
import { notifyAll } from "./notify"
import { appendHistory, readAlertsConfig, readHistory } from "./store"

export interface RuleStatus {
  lastEvalAt?: string
  lastError?: string
  lastFiredAt?: string
  firing?: number
}

const TICK_MS = 15_000

// Kept on globalThis so dev-mode module reloads don't start a second loop.
const g = globalThis as unknown as {
  __alertEngine?: {
    started: boolean
    running: boolean
    lastEval: Map<string, number>
    lastFired: Map<string, number> // `${ruleId}\0${groupKey}` -> ms
    status: Map<string, RuleStatus>
  }
}
const state = (g.__alertEngine ??= {
  started: false,
  running: false,
  lastEval: new Map(),
  lastFired: new Map(),
  status: new Map(),
})

/** Prompt bait has its own, so that its warning doesn't hold back a critical alert. */
const cooldownKey = (ruleId: string, group: string, promptBait = false) => `${ruleId}\0${group}${promptBait ? "\0bait" : ""}`

export function ruleStatuses(): Record<string, RuleStatus> {
  return Object.fromEntries(state.status)
}

/** Exported for the tests. */
export async function runRule(rule: AlertRule, channels: Channel[]) {
  const now = Date.now()
  const ev = await evaluateRule(rule)
  const status: RuleStatus = { ...state.status.get(rule.id), lastEvalAt: new Date(now).toISOString(), lastError: ev.error, firing: ev.firing.length }
  state.status.set(rule.id, status)
  if (ev.error || !ev.firing.length) return

  for (const part of await byLevel(rule, ev.firing)) {
    if (isStopping()) return // the next start evaluates the rule again
    // Together: an alert that was sent but isn't in the history would be sent again after a restart.
    await writing(() => fire(part, status, channels, now))
  }
}

async function fire({ rule, firing, promptBait }: Part, status: RuleStatus, channels: Channel[], now: number) {
  const cooldown = rule.cooldownMinutes * 60_000
  const fresh = firing.filter((f) => now - (state.lastFired.get(cooldownKey(rule.id, f.key, promptBait)) ?? 0) >= cooldown)
  if (!fresh.length) return

  const targets = channels.filter((c) => c.enabled && rule.channels.includes(c.id))
  const samples = await sampleEvents(rule, fresh)
  const at = new Date()
  const deliveries = await notifyAll(targets, { rule, firing: fresh, samples, at })
  for (const f of fresh) state.lastFired.set(cooldownKey(rule.id, f.key, promptBait), now)
  status.lastFiredAt = at.toISOString()

  const entry: HistoryEntry = {
    id: newId(),
    at: at.toISOString(),
    ruleId: rule.id,
    ruleName: rule.name,
    severity: rule.severity,
    ...(promptBait && { promptBait }),
    window: rule.window,
    thresholdOp: rule.thresholdOp,
    threshold: rule.threshold,
    groupBy: rule.groupBy,
    groups: fresh.slice(0, 100),
    deliveries,
  }
  await appendHistory(entry)
  for (const d of deliveries.filter((d) => !d.ok)) console.error(`[alerts] ${rule.name} → ${d.channelName}: ${d.error}`)
}

async function tick() {
  if (state.running || isStopping()) return
  state.running = true
  try {
    const { rules, channels } = await readAlertsConfig()
    const now = Date.now()
    const due = rules.filter((r) => r.enabled && now - (state.lastEval.get(r.id) ?? 0) >= r.intervalSeconds * 1000)
    for (const r of due) state.lastEval.set(r.id, now)
    // Rules are independent; a slow Loki query for one must not delay the rest.
    await Promise.all(
      due.map((r) =>
        runRule(r, channels).catch((e) => {
          state.status.set(r.id, { ...state.status.get(r.id), lastError: (e as Error).message })
        }),
      ),
    )
  } catch (e) {
    console.error("[alerts] tick failed:", (e as Error).message)
  } finally {
    state.running = false
  }
}

export async function startAlertEngine() {
  if (state.started || process.env.ALERTS_DISABLED === "true") return
  state.started = true
  // Rebuild cooldowns from history so a restart doesn't re-send recent alerts.
  try {
    const since = Date.now() - 24 * 3600_000
    for (const h of await readHistory()) {
      const t = Date.parse(h.at)
      if (t < since) break
      for (const grp of h.groups) {
        const k = cooldownKey(h.ruleId, grp.key, h.promptBait)
        if (!state.lastFired.has(k)) state.lastFired.set(k, t)
      }
      const s = state.status.get(h.ruleId) ?? {}
      if (!s.lastFiredAt) state.status.set(h.ruleId, { ...s, lastFiredAt: h.at })
    }
  } catch {
    // no history yet
  }
  setTimeout(tick, 5_000)
  setInterval(tick, TICK_MS)
  console.log("[alerts] engine started")
}
