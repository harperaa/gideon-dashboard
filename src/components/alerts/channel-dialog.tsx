"use client"

import { useState } from "react"
import { SendIcon } from "lucide-react"
import { toast } from "sonner"
import { Field, LinesField, SwitchField, TextField } from "@/components/form-fields"
import { SimpleSelect } from "@/components/simple-select"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { CHANNEL_TYPES, type Channel, type ChannelType, type Delivery } from "@/lib/alerts/types"
import { api } from "@/lib/fetcher"
import { isMasked, shown } from "@/lib/mask"
import { useT } from "@/components/i18n"

const HINTS: Record<ChannelType, { url: string; secret?: string; secretHint?: string }> = {
  webhook: {
    url: "https://example.com/hooks/gideon",
    secret: "签名密钥（可选）",
    secretHint: "设置后请求头带 X-Gideon-Signature: sha256=<HMAC-SHA256(body)>",
  },
  feishu: { url: "https://open.feishu.cn/open-apis/bot/v2/hook/…", secret: "签名校验密钥（可选）", secretHint: "机器人安全设置中的「签名校验」" },
  dingtalk: { url: "https://oapi.dingtalk.com/robot/send?access_token=…", secret: "加签密钥（可选）", secretHint: "以 SEC 开头；若使用「自定义关键词」请包含 Gideon" },
  wecom: { url: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…" },
  slack: { url: "https://hooks.slack.com/services/…" },
  discord: { url: "https://discord.com/api/webhooks/…" },
  telegram: { url: "https://api.telegram.org/bot<TOKEN>/sendMessage" },
}

export function blankChannel(): Channel {
  return { id: "", name: "", type: "feishu", enabled: true, url: "" }
}

function headersToLines(h?: Record<string, string>) {
  return h ? Object.entries(h).map(([k, v]) => `${k}: ${v}`) : undefined
}
function linesToHeaders(lines?: string[]) {
  const out: Record<string, string> = {}
  for (const l of lines ?? []) {
    const i = l.indexOf(":")
    if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1).trim()
  }
  return Object.keys(out).length ? out : undefined
}

export function ChannelDialog({
  initial,
  onClose,
  onSave,
}: {
  initial: Channel | null
  onClose: () => void
  onSave: (c: Channel) => Promise<void>
}) {
  return (
    <Dialog open={!!initial} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        {initial && <ChannelForm key={initial.id || "new"} initial={initial} onClose={onClose} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  )
}

function ChannelForm({ initial, onClose, onSave }: { initial: Channel; onClose: () => void; onSave: (c: Channel) => Promise<void> }) {
  const t = useT()
  const [ch, setCh] = useState<Channel>(initial)
  const [busy, setBusy] = useState<"test" | "save" | null>(null)
  // Header editing keeps raw lines so a half-typed "Key:" isn't dropped mid-edit.
  const [headerLines, setHeaderLines] = useState<string[] | undefined>(headersToLines(initial.headers))
  const set = <K extends keyof Channel>(k: K, v: Channel[K]) => setCh((c) => ({ ...c, [k]: v }))
  const hint = HINTS[ch.type]
  const urlOk = isMasked(ch.url) || /^https?:\/\/\S+$/.test(ch.url)
  const final = (): Channel => ({ ...ch, headers: ch.type === "webhook" ? linesToHeaders(headerLines) : undefined })

  const test = async () => {
    setBusy("test")
    try {
      const r = await api<Delivery>("/api/alerts/test-channel", { method: "POST", body: JSON.stringify(final()), timeoutMs: 45_000 })
      if (r.ok) toast.success(t("测试消息已发送"))
      else toast.error(t("发送失败"), { description: shown(r.error ?? "") })
    } catch (e) {
      toast.error(t("发送失败"), { description: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t(initial.id ? "编辑通知渠道" : "新建通知渠道")}</DialogTitle>
        <DialogDescription>{t("告警触发时向该 Webhook 推送消息")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <div className="grid gap-4 md:grid-cols-2">
          <TextField label={t("名称")} value={ch.name} onChange={(v) => set("name", v ?? "")} placeholder={t("例如：安全值班群")} />
          <Field label={t("类型")}>
            {() => <SimpleSelect value={ch.type} onChange={(v) => set("type", v as ChannelType)} options={CHANNEL_TYPES.map(({ value, label }) => ({ value, label: t(label) }))} />}
          </Field>
        </div>
        <TextField
          label="Webhook URL"
          mono
          value={ch.url}
          onChange={(v) => set("url", v ?? "")}
          placeholder={hint.url}
          error={ch.url && !urlOk ? t("需要以 http:// 或 https:// 开头") : null}
        />
        {ch.type === "telegram" && (
          <TextField label="Chat ID" mono value={ch.chatId} onChange={(v) => set("chatId", v)} placeholder="-1001234567890" />
        )}
        {hint.secret && (
          <TextField
            label={t(hint.secret)}
            type="password"
            mono
            value={ch.secret}
            onChange={(v) => set("secret", v)}
            hint={hint.secretHint && t(hint.secretHint)}
          />
        )}
        {ch.type === "webhook" && (
          <LinesField
            label={t("自定义请求头")}
            rows={2}
            value={headerLines}
            onChange={setHeaderLines}
            placeholder="Authorization: Bearer xxx"
            hint={t("每行一个 Header: value")}
          />
        )}
        <SwitchField label={t("启用")} checked={ch.enabled} onChange={(v) => set("enabled", v)} />
      </div>
      <DialogFooter className="sm:justify-between">
        <Button variant="outline" onClick={test} disabled={!urlOk || busy !== null}>
          <SendIcon /> {t(busy === "test" ? "发送中…" : "发送测试")}
        </Button>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button
            disabled={!urlOk || busy !== null}
            onClick={async () => {
              setBusy("save")
              try {
                await onSave(final())
              } finally {
                setBusy(null)
              }
            }}
          >
            {t("保存")}
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}
