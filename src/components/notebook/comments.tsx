"use client"

import { useState } from "react"
import { MessageSquareIcon, PencilIcon, Trash2Icon } from "lucide-react"
import { useLocale, useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { byteLength } from "@/lib/analyst"
import { dateTime } from "@/lib/format"
import { MAX_NOTE_BYTES, type Comment } from "@/lib/notebook/types"
import { Markdown } from "./markdown"

/** A time from the notebook file, which may be missing. */
export function useWhen() {
  const dt = dateTime(useLocale())
  return (iso?: string) => (iso && Number.isFinite(Date.parse(iso)) ? dt.format(new Date(iso)) : "–")
}

/** A Markdown field with its save button. `onSave` says whether it worked; the text stays when not. */
export function NoteForm({ label, action, initial = "", onSave, onCancel }: { label: string; action: string; initial?: string; onSave: (body: string) => Promise<boolean>; onCancel?: () => void }) {
  const t = useT()
  const [body, setBody] = useState(initial)
  const [busy, setBusy] = useState(false)
  const tooLong = byteLength(body.trim()) > MAX_NOTE_BYTES
  const ready = !busy && !tooLong && !!body.trim()
  async function save() {
    if (!ready) return
    setBusy(true)
    if (await onSave(body.trim())) setBody("")
    setBusy(false)
  }
  return (
    <div className="space-y-2">
      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save()
        }}
        aria-label={label}
        aria-invalid={tooLong}
        placeholder={label}
      />
      <div className="flex items-center justify-end gap-2">
        <p className={`mr-auto text-xs ${tooLong ? "text-destructive" : "text-muted-foreground"}`}>{tooLong ? t("内容过长（最多 10 KB）") : t("支持 Markdown")}</p>
        {onCancel && <Button type="button" size="sm" variant="ghost" onClick={onCancel}>{t("取消")}</Button>}
        <Button type="button" size="sm" variant="outline" disabled={!ready} onClick={() => void save()}>{action}</Button>
      </div>
    </div>
  )
}

/** A note as it is read, with its times and, unless `locked`, buttons to change it. */
export function Note({ note, locked, onEdit, onDelete }: { note: Comment; locked: boolean; onEdit: (body: string) => Promise<boolean>; onDelete: () => void }) {
  const t = useT()
  const when = useWhen()
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <NoteForm
        label={t("编辑")}
        action={t("保存")}
        initial={note.body}
        onCancel={() => setEditing(false)}
        onSave={async (body) => {
          const ok = await onEdit(body)
          if (ok) setEditing(false)
          return ok
        }}
      />
    )
  }
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
        <span>{when(note.at)}</span>
        {note.editedAt && <span title={when(note.editedAt)}>· {t("已编辑")}</span>}
        {!locked && (
          <span className="ml-auto">
            <Button type="button" variant="ghost" size="icon-xs" aria-label={t("编辑")} title={t("编辑")} onClick={() => setEditing(true)}><PencilIcon /></Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={t("删除")} title={t("删除")} onClick={onDelete}><Trash2Icon /></Button>
          </span>
        )}
      </div>
      <Markdown source={note.body} />
    </div>
  )
}

/** The comments on one item, folded away until asked for. */
export function CommentThread({ comments, locked = false, onAdd, onEdit, onDelete }: {
  comments: Comment[]
  locked?: boolean
  onAdd: (body: string) => Promise<boolean>
  onEdit: (comment: string, body: string) => Promise<boolean>
  onDelete: (comment: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  if (locked && !comments.length) return null
  return (
    <div data-slot="comments" className="space-y-2">
      <Button type="button" size="xs" variant="ghost" className="-ml-2 text-muted-foreground" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MessageSquareIcon /> {comments.length ? t("{n} 条评论", { n: comments.length }) : t("添加评论")}
      </Button>
      {open && (
        <div className="space-y-3 border-l-2 pl-3">
          {comments.map((c) => <Note key={c.id} note={c} locked={locked} onEdit={(body) => onEdit(c.id, body)} onDelete={() => onDelete(c.id)} />)}
          {!locked && <NoteForm label={t("写评论")} action={t("发表评论")} onSave={onAdd} />}
        </div>
      )}
    </div>
  )
}
