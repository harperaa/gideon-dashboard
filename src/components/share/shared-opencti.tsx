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
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { relTime } from "@/lib/format"
import { INDICATOR_TYPES, type OpenctiItem, type OpenctiOutcome, type OpenctiShareView, type OpenctiState, type SharedList } from "@/lib/share"

const STATES: Record<OpenctiState, string> = {
  sending: "正在发送", unknown: "结果不明", shared: "已共享", expired: "已到期", removing: "等待移除", removed: "已移除",
  trash: "已删除，但仍在服务器的回收站中", kept: "保留：他人已使用或更改，或无法确认由谁创建", unseen: "看不到：可能对此用户隐藏，或已被他人删除",
}
const OUTCOMES: Record<OpenctiOutcome, string> = {
  done: "OpenCTI 已移除",
  trash: "OpenCTI 已删除，但无法从它的回收站中清除。内容仍在回收站里，直到服务器自行清空。",
  kept: "其中有内容他人已使用或更改，因此没有删除，会留在 OpenCTI 上。",
  unseen: "OpenCTI 不再向此用户显示其中的一些内容，也无法确认是由这里删除的。它们可能仍在那里。",
  refused: "已请求 OpenCTI 移除，但内容仍在那里。",
  no_right: "此令牌没有删除或查看所需的权限。内容仍在 OpenCTI 上，并标记为等待移除。",
  other_server: "需要共享时所用的服务器和用户：现在设置的不同，或无法确认。内容可能仍在那里。",
  pending: "OpenCTI 没有响应；内容仍标记为等待移除，可以重试。",
  found: "在 OpenCTI 找到了结果不明的条目",
  found_kept: "在 OpenCTI 找到了结果不明的条目，但其中有内容他人也创建过，因此会留在那里，无法从这里移除。",
  undated: "在 OpenCTI 找到了结果不明的条目，但到期日期与设定的不同，或无法确认。",
  unmarked: "在 OpenCTI 找到了条目，但没有确认的 TLP:AMBER 标记，因此已将其移除。可以重新共享。",
  unmarked_left: "在 OpenCTI 找到了条目，但没有确认的 TLP:AMBER 标记，而且尚未完全移除。请查看各项的状态，并重试移除。",
  absent: "就此用户所能看到的范围，在 OpenCTI 没有找到。它可能稍后才出现；请在共享 10 分钟之后再查找一次。",
  unlike: "用于识别其中一些内容的标记已缺失，因此无法查找它们。它们可能仍在 OpenCTI 上。",
  too_many: "此用户在那段时间内创建的指标太多，无法逐一核对，也没有找到这些内容。请在 OpenCTI 中查看。",
}

/** What was shared to OpenCTI, and taking it back. */
export function SharedOpencti({ list, onChanged }: { list: SharedList["opencti"]; onChanged: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<{ id: string; n?: number } | null>(null)
  const [forgetting, setForgetting] = useState<string | null>(null)
  if (!list.shares.length && !list.damaged) return null

  const act = async (body: { action: string; id: string; n?: number; anyway?: true }) => {
    setBusy(true)
    try {
      const { outcome } = await postShare<{ outcome?: OpenctiOutcome }>({ service: "opencti", ...body })
      if (!outcome) return
      const tell = outcome === "done" || outcome === "found" ? toast.success : toast.warning
      tell(t(outcome === "pending" && body.action === "check" ? "OpenCTI 没有响应" : OUTCOMES[outcome]))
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
        <CardTitle>{t("已共享到 OpenCTI")}</CardTitle>
        <CardDescription>
          {t("移除时只发送 OpenCTI 的编号，从不发送值。只会移除由此仪表盘创建且无人使用的内容。其他人已复制的内容无法收回。")} {t("打开的页面会显示服务器地址。")}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {list.damaged && <p role="alert" className="text-sm text-destructive">{t("OpenCTI 的共享记录文件已损坏。修复之前无法共享到 OpenCTI，也无法从那里移除任何内容。")}</p>}
        {list.canDelete === false && <p role="status" className="text-xs text-destructive">{t("此令牌不能删除，因此这里的内容会一直标记为等待移除。")}</p>}
        {list.shares.map((s) => <Share key={s.id} share={s} untested={!!list.untested} busy={busy} onAct={act} onRemove={setRemoving} onForget={() => setForgetting(s.id)} />)}
      </CardContent>
      <AlertDialog open={forgetting !== null} onOpenChange={(open) => !open && setForgetting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("仍要删除此记录？")}</AlertDialogTitle>
            <AlertDialogDescription>{t("其中的内容可能仍在 OpenCTI 上。删除此记录后，这里不会再提示，也无法再从这里移除它们，而且它们可能会再次提供共享。")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                void act({ action: "forget", id: forgetting!, anyway: true })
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
            <AlertDialogTitle>{t(removing?.n === undefined ? "从 OpenCTI 移除此次共享的全部内容？" : "从 OpenCTI 移除此项？")}</AlertDialogTitle>
            <AlertDialogDescription>{t("这是最终操作：内容也会从服务器的回收站中删除，无法恢复。之后不会再提供共享。他人使用过的内容会保留。")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                void act({ action: "remove", ...removing! })
                setRemoving(null)
              }}
            >
              {t("永久移除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

const isThere = (i: OpenctiItem) => i.state === "shared" || i.state === "expired"

function Share({ share: s, untested, busy, onAct, onRemove, onForget }: {
  share: OpenctiShareView; untested: boolean; busy: boolean; onAct: (body: { action: string; id: string }) => void; onRemove: (what: { id: string; n?: number }) => void; onForget: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" })
  const isWaiting = s.pending > 0 || s.items.some((i) => i.state === "removing")
  const isUnclear = s.unclear > 0 || s.items.some((i) => i.state === "unknown")
  const canRemove = !s.otherServer && s.items.some(isThere)
  return (
    <section className="grid gap-2 rounded-lg border p-3" aria-label={t("共享于{when}", { when: relTime(s.at, locale) })}>
      <h3 className="text-sm font-medium">{t("{n} 项", { n: s.items.length + s.purged })} · {t("共享于{when}", { when: relTime(s.at, locale) })}</h3>
      {s.otherServer && <p role="status" className="text-xs text-destructive">{t(untested
        ? "服务器或令牌更换后尚未测试，因此还无法确认这些内容是否由现在设置的用户共享。请先在核心配置页测试连接。"
        : "这些内容是用另一个服务器或用户共享的，或服务器已移除。它们可能仍在那里，只有用原来的设置才能移除。")}</p>}
      {s.purged > 0 && <p className="text-xs">{t("清除时已从此处删除 {n} 项。", { n: s.purged })} {s.pending > 0 && t("OpenCTI 仍需移除 {n} 项。", { n: s.pending })}</p>}
      {s.unclear > 0 && <p className="text-xs text-destructive">{t("其中 {n} 项不清楚是否在 OpenCTI 上。请在共享 10 分钟之后查找。", { n: s.unclear })}</p>}
      {s.trash > 0 && <p className="text-xs">{t("其中 {n} 项仍在服务器的回收站中。", { n: s.trash })}</p>}
      {s.kept > 0 && <p className="text-xs">{t("其中 {n} 项可能仍在 OpenCTI 上：他人已使用或更改，或此用户已看不到。", { n: s.kept })}</p>}
      {s.items.length > 0 && (
        <ul className="max-h-72 divide-y overflow-auto rounded border text-xs">
          {s.items.map((i) => (
            <li key={i.n} className="flex flex-wrap items-center gap-2 px-2 py-1">
              <span className="text-muted-foreground">{t(INDICATOR_TYPES[i.type])}</span>
              <span className="min-w-0 font-mono break-all"><Printable text={i.value} /></span>
              <span>{t(STATES[i.state])}</span>
              {isThere(i) && <span className="text-muted-foreground">{i.until ? t("有效期至 {date}", { date: day.format(Date.parse(i.until)) }) : t("有效期未知")}</span>}
              {i.listed && <span className="font-medium text-destructive">{t("现在位于遮盖列表中，或来自列表中的地址，建议移除")}</span>}
              <span className="ml-auto flex gap-2">
                {i.ref && !s.otherServer && (
                  <a href={`/api/opencti/open?${new URLSearchParams({ id: i.ref })}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
                    {t("在 OpenCTI 中打开")} <ArrowUpRightIcon className="size-3" aria-hidden />
                  </a>
                )}
                {isThere(i) && !s.otherServer && (
                  <Button size="xs" variant="outline" disabled={busy} aria-label={t("移除 {name}", { name: i.value })} onClick={() => onRemove({ id: s.id, n: i.n })}>{t("移除")}</Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {isWaiting && <Button size="sm" variant="outline" disabled={busy} onClick={() => onAct({ action: "retry", id: s.id })}>{t("重试移除")}</Button>}
        {canRemove && <Button size="sm" variant="outline" disabled={busy} onClick={() => onRemove({ id: s.id })}>{t("全部移除")}</Button>}
        {isUnclear && <Button size="sm" variant="outline" disabled={busy} onClick={() => onAct({ action: "check", id: s.id })}>{t("在 OpenCTI 中查找")}</Button>}
        {s.stuck && <Button size="sm" variant="outline" disabled={busy} onClick={onForget}>{t("删除此记录")}</Button>}
      </div>
    </section>
  )
}
