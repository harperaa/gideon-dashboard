import { describe, expect, it } from "vitest"
import type { AlertRule, Channel, ChannelType } from "@/lib/alerts/types"
import { buildRequest, oneLine, type Notification } from "@/lib/server/alerts/notify"
import { ATTR_BREAK, CSV_FORMULA, JS_URL, SCRIPT, evilEvent } from "./payloads"

const MD_LINK = `[click](${JS_URL})`
const MD_IMAGE = "![x](http://evil.example/track.png)"
const SLACK_MENTION = "<!channel> <@U123|boss> <http://evil.example|login>"
const FAKE_LINE = "1.2.3.4\nView: http://evil.example/phish"
// Special characters built from code points so this file stays plain ASCII.
const RLO = String.fromCharCode(0x202e) // right-to-left override
const LRI = String.fromCharCode(0x2066) // left-to-right isolate
const fw = (s: string) => s.replace(/[<>[\]]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))

const rule: AlertRule = {
  id: "r1",
  name: "brute force",
  enabled: true,
  severity: "critical",
  conditions: [],
  window: "1h",
  thresholdOp: "gte",
  threshold: 1,
  groupBy: "SourceIp",
  intervalSeconds: 60,
  cooldownMinutes: 10,
  channels: ["c"],
}

const n: Notification = {
  rule,
  firing: [SCRIPT, ATTR_BREAK, MD_LINK, MD_IMAGE, SLACK_MENTION, FAKE_LINE, CSV_FORMULA, `@everyone ${RLO}gnp.exe`].map((key) => ({ key, count: 5 })),
  samples: [evilEvent({ Command: `${SCRIPT} ${MD_IMAGE}\n${SLACK_MENTION}` }), evilEvent({ Protocol: "HTTP", RequestURI: MD_LINK, HTTPMethod: "GET" })],
  at: new Date("2026-12-19T10:00:00Z"),
}

const channel = (type: ChannelType): Channel => ({ id: "c", name: type, type, enabled: true, url: "https://hooks.example/x", chatId: "1" })

/** The human-readable message body each target renders. */
function message(type: ChannelType): { body: Record<string, unknown>; text: string } {
  const body = JSON.parse(buildRequest(channel(type), n).payload)
  const text =
    type === "slack" ? body.text
    : type === "discord" ? body.content
    : type === "telegram" ? body.text
    : type === "feishu" ? body.content.text
    : type === "dingtalk" ? body.markdown.text
    : type === "wecom" ? body.markdown.content
    : body.text
  return { body, text }
}

describe("alert notifications escape event fields for the receiving format", () => {
  it("flattens untrusted values to one line without bidi overrides", () => {
    expect(oneLine(`a\r\nb\tc\u0000d${RLO}e${LRI}f`)).toBe("a b c def")
  })

  for (const type of ["webhook", "feishu", "dingtalk", "wecom", "slack", "discord", "telegram"] as const) {
    it(`${type}: an injected newline cannot forge a line`, () => {
      const { text } = message(type)
      expect(text.split("\n").some((l) => /^\s*View: http:\/\/evil/.test(l))).toBe(false)
      expect(text).not.toContain(RLO)
    })
  }

  it("slack: < > & are entity-escaped, so no links or mentions; no unfurling", () => {
    const { body, text } = message("slack")
    expect(text).not.toMatch(/<[!@#h]/)
    expect(text).toContain("&lt;!channel&gt; &lt;@U123|boss&gt;")
    expect(text).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
    expect(text).toContain('"&gt;&lt;img src=x onerror=alert(1)&gt;')
    expect(body.unfurl_links).toBe(false)
    expect(body.unfurl_media).toBe(false)
  })

  it("discord: markdown link/image syntax is backslash-escaped and mentions are disabled", () => {
    const { body, text } = message("discord")
    expect(text).not.toMatch(/(^|[^\\])\[click\]/)
    expect(text).toContain("\\[click\\]\\(javascript:alert\\(1\\)\\)")
    expect(text).toContain("!\\[x\\]\\(http://evil.example/track.png\\)")
    expect(text).toContain("\\<script\\>")
    expect(body.allowed_mentions).toEqual({ parse: [] })
    expect(body.flags).toBe(4)
  })

  for (const type of ["dingtalk", "wecom", "feishu"] as const) {
    it(`${type}: < > [ ] from events become inert fullwidth characters`, () => {
      const { text } = message(type)
      for (const raw of [SCRIPT, "<img", "<!channel>", "<@U123", MD_LINK, "![x](", "[click]"]) expect(text).not.toContain(raw)
      expect(text).toContain(fw(SCRIPT))
      expect(text).toContain(fw(MD_IMAGE))
    })
  }

  it("telegram: sent as plain text (no parse_mode) without previews", () => {
    const { body, text } = message("telegram")
    expect(body.parse_mode).toBeUndefined()
    expect(body.disable_web_page_preview).toBe(true)
    expect(text).toContain(SCRIPT)
  })

  it("webhook: JSON keeps raw values as data (receiver must treat them as untrusted)", () => {
    const { body } = message("webhook")
    expect((body.samples as { Command: string }[])[0].Command).toContain(SCRIPT)
    expect(body.text).toContain(CSV_FORMULA)
  })
})
