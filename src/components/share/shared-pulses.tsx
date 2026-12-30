"use client"

import { useState } from "react"
import { ArrowUpRightIcon } from "lucide-react"
import { toast } from "sonner"
import { useLocale, useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { postShare } from "@/components/share/share-preview"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { relTime } from "@/lib/format"
import { INDICATOR_TYPES, type SharedItem, type SharedList, type SharedPulse, type ShareOutcome, type ShareState } from "@/lib/share"

const STATES: Record<ShareState, string> = { sending: "正在发送", unknown: "结果不明", shared: "已共享", removing: "等待移除", removed: "已移除" }
const ITEM_STATES: Record<SharedItem["state"], string> = { shared: "已共享", expired: "已到期", removing: "等待移除", removed: "已移除" }
const OUTCOMES: Record<ShareOutcome, string> = {
  done: "OTX 已移除",
  pending: "OTX 目前无法处理；内容仍标记为等待移除，可以重试。",
  other_key: "需要共享时所用 OTX 账户的 Key：现在的 Key 不属于该账户，或无法确认。内容可能仍在 OTX 上。请在配置页设置该账户的 Key，然后重试。",
  refused: "已请求 OTX 单独移除，但内容仍在其中。可以重试，或移除整个脉冲。",
  there: "已请求 OTX 移除此脉冲，但它仍在那里。请稍后重试。",
  found: "在 OTX 找到了此脉冲",
  unlike: "OTX 上有同名的脉冲，但其内容与发送的不符，因此没有更改任何内容。请在 OTX 网站上查看。",
  several: "OTX 上有多个与此共享完全相同的脉冲，因此没有更改任何内容。请在 OTX 网站上删除多余的脉冲，只保留一个，然后再次查找。",
  too_many: "OTX 上有 10 个以上同名的脉冲，无法逐一核对，因此没有更改任何内容。请在 OTX 网站上删除或重命名多余的脉冲，然后再次查找。",
  incomplete: "OTX 上有一个同名的脉冲是空的，或可能尚未完整列出，因此没有更改任何内容。请在共享 10 分钟之后再次查找。如果它仍是空的，请在 OTX 网站上删除它。",
  absent: "在 OTX 没有找到此脉冲。它可能稍后才出现；请再查找一次，或在 OTX 网站上确认后删除此记录。",
}

/** What was shared, and taking it back. */
export function SharedPulses({ list, onChanged }: { list: SharedList; onChanged: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<SharedPulse | null>(null)
  const [forgetting, setForgetting] = useState<SharedPulse | null>(null)

  const act = async (body: object) => {
    setBusy(true)
    try {
      const { outcome } = await postShare<{ outcome?: ShareOutcome }>(body)
      if (outcome === "done" || outcome === "found") toast.success(t(OUTCOMES[outcome]))
      else if (outcome === "pending" && "action" in body && body.action === "check") toast.warning(t("OTX 没有响应"))
      else if (outcome) toast.warning(t(OUTCOMES[outcome]))
    } catch (e) {
      toast.error(t("请求失败"), { description: t((e as Error).message) })
    } finally {
      setBusy(false)
      onChanged()
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("已共享的内容")}</CardTitle>
        <CardDescription>{t("可以移除单项或整个脉冲。移除时只发送 OTX 的编号，从不发送值。其他人已复制的内容无法收回。")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {list.damaged && <p role="alert" className="text-sm text-destructive">{t("共享记录文件已损坏。修复之前无法共享或移除任何内容。")}</p>}
        {!list.damaged && list.pulses.length === 0 && <p className="text-sm text-muted-foreground">{t("还没有共享任何内容。")}</p>}
        {list.pulses.map((p) => <Pulse key={p.id} pulse={p} busy={busy} onAct={act} onRemove={() => setRemoving(p)} onForget={() => setForgetting(p)} />)}
      </CardContent>
      <AlertDialog open={forgetting !== null} onOpenChange={(open) => !open && setForgetting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("仍要删除此记录？")}</AlertDialogTitle>
            <AlertDialogDescription>{t("OTX 上可能仍有已清除的内容。删除此记录后，这里不会再提示，也无法再从这里移除它。请先在 OTX 网站上查看您的脉冲。")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                void act({ action: "forget", id: forgetting!.id, anyway: true })
                setForgetting(null)
              }}
            >
              {t("删除此记录")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("从 OTX 移除整个脉冲？")}</AlertDialogTitle>
            <AlertDialogDescription>{t("其中的内容之后不会再提供共享。其他人已复制的内容无法收回。")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                void act({ action: "remove", id: removing!.id })
                setRemoving(null)
              }}
            >
              {t("移除脉冲")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

function Pulse({ pulse: p, busy, onAct, onRemove, onForget }: { pulse: SharedPulse; busy: boolean; onAct: (body: object) => void; onRemove: () => void; onForget: () => void }) {
  const t = useT()
  const locale = useLocale()
  const waiting = p.pending > 0 || p.state === "removing" || p.items.some((i) => i.state === "removing")
  const there = p.state === "shared" || p.state === "removing"
  return (
    <section className="grid gap-2 rounded-lg border p-3" aria-label={p.name}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 text-sm font-medium break-words"><Printable text={p.name} /></h3>
        <Badge variant={p.state === "shared" ? "secondary" : "outline"}>{t(STATES[p.state])}</Badge>
        <Badge variant="outline">{`TLP:${p.tlp.toUpperCase()}`}</Badge>
        <Badge variant="outline">{t(p.public ? "公开" : "不公开")}</Badge>
        <span className="text-xs text-muted-foreground">{relTime(p.at, locale)}</span>
        {p.page && (
          <a href={p.page} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs underline-offset-4 hover:underline">
            {t("在 OTX 中打开")} <ArrowUpRightIcon className="size-3" aria-hidden />
          </a>
        )}
      </div>
      {p.state === "unknown" && <p role="status" className="text-xs">{t("请求结束时没有明确的回答，因此不清楚 OTX 上是否有此脉冲。不会自动重试。")}</p>}
      {p.purged > 0 && <p className="text-xs">{t("清除时已从此处删除 {n} 项。", { n: p.purged })} {p.pending > 0 && t("OTX 仍需移除 {n} 项。", { n: p.pending })}</p>}
      {p.whole && <p role="status" className="text-xs">{t("名称已被清除，因此找到后须移除整个脉冲。")}</p>}
      {p.held && !p.stuck && <p className="text-xs">{t("确认 OTX 上没有它之后，才能删除此记录。请在共享 10 分钟之后查找。")}</p>}
      {p.stuck && <p className="text-xs text-destructive">{t("用于识别此脉冲的标记已缺失，因此无法再可靠地找到它。OTX 上可能仍有已清除的内容：请在 OTX 网站上查看，然后可以删除此记录。")}</p>}
      {p.otherKey && <p role="status" className="text-xs text-destructive">{t(OUTCOMES.other_key)}</p>}
      {p.items.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs">{t("{n} 项", { n: p.items.length })}</summary>
          <ul className="mt-1 max-h-72 divide-y overflow-auto rounded border text-xs">
            {p.items.map((i) => (
              <li key={i.n} className="flex flex-wrap items-center gap-2 px-2 py-1">
                <span className="text-muted-foreground">{t(INDICATOR_TYPES[i.type])}</span>
                <span className="min-w-0 font-mono break-all"><Printable text={i.value} /></span>
                {p.state !== "unknown" && p.state !== "sending" && <span>{t(ITEM_STATES[i.state])}</span>}
                {i.listed && <span className="font-medium text-destructive">{t("现在位于遮盖列表中，或来自列表中的地址，建议移除")}</span>}
                {there && (i.state === "shared" || i.state === "expired") && (
                  <Button size="xs" variant="outline" className="ml-auto" disabled={busy} aria-label={t("移除 {name}", { name: i.value })} onClick={() => onAct({ action: "remove", id: p.id, n: i.n })}>{t("移除")}</Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="flex flex-wrap gap-2">
        {there && waiting && <Button size="sm" variant="outline" disabled={busy} onClick={() => onAct({ action: "retry", id: p.id })}>{t("重试移除")}</Button>}
        {p.state === "shared" && <Button size="sm" variant="outline" disabled={busy} onClick={onRemove}>{t("移除脉冲")}</Button>}
        {p.state === "unknown" && <Button size="sm" variant="outline" disabled={busy} onClick={() => onAct({ action: "check", id: p.id })}>{t("在 OTX 中查找")}</Button>}
        {p.state === "unknown" && (!p.held || p.stuck) && <Button size="sm" variant="outline" disabled={busy} onClick={() => (p.stuck ? onForget() : onAct({ action: "forget", id: p.id }))}>{t("删除此记录")}</Button>}
      </div>
    </section>
  )
}
