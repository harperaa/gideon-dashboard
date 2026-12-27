"use client"

import { useRef } from "react"
import { FileIcon, FolderIcon } from "lucide-react"
import { BaitSelect } from "@/components/decoys/bait-select"
import { NumberField, SwitchField, TextAreaField, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { artifactSize } from "@/lib/artifacts"
import { byteLength, CONTENT_LIMITS, type FtpFile, type FtpFileErrors } from "@/lib/decoys/content"
import { shown } from "@/lib/mask"
import { cn } from "@/lib/utils"

/** One line for an entry of `ftp.files`: its path, size and date. */
export function FtpEntryTitle({ file, invalid }: { file: FtpFile; invalid?: boolean }) {
  const t = useT()
  const Icon = file.directory ? FolderIcon : FileIcon
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-label={file.directory ? t("目录") : undefined} />
      <code className={cn("min-w-0 truncate", invalid && "text-destructive")}>
        {file.path ? <Printable text={shown(file.path)} /> : t("(空路径)")}
      </code>
      <span className="ml-auto shrink-0 font-normal text-muted-foreground tabular-nums">
        {file.bait
          ? <>{t("诱饵模板")}: <Printable text={shown(String(file.bait))} /></>
          : !file.directory && artifactSize(Math.max(Number(file.size) || 0, byteLength(file.content)))}
        {file.modified && ` · ${file.modified}`}
      </span>
    </span>
  )
}

export function FtpEntryFields({
  file,
  errors = {},
  onChange,
}: {
  file: FtpFile
  errors?: FtpFileErrors
  onChange: (f: FtpFile) => void
}) {
  const t = useT()
  const set = (change: Partial<FtpFile>) => onChange({ ...file, ...change })
  const isDir = !!file.directory
  // What a template replaced, to put it back. Entries can move, hence the path.
  const own = useRef<Pick<FtpFile, "path" | "content" | "size">>({})
  const setBait = (bait: string | undefined) => {
    if (bait && !file.bait) own.current = { path: file.path, content: file.content, size: file.size }
    if (bait) return set({ bait, content: undefined, size: undefined })
    const { path, content, size } = own.current
    set({ bait: undefined, ...(path === file.path && { content, size }) })
  }
  return (
    <div className="grid gap-4">
      <TextField label={t("路径")} yamlKey="path" mono value={file.path} onChange={(path) => set({ path })} placeholder="/backups/site.tar.gz" error={errors.path} hint={t("绝对路径；上级目录会自动创建")} />
      <SwitchField
        label={t("目录")}
        yamlKey="directory"
        hint={errors.directory ?? t("只有空目录或需要指定日期的目录才需要声明")}
        checked={isDir}
        // A directory has neither content nor size.
        onChange={(v) => set(v ? { directory: true, content: undefined, bait: undefined, size: undefined } : { directory: undefined })}
      />
      {(!isDir || errors.bait) && <BaitSelect value={file.bait} onChange={setBait} error={errors.bait} />}
      {((!isDir && !file.bait) || errors.content) && (
        <TextAreaField
          label={t("文件内容")}
          yamlKey="content"
          rows={8}
          value={file.content}
          onChange={(content) => set({ content })}
          error={errors.content}
          hint={t("{n} / {max} 字节", { n: byteLength(file.content), max: CONTENT_LIMITS.contentBytes })}
        />
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {((!isDir && !file.bait) || errors.size) && (
          <NumberField label={t("声称的大小（字节）")} yamlKey="size" value={file.size} onChange={(size) => set({ size })} error={errors.size} hint={t("大于内容长度时，其余字节由 gideon 生成；留空则使用内容长度")} />
        )}
        <TextField label={t("修改时间")} yamlKey="modified" mono value={file.modified} onChange={(modified) => set({ modified })} placeholder="2026-03-14" error={errors.modified} hint={t("日期或 RFC 3339 时间；留空表示 45 天前")} />
      </div>
    </div>
  )
}
