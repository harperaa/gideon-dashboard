"use client"

import { useState } from "react"
import { MessageSquareIcon, MessageSquarePlusIcon, PencilIcon, Trash2Icon } from "lucide-react"
import { useLocale, useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { dateTime } from "@/lib/format"
import type { Comment } from "@/lib/notebook/types"
import { Markdown } from "./markdown"
import { useArrival, useMarking } from "./marking"
import { NoteForm } from "./note-form"

export { NoteForm }

/** A time from the notebook file, which may be missing. */
export function useWhen() {
  const dt = dateTime(useLocale())
  return (iso?: string) => (iso && Number.isFinite(Date.parse(iso)) ? dt.format(new Date(iso)) : "–")
}

/** A note as it is read, with its times and, unless `locked`, buttons to change it. `quote` is the text it is about. */
export function Note({ note, locked, quote, onEdit, onDelete }: { note: Comment; locked: boolean; quote?: React.ReactNode; onEdit: (body: string) => Promise<boolean>; onDelete: () => void }) {
  const t = useT()
  const when = useWhen()
  const [editing, setEditing] = useState(false)
  const arrival = useArrival<HTMLDivElement>(note.id)
  if (editing) {
    return (
      <div ref={arrival} className="space-y-2">
        {quote}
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
      </div>
    )
  }
  return (
    <div ref={arrival} className="space-y-1 rounded-sm">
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
      {quote}
      <Markdown source={note.body} />
    </div>
  )
}

/** With more than this, a thread is folded until asked for. */
const OPEN_UP_TO = 3

/** The comments on one item, on all of it or on a part of a text. `quoteOf` gives what a comment is about. */
export function CommentThread({ comments, locked = false, quoteOf, onAdd, onEdit, onDelete }: {
  comments: Comment[]
  locked?: boolean
  quoteOf?: (comment: string) => React.ReactNode
  onAdd: (body: string) => Promise<boolean>
  onEdit: (comment: string, body: string) => Promise<boolean>
  onDelete: (comment: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(comments.length <= OPEN_UP_TO)
  const [writing, setWriting] = useState(false)
  // A click on the text of a comment opens the thread it is in.
  const shown = useMarking()?.shown ?? null
  const [seen, setSeen] = useState(shown)
  if (shown !== seen) {
    setSeen(shown)
    if (shown && comments.some((c) => c.id === shown.comment)) setOpen(true)
  }
  if (locked && !comments.length) return null
  return (
    <div data-slot="comments" className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {comments.length > 0 && (
          <Button type="button" size="xs" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
            <MessageSquareIcon /> {t("{n} 条评论", { n: comments.length })}
          </Button>
        )}
        {!locked && !writing && <Button type="button" size="xs" variant="outline" onClick={() => setWriting(true)}><MessageSquarePlusIcon /> {t("添加评论")}</Button>}
      </div>
      {open && comments.length > 0 && (
        <div className="space-y-3 border-l-2 pl-3">
          {comments.map((c) => <Note key={c.id} note={c} locked={locked} quote={quoteOf?.(c.id)} onEdit={(body) => onEdit(c.id, body)} onDelete={() => onDelete(c.id)} />)}
        </div>
      )}
      {!locked && writing && (
        <NoteForm
          autoFocus
          label={t("写评论")}
          action={t("发表评论")}
          onCancel={() => setWriting(false)}
          onSave={async (body) => {
            const ok = await onAdd(body)
            if (ok) {
              setWriting(false)
              setOpen(true)
            }
            return ok
          }}
        />
      )}
    </div>
  )
}
