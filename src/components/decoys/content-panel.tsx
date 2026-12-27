"use client"

import { useState } from "react"
import Link from "next/link"
import { PencilIcon, SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { useT } from "@/components/i18n"
import { SavedContext } from "@/components/masked-input"
import { SimpleSelect } from "@/components/simple-select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useUnsaved } from "@/components/unsaved"
import type { ContentUpdate } from "@/lib/decoys/content"
import { api } from "@/lib/fetcher"
import { shown } from "@/lib/mask"
import type { ServiceConfig, ServiceFile } from "@/lib/types"

export interface EditorProps<D> {
  config: ServiceConfig
  /** Unsaved edits, or undefined when there are none. */
  draft: D | undefined
  onDraft: (d: D | undefined) => void
}

/**
 * Picks one of `services` and edits its bait with `Editor`. Each service keeps its own
 * draft, so switching between them loses nothing.
 */
export function ContentPanel<D>({
  services,
  protocol,
  update,
  invalid,
  onSaved,
  Editor,
}: {
  services: ServiceFile[] | undefined
  protocol: "ftp" | "http"
  update: (draft: D) => ContentUpdate
  /** True when the draft cannot be saved; the editor shows why. */
  invalid: (draft: D) => boolean
  onSaved: () => Promise<void>
  Editor: React.ComponentType<EditorProps<D>>
}) {
  const t = useT()
  const [picked, setPicked] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, D | undefined>>({})
  const [saving, setSaving] = useState(false)
  const [saves, setSaves] = useState(0)
  const list = (services ?? []).filter((s) => s.config?.protocol === protocol)
  const service = list.find((s) => s.file === picked) ?? list[0]
  const unsaved = Object.keys(drafts).filter((f) => drafts[f] !== undefined)
  useUnsaved(unsaved.length > 0, unsaved.join(", "))

  if (!services) return <Skeleton className="h-96" />
  if (!service?.config) {
    return <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{t("还没有 {protocol} 服务。可以先从诱饵包添加一个。", { protocol: protocol.toUpperCase() })}</p>
  }

  const { file } = service
  const draft = drafts[file]
  const setDraft = (d: D | undefined) => setDrafts((all) => ({ ...all, [file]: d }))

  const save = async () => {
    if (draft === undefined) return
    setSaving(true)
    try {
      await api(`/api/config/services/${file}/content`, { method: "PUT", body: JSON.stringify(update(draft)) })
      await onSaved()
      setDraft(undefined)
      setSaves((n) => n + 1)
      toast.success(t("已保存"), { description: t("点击「应用并重启」使其生效") })
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
      void onSaved() // discarding then shows what is on the server now
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <SimpleSelect
          className="w-full sm:w-96"
          value={file}
          onChange={setPicked}
          options={list.map((s) => ({
            value: s.file,
            label: `${s.file} · ${shown(s.config?.description || s.config?.address || "")}${drafts[s.file] === undefined ? "" : " *"}`,
          }))}
        />
        {!service.enabled && <Badge variant="secondary">{t("已停用")}</Badge>}
        <Button variant="ghost" size="sm" nativeButton={false} render={<Link href={`/services/${file}`} />}>
          <PencilIcon /> {t("服务编辑器")}
        </Button>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" disabled={draft === undefined || saving} onClick={() => setDraft(undefined)}>
            {t("放弃更改")}
          </Button>
          <Button disabled={draft === undefined || saving || invalid(draft)} onClick={save}>
            <SaveIcon /> {t("保存")}
          </Button>
        </div>
      </div>
      <fieldset disabled={saving} className="min-w-0">
        <SavedContext value={saves}>
          <Editor key={file} config={service.config} draft={draft} onDraft={setDraft} />
        </SavedContext>
      </fieldset>
    </div>
  )
}
