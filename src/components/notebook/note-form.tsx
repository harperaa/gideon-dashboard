"use client"

import { useState } from "react"
import { useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { byteLength } from "@/lib/analyst"
import { MAX_NOTE_BYTES } from "@/lib/notebook/types"

/** A Markdown field with its save button. `onSave` says whether it worked; the text stays when not. */
export function NoteForm({ label, action, initial = "", autoFocus, onSave, onCancel }: { label: string; action: string; initial?: string; autoFocus?: boolean; onSave: (body: string) => Promise<boolean>; onCancel?: () => void }) {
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
        autoFocus={autoFocus}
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
