import crypto from "node:crypto"
import {
  SEVERITIES,
  THRESHOLD_OPS,
  describeRule,
  fieldLabel,
  windowLabel,
  type AlertRule,
  type Channel,
  type Delivery,
  type GroupCount,
} from "@/lib/alerts/types"
import { linkForm, mapStrings, plainMasks } from "@/lib/mask-ref"
import { isWebRequest } from "@/lib/protocols"
import type { GideonEvent } from "@/lib/types"
import { maskOut } from "@/lib/server/always-mask"
import { st as t } from "@/lib/server/lang"

const PUBLIC_URL = process.env.DASHBOARD_PUBLIC_URL?.replace(/\/$/, "")
const MAX_GROUPS = 15

export interface Notification {
  rule: AlertRule
  firing: GroupCount[]
  samples: GideonEvent[]
  at: Date
  test?: boolean
}

function summary(e: GideonEvent) {
  if (isWebRequest(e)) return `${e.HTTPMethod} ${e.RequestURI}`
  if (e.Command) return `$ ${e.Command}`
  if (e.User || e.Password) return `${e.User} / ${e.Password}`
  return e.Msg
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s)

/**
 * Event fields are attacker-controlled. Before they go into a notification they are
 * flattened to one line (no fake extra lines such as a phishing "View: https://…"),
 * stripped of control and bidi-override characters, and escaped for the target's
 * markup so they cannot add links, images, mentions or formatting.
 */
const isBidiControl = (cp: number) => cp === 0x200e || cp === 0x200f || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)

export function oneLine(s: unknown): string {
  return [...String(s ?? "")]
    .filter((ch) => !isBidiControl(ch.codePointAt(0)!))
    .join("")
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ")
    .trim()
}

type Escape = (s: string) => string
const plain: Escape = (s) => s
// Fullwidth lookalikes for renderers without a reliable escape syntax (DingTalk/WeCom
// markdown, Feishu text): no <tag>, <@mention>, <autolink>, [link](…) or ![image](…).
// U+FF01..U+FF5E are the fullwidth forms of ASCII 0x21..0x7E, offset by 0xFEE0.
const fullwidth: Escape = (s) => s.replace(/[<>[\]]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
export const ESCAPERS: Record<Channel["type"], Escape> = {
  webhook: plain, // JSON: the receiver must treat text/samples as untrusted data
  telegram: plain, // sent without parse_mode, so shown as plain text
  feishu: fullwidth,
  dingtalk: fullwidth,
  wecom: fullwidth,
  // Slack mrkdwn: escaping & < > is the documented way to disable links and mentions.
  slack: (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  // Discord markdown honours backslash escapes; mentions are also disabled per message.
  discord: (s) => s.replace(/[\\*_~\x60|<>[\]()#]/g, "\\$&"), // \x60 = backtick
}

/** The notification with what is always masked masked, and the search that its link opens. */
function masked(n: Notification): Notification & { q?: string } {
  const { rule, firing, samples } = n
  const out = maskOut({ rule, firing, samples })
  const key = rule.groupBy && out.firing[0]?.key
  return { ...n, ...mapStrings(out, plainMasks), ...(key ? { q: linkForm(key) } : {}) }
}

/** Platform-neutral rendering: a title and lines; untrusted values go through `esc`. */
function render(n: Notification & { q?: string }, esc: Escape = plain) {
  const u = (s: unknown, max: number) => esc(clip(oneLine(s), max))
  const { rule } = n
  const sevLabel = SEVERITIES.find((s) => s.value === rule.severity)?.label
  const sev = sevLabel ? t(sevLabel) : rule.severity
  const win = windowLabel(rule.window, t)
  const op = THRESHOLD_OPS.find((o) => o.value === rule.thresholdOp)?.label ?? rule.thresholdOp
  const title = (n.test ? t("[测试] ") : "") + `[Gideon ${sev}] ${rule.name}`
  const lines: string[] = [t("规则：{rule}", { rule: describeRule(rule, t) })]

  if (rule.groupBy) {
    lines.push(
      t("{window}内 {n} 个{field} 触发（阈值 {op} {threshold}）：", {
        window: win,
        n: n.firing.length,
        field: fieldLabel(rule.groupBy, t),
        op,
        threshold: rule.threshold,
      }),
    )
    for (const g of n.firing.slice(0, MAX_GROUPS))
      lines.push(t("• {key}：{count} 次", { key: g.key ? u(g.key, 80) : t("(空)"), count: g.count }))
    if (n.firing.length > MAX_GROUPS) lines.push(t("… 另有 {n} 个", { n: n.firing.length - MAX_GROUPS }))
  } else {
    lines.push(t("{window}内计数 {count}（阈值 {op} {threshold}）", { window: win, count: n.firing[0]?.count ?? 0, op, threshold: rule.threshold }))
  }

  if (n.samples.length) {
    lines.push("", t("示例事件："))
    for (const e of n.samples) {
      lines.push(`• ${u(e.DateTime, 40)} ${u(e.Protocol, 16)} ${e.SourceIp ? u(e.SourceIp, 64) : "-"} ${u(summary(e), 100)}`)
    }
  }

  let link: string | undefined
  if (PUBLIC_URL) {
    const q = n.q ? `?q=${encodeURIComponent(n.q)}&range=24h` : "?range=24h"
    link = `${PUBLIC_URL}/events${q}`
    lines.push("", t("查看：{link}", { link }))
  }
  lines.push(t("时间：{time}", { time: n.at.toISOString() }))
  return { title, lines, text: `${title}\n${lines.join("\n")}`, link }
}

const hmacB64 = (key: string, msg: string) => crypto.createHmac("sha256", key).update(msg).digest("base64")

/** Builds the request for one channel. Returns url/body/headers plus a response checker. */
export function buildRequest(ch: Channel, notification: Notification) {
  const n = masked(notification)
  const r =render(n, ESCAPERS[ch.type] ?? plain)
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  let url = ch.url
  let body: unknown
  // Most robots answer HTTP 200 with an error code in the body.
  let check: (json: unknown) => string | null = () => null

  switch (ch.type) {
    case "webhook": {
      body = {
        title: r.title,
        text: r.text,
        link: r.link,
        test: !!n.test,
        firedAt: n.at.toISOString(),
        rule: {
          id: n.rule.id,
          name: n.rule.name,
          severity: n.rule.severity,
          description: describeRule(n.rule),
          window: n.rule.window,
          thresholdOp: n.rule.thresholdOp,
          threshold: n.rule.threshold,
          groupBy: n.rule.groupBy ?? null,
        },
        groups: n.firing,
        samples: n.samples,
      }
      Object.assign(headers, ch.headers ?? {})
      break
    }
    case "feishu": {
      const b: Record<string, unknown> = { msg_type: "text", content: { text: r.text } }
      if (ch.secret) {
        const ts = Math.floor(Date.now() / 1000)
        b.timestamp = String(ts)
        b.sign = crypto.createHmac("sha256", `${ts}\n${ch.secret}`).update("").digest("base64")
      }
      body = b
      check = (j) => {
        const x = j as { code?: number; StatusCode?: number; msg?: string }
        const code = x.code ?? x.StatusCode ?? 0
        return code === 0 ? null : t("飞书返回 {code}: {msg}", { code: String(code), msg: x.msg ?? "" })
      }
      break
    }
    case "dingtalk": {
      if (ch.secret) {
        const ts = Date.now()
        const sign = encodeURIComponent(hmacB64(ch.secret, `${ts}\n${ch.secret}`))
        url += `${url.includes("?") ? "&" : "?"}timestamp=${ts}&sign=${sign}`
      }
      body = { msgtype: "markdown", markdown: { title: r.title, text: `### ${r.title}\n\n${r.lines.join("\n\n")}` } }
      check = (j) => {
        const x = j as { errcode?: number; errmsg?: string }
        return !x.errcode ? null : t("钉钉返回 {code}: {msg}", { code: String(x.errcode), msg: x.errmsg ?? "" })
      }
      break
    }
    case "wecom": {
      body = { msgtype: "markdown", markdown: { content: `**${r.title}**\n${r.lines.join("\n")}` } }
      check = (j) => {
        const x = j as { errcode?: number; errmsg?: string }
        return !x.errcode ? null : t("企业微信返回 {code}: {msg}", { code: String(x.errcode), msg: x.errmsg ?? "" })
      }
      break
    }
    case "slack":
      body = { text: `*${r.title}*\n${r.lines.join("\n")}`, unfurl_links: false, unfurl_media: false }
      break
    case "discord":
      // No @everyone/@here/role/user pings, and no link previews (flags: SUPPRESS_EMBEDS).
      body = { content: clip(`**${r.title}**\n${r.lines.join("\n")}`, 1990), allowed_mentions: { parse: [] }, flags: 4 }
      break
    case "telegram": {
      body = { chat_id: ch.chatId, text: clip(r.text, 4000), disable_web_page_preview: true }
      check = (j) => {
        const x = j as { ok?: boolean; description?: string }
        return x.ok === false ? `Telegram: ${x.description}` : null
      }
      break
    }
  }

  const payload = JSON.stringify(body)
  if (ch.type === "webhook" && ch.secret) {
    headers["X-Gideon-Signature"] = "sha256=" + crypto.createHmac("sha256", ch.secret).update(payload).digest("hex")
  }
  return { url, payload, headers, check }
}

export async function send(ch: Channel, n: Notification): Promise<Delivery> {
  const base = { channelId: ch.id, channelName: ch.name }
  try {
    const { url, payload, headers, check } = buildRequest(ch, n)
    const res = await fetch(url, { method: "POST", headers, body: payload, signal: AbortSignal.timeout(10_000) })
    const text = await res.text()
    if (!res.ok) return { ...base, ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` }
    let json: unknown = null
    try {
      json = JSON.parse(text)
    } catch {
      // plain-text responses (Slack "ok", Discord 204) are fine
    }
    const err = json ? check(json) : null
    return err ? { ...base, ok: false, error: err } : { ...base, ok: true }
  } catch (e) {
    return { ...base, ok: false, error: (e as Error).message }
  }
}

export function notifyAll(channels: Channel[], n: Notification) {
  return Promise.all(channels.map((c) => send(c, n)))
}
