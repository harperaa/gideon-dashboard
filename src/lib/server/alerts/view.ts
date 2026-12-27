import type { AlertRule, AlertsConfig, Channel } from "@/lib/alerts/types"
import { LOCKED } from "@/lib/mask"
import { st } from "@/lib/server/lang"
import { errorText, LOCKED_VALUE, lockedUrl, maskValue, StaleMask, unmaskTree } from "@/lib/server/mask"
import { ruleStatuses } from "./engine"

// Alert rules and channels as the browser gets them. Whoever has a channel's URL can post
// to it, so the URL is a secret like the signing key and the headers: it is never shown,
// and put back from alerts.json by the channel's ID.

const maskRule = (rule: AlertRule): AlertRule => ({
  ...rule,
  name: maskValue(rule.name, "text"),
  conditions: rule.conditions.map((c) => ({
    ...c,
    value: typeof c.value === "string" ? maskValue(c.value, c.field === "User" || c.field === "Password" ? "user" : "text") : c.value,
  })),
})

const maskChannel = (ch: Channel): Channel => ({
  ...ch,
  name: maskValue(ch.name, "text"),
  url: lockedUrl(ch.url),
  secret: ch.secret && LOCKED_VALUE,
  chatId: ch.chatId && maskValue(ch.chatId, "user"),
  headers: ch.headers && Object.fromEntries(Object.keys(ch.headers).map((name) => [name, LOCKED_VALUE])),
})

export function alertsView(config: AlertsConfig) {
  const status = Object.fromEntries(
    Object.entries(ruleStatuses()).map(([id, s]) => [id, { ...s, ...(s.lastError && { lastError: errorText(s.lastError) }) }]),
  )
  return { rules: config.rules.map(maskRule), channels: config.channels.map(maskChannel), status }
}

/** A submitted channel with its real values. The secret ones are collected in `used`, too. */
export function unmaskChannel(input: Channel, stored: Channel[], used: Map<string, string>): Channel {
  const { url, secret, headers, ...rest } = input
  const old = stored.find((c) => c.id === input.id)
  const isLocked = (v: unknown): v is string => typeof v === "string" && v.includes(LOCKED)
  const restore = (value: string, mask: string, kept: string | undefined) => {
    if (!kept || value !== mask) throw new StaleMask()
    return kept
  }
  const out: Channel = { ...unmaskTree(rest, used), url: isLocked(url) ? restore(url, lockedUrl(old?.url ?? ""), old?.url) : unmaskTree(url, used) }
  if (secret !== undefined) out.secret = isLocked(secret) ? restore(secret, LOCKED_VALUE, old?.secret) : unmaskTree(secret, used)
  if (headers) {
    // Otherwise a changed URL would get the headers of the old one.
    if (out.url !== old?.url && Object.values(headers).some(isLocked)) throw new Error(st("更改 URL 后请重新输入请求头的值"))
    out.headers = Object.fromEntries(
      Object.entries(headers).map(([name, v]) => [name, isLocked(v) ? restore(v, LOCKED_VALUE, old?.headers?.[name]) : unmaskTree(v, used)]),
    )
  }
  if (out.url) used.set(out.url, "••••")
  for (const v of [out.secret, ...Object.values(out.headers ?? {})]) if (v) used.set(v, "••••")
  return out
}

export function unmaskAlerts(input: AlertsConfig, stored: AlertsConfig, used: Map<string, string>): AlertsConfig {
  return {
    rules: unmaskTree(input.rules ?? [], used),
    channels: (input.channels ?? []).map((c) => unmaskChannel(c, stored.channels, used)),
  }
}

/** Events a rule matched, without the values that are masked in the rule itself. */
export function hideUsed<T>(events: T, used: Map<string, string>): T {
  const real = new Map([...used].flatMap(([value, mask]) => [[value, mask] as const, [value.replace(/\\+\./g, "."), mask] as const]))
  const hide = (text: string) => {
    let out = text
    for (const [value, mask] of real) if (value.length > 3) out = out.split(value).join(mask)
    return out
  }
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return hide(v)
    if (Array.isArray(v)) return v.map(walk)
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v
  }
  return walk(events) as T
}
