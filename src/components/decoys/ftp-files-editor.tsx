"use client"

import { useState } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"
import type { EditorProps } from "@/components/decoys/content-panel"
import { FtpEntryFields, FtpEntryTitle } from "@/components/decoys/ftp-entry"
import { useT } from "@/components/i18n"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Button } from "@/components/ui/button"
import { checkFtpFiles, CONTENT_LIMITS, type FtpFile } from "@/lib/decoys/content"
import { shown } from "@/lib/mask"

/** `base` is the tree the edits started from, so the server can tell when it changed. */
export interface FtpDraft {
  base: FtpFile[]
  files: FtpFile[]
}

export const ftpUpdate = ({ files, base }: FtpDraft) => ({ files, base })
export const ftpInvalid = ({ files }: FtpDraft) => {
  const { entries, tree } = checkFtpFiles(files)
  return entries.size > 0 || !!tree
}

/** The virtual file tree of an FTP service. */
export function FtpFilesEditor({ config, draft, onDraft }: EditorProps<FtpDraft>) {
  const t = useT()
  const [open, setOpen] = useState<string[]>([])
  const saved = Array.isArray(config.ftp?.files) ? (config.ftp.files as FtpFile[]) : []
  const base = draft?.base ?? saved
  const files = draft?.files ?? saved
  const { entries: errors, tree } = checkFtpFiles(files, t)
  const change = (next: FtpFile[]) => onDraft({ base, files: next })

  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">
        {t("共 {n} 个条目，最多 {max} 个。文件只存在于 gideon 的内存中，不会写入主机磁盘。", { n: files.length, max: CONTENT_LIMITS.entries })}
      </p>
      {tree && <p role="alert" className="text-xs text-destructive">{tree}</p>}
      {files.length > 0 && (
        <Accordion multiple value={open} onValueChange={(v) => setOpen(v as string[])} className="rounded-lg border">
          {files.map((f, i) => (
            <AccordionItem key={i} value={String(i)} className="px-3">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <AccordionTrigger className="min-w-0 gap-2 py-2.5 hover:no-underline">
                    <FtpEntryTitle file={f} invalid={errors.has(i)} />
                  </AccordionTrigger>
                </div>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("删除 {path}", { path: shown(f.path ?? "") })}
                  onClick={() => {
                    // Entries are keyed by position: those after this one move up.
                    setOpen(open.filter((v) => Number(v) !== i).map((v) => (Number(v) > i ? String(Number(v) - 1) : v)))
                    change(files.filter((_, j) => j !== i))
                  }}
                >
                  <Trash2Icon className="text-destructive" />
                </Button>
              </div>
              <AccordionContent className="pb-4">
                <FtpEntryFields file={f} errors={errors.get(i)} onChange={(next) => change(files.map((x, j) => (j === i ? next : x)))} />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}
      <Button
        variant="outline"
        className="justify-self-start"
        disabled={files.length >= CONTENT_LIMITS.entries}
        onClick={() => {
          change([...files, {}])
          setOpen([...open, String(files.length)])
        }}
      >
        <PlusIcon /> {t("添加条目")}
      </Button>
    </div>
  )
}
