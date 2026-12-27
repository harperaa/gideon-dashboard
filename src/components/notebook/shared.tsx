"use client"

import { useState } from "react"
import Link from "next/link"
import { DownloadIcon } from "lucide-react"
import { useDrill } from "@/components/drill/drill"
import { useLang, useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { ProtocolBadge } from "@/components/protocol-badge"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { CANARY_ACTIONS, CANARY_TYPE_LABELS, canaryLabel } from "@/lib/canary"
import { itemHref } from "@/lib/notebook/items"
import { itemLabel, MAX_SUMMARY, MAX_TITLE, type Item, type Status } from "@/lib/notebook/types"
import { useWhen } from "./comments"

export function StatusBadge({ status }: { status: Status }) {
  const t = useT()
  return <Badge variant={status === "open" ? "default" : "outline"}>{t(status === "open" ? "进行中" : "已关闭")}</Badge>
}

/** Title and summary, for a new investigation or an existing one. */
export function InvestigationDialog({ initial, onSave, onClose }: {
  initial?: { title: string; summary: string }
  onSave: (v: { title: string; summary: string }) => Promise<boolean>
  onClose: () => void
}) {
  const t = useT()
  const [title, setTitle] = useState(initial?.title ?? "")
  const [summary, setSummary] = useState(initial?.summary ?? "")
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy || !title.trim()) return
            setBusy(true)
            if (await onSave({ title: title.trim(), summary: summary.trim() })) onClose()
            setBusy(false)
          }}
        >
          <DialogHeader>
            <DialogTitle>{t(initial ? "编辑调查" : "新建调查")}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="investigation-title">{t("调查标题")}</Label>
            <Input id="investigation-title" value={title} maxLength={MAX_TITLE} required onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="investigation-summary">{t("简要说明（可选）")}</Label>
            <Textarea id="investigation-summary" value={summary} maxLength={MAX_SUMMARY} onChange={(e) => setSummary(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>{t("取消")}</Button>
            <Button type="submit" disabled={busy || !title.trim()}>{t("保存")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Asks before something with notes in it is gone. */
export function ConfirmDelete({ title, text, onConfirm, onClose }: { title: string; text: string; onConfirm: () => void; onClose: () => void }) {
  const t = useT()
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>{t("删除")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Downloads from /api/notebook/export, which escapes and, unless `raw`, defangs. */
export function ExportLinks({ investigation, raw = false }: { investigation?: string; raw?: boolean }) {
  const t = useT()
  const lang = useLang()
  const href = (format: string) => `/api/notebook/export?${new URLSearchParams({ ...(investigation ? { investigation } : {}), format, lang, ...(raw ? { raw: "1" } : {}) })}`
  return (
    <>
      <Button size="sm" variant="outline" nativeButton={false} render={<a href={href("md")} download />}><DownloadIcon /> {t("导出 Markdown")}</Button>
      <Button size="sm" variant="outline" nativeButton={false} render={<a href={href("json")} download />}><DownloadIcon /> {t("导出 JSON")}</Button>
    </>
  )
}

/** An item's text, leading to the dashboard's own page about it. */
export function ItemLink({ item }: { item: Pick<Item, "type" | "value" | "snapshot"> }) {
  const drill = useDrill()
  const text = <Printable text={itemLabel(item.type, item.value, item.snapshot)} />
  const className = "min-w-0 text-left font-mono text-xs break-all"
  if (item.type === "session") return <button type="button" className={`${className} hover:underline`} onClick={() => drill.openSession(item.value)}>{text}</button>
  if (item.type === "ip") return <button type="button" className={`${className} hover:underline`} onClick={() => drill.openIp(item.value)}>{text}</button>
  const href = itemHref(item)
  return href ? <Link href={href} className={`${className} hover:underline`}>{text}</Link> : <span className={className}>{text}</span>
}

/** What was known about an item when it was added. */
export function SnapshotLine({ item: { type, snapshot: s, addedAt } }: { item: Pick<Item, "type" | "snapshot" | "addedAt"> }) {
  const t = useT()
  const when = useWhen()
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
      {s.protocol && <ProtocolBadge protocol={s.protocol} />}
      {s.time && <span>{when(s.time)}</span>}
      {s.ip && type !== "ip" && <span className="font-mono">{s.ip}</span>}
      {s.service && <span className="max-w-56 truncate"><Printable text={s.service} /></span>}
      {s.canaryType && <span><Printable text={canaryLabel(CANARY_TYPE_LABELS, s.canaryType, t)} /></span>}
      {s.canaryAction && <span>{t("客户端的行为")}: <Printable text={canaryLabel(CANARY_ACTIONS, s.canaryAction, t)} /></span>}
      <span>· {t("添加于 {time}", { time: when(addedAt) })}</span>
    </div>
  )
}
