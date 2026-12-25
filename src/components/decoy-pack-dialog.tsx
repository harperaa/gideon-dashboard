"use client"

import { useState } from "react"
import { AlertTriangleIcon } from "lucide-react"
import { toast } from "sonner"
import { useT } from "@/components/i18n"
import { ProtocolBadge } from "@/components/protocol-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { portConflicts, type DecoyInfo } from "@/lib/decoys/plan"
import { PROFILES } from "@/lib/decoys/profiles"
import { api, useApi } from "@/lib/fetcher"
import type { ServiceFile } from "@/lib/types"

interface Props {
  services: ServiceFile[]
  /** Files to review right away, skipping the selection. */
  initial?: string[]
  onDone: () => void
  onClose: () => void
}

/** Adds gideon's scaffold profiles, or single files of the decoy pack, as services. */
export function DecoyPackDialog({ open, ...props }: Props & { open: boolean }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent className="sm:max-w-2xl">{open && <DecoyPack {...props} />}</DialogContent>
    </Dialog>
  )
}

const toggled = (set: ReadonlySet<string>, files: string[], on: boolean) => {
  const next = new Set(set)
  for (const f of files) {
    if (on) next.add(f)
    else next.delete(f)
  }
  return next
}

function DecoyPack({ services, initial = [], onDone, onClose }: Props) {
  const t = useT()
  const { data, error } = useApi<{ decoys: DecoyInfo[] }>("/api/config/decoys")
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set(initial))
  const [overwrite, setOverwrite] = useState<ReadonlySet<string>>(new Set())
  const [review, setReview] = useState(initial.length > 0)
  const [busy, setBusy] = useState(false)

  const existing = new Map(services.map((s) => [s.file, s]))
  const chosen = (data?.decoys ?? []).filter((d) => selected.has(d.file))
  const writing = chosen.filter((d) => !existing.has(d.file) || overwrite.has(d.file))
  const conflicts = portConflicts(writing, services)

  const write = async () => {
    setBusy(true)
    try {
      const files = writing.map((d) => d.file)
      await api("/api/config/decoys", {
        method: "POST",
        timeoutMs: 60_000, // writes many files
        body: JSON.stringify({ files, overwrite: files.filter((f) => existing.has(f)) }),
      })
      toast.success(t("已写入 {n} 个服务", { n: files.length }), { description: t("点击「应用并重启」使其生效") })
      onDone()
      onClose()
    } catch (e) {
      toast.error(t((e as Error).message))
      onDone() // some files may have been written, or have appeared meanwhile
    } finally {
      setBusy(false)
    }
  }

  if (!review) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t("添加诱饵")}</DialogTitle>
          <DialogDescription>{t("选择一个或多个配置组合，也可以单独勾选文件。文件来自 gideon 自带的诱饵包。")}</DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[60vh] gap-4 overflow-y-auto pr-1">
          <section className="grid gap-2" aria-label={t("配置组合")}>
            <h3 className="text-xs font-medium text-muted-foreground">{t("配置组合")}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {PROFILES.map((p) => {
                const on = p.files.every((f) => selected.has(f))
                return (
                  <button
                    key={p.name}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setSelected(toggled(selected, p.files, !on))}
                    className="grid gap-0.5 rounded-lg border p-3 text-left transition-colors hover:bg-muted/60 aria-pressed:border-primary aria-pressed:bg-primary/5"
                  >
                    <span className="flex items-center justify-between font-mono text-sm font-medium">
                      {p.name} <Badge variant="outline">{p.files.length}</Badge>
                    </span>
                    <span className="text-xs text-muted-foreground">{t(p.description)}</span>
                  </button>
                )
              })}
            </div>
          </section>
          <section className="grid gap-2" aria-label={t("文件")}>
            <h3 className="text-xs font-medium text-muted-foreground">{t("文件")}</h3>
            {error && <p className="text-sm text-destructive">{t(error)}</p>}
            {!data && !error && <Skeleton className="h-48" />}
            {data && (
              <ul className="divide-y rounded-lg border">
                {data.decoys.map((d) => (
                  <li key={d.file}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/40">
                      <input
                        type="checkbox"
                        className="size-3.5 shrink-0 accent-primary"
                        checked={selected.has(d.file)}
                        onChange={(e) => setSelected(toggled(selected, [d.file], e.target.checked))}
                      />
                      <span className="grid min-w-0 flex-1">
                        <span className="truncate text-sm">{d.description}</span>
                        <code className="truncate text-xs text-muted-foreground">{d.file}</code>
                      </span>
                      {existing.has(d.file) && <Badge variant="secondary">{t("已存在")}</Badge>}
                      <code className="text-xs">{d.address}</code>
                      <ProtocolBadge protocol={d.protocol} />
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <DialogFooter className="sm:items-center">
          <span className="text-xs text-muted-foreground sm:mr-auto">{t("已选 {n} 个", { n: selected.size })}</span>
          <Button variant="outline" onClick={onClose}>{t("取消")}</Button>
          <Button disabled={!chosen.length} onClick={() => setReview(true)}>{t("下一步")}</Button>
        </DialogFooter>
      </>
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("确认要写入的服务")}</DialogTitle>
        <DialogDescription>{t("不会覆盖任何未勾选的文件。")}</DialogDescription>
      </DialogHeader>
      <div className="grid max-h-[60vh] gap-3 overflow-y-auto pr-1">
        {error && <p className="text-sm text-destructive">{t(error)}</p>}
        {!data ? (
          !error && <Skeleton className="h-16" />
        ) : conflicts.length > 0 ? (
          <div role="alert" className="grid gap-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs">
            <p className="flex items-center gap-2 font-medium text-destructive">
              <AlertTriangleIcon className="size-4 shrink-0" /> {t("端口冲突：gideon 无法同时启动这些服务")}
            </p>
            <ul className="list-inside list-disc">
              {conflicts.map((c) => (
                <li key={`${c.port} ${c.file} ${c.other}`}>{t("端口 {port}：{file} 与 {other}", { ...c })}</li>
              ))}
            </ul>
            <p className="text-muted-foreground">{t("请停用其中一个，或在添加后修改监听地址。")}</p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t("没有端口冲突")}</p>
        )}
        <ul className="divide-y rounded-lg border">
          {chosen.map((d) => {
            const old = existing.get(d.file)
            const on = overwrite.has(d.file)
            return (
              <li key={d.file} className="flex items-center gap-3 px-3 py-2">
                <span className="grid min-w-0 flex-1">
                  <code className="truncate text-xs">{d.file}</code>
                  <span className="text-xs text-muted-foreground">
                    {!old
                      ? d.description
                      : !on
                        ? t("保留现有文件")
                        : old.enabled
                          ? t("替换现有内容；文件中的密钥会保留")
                          : t("替换现有内容；文件中的密钥会保留，服务仍保持停用")}
                  </span>
                </span>
                <code className="text-xs">{d.address}</code>
                {old ? (
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      className="size-3.5 accent-primary"
                      aria-label={t("覆盖 {file}", { file: d.file })}
                      checked={on}
                      onChange={(e) => setOverwrite(toggled(overwrite, [d.file], e.target.checked))}
                    />
                    {t("覆盖")}
                  </label>
                ) : (
                  <Badge variant="outline">{t("新建")}</Badge>
                )}
              </li>
            )
          })}
        </ul>
        <p className="text-xs text-muted-foreground">
          {t("其中的密钥均为合成的 EXAMPLE 值。可以换成你自己的诱饵令牌，切勿使用真实凭据。")}
        </p>
        <p className="text-xs text-muted-foreground">{t("写入后需要重启 gideon 才会生效。")}</p>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => setReview(false)}>{t("返回")}</Button>
        <Button disabled={!writing.length || busy} onClick={write}>{t("写入 {n} 个服务", { n: writing.length })}</Button>
      </DialogFooter>
    </>
  )
}
