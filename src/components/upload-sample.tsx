"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { LoaderCircleIcon, TriangleAlertIcon, UploadIcon } from "lucide-react"
import { ArtifactCard } from "@/components/artifacts"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { artifactSize } from "@/lib/artifacts"
import { request, TimeoutError, useApi } from "@/lib/fetcher"
import type { CoreConfig } from "@/lib/types"
import { FILENAME_HEADER, readUploadResult, UPLOAD_ERRORS, UPLOAD_TYPE, uploadLimit, type UploadFailure, type UploadResult } from "@/lib/upload"

/** Percent-encoded, because header values can't hold every character. "" for a name that can't be encoded. */
function encodeName(name: string) {
  try {
    return encodeURIComponent(name)
  } catch {
    return "" // a lone surrogate
  }
}

/**
 * Sends a file of the operator to gideon's quarantine, through the dashboard's own API.
 * Hidden when that isn't set up. The file is treated as live malware: the page only holds
 * the File object, and never reads, previews or links its content.
 */
export function UploadSample({ onUploaded }: { onUploaded?: () => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const { data } = useApi<{ enabled: boolean; ready: boolean }>("/api/artifacts/upload")
  if (!data?.enabled) return null
  return (
    // Only the buttons and Escape close it: a stray click must not cancel an upload.
    <Dialog open={open} onOpenChange={setOpen} disablePointerDismissal>
      <DialogTrigger render={<Button variant="outline" />}>
        <UploadIcon /> {t("上传样本")}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <UploadForm ready={data.ready} onUploaded={onUploaded} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  )
}

interface Outcome {
  name: string
  result?: UploadResult
  error?: string
}

function UploadForm({ ready, onUploaded, onClose }: { ready: boolean; onUploaded?: () => void; onClose: () => void }) {
  const t = useT()
  const core = useApi<{ config: CoreConfig }>("/api/config/core")
  // The server uses gideon's default as well when it can't read the configuration.
  const limit = core.data || core.error ? uploadLimit(core.data?.config?.core) : null
  const [file, setFile] = useState<File | null>(null)
  const [round, setRound] = useState(0)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  const problem = !file || limit === null ? null : file.size === 0 ? t("文件为空") : file.size > limit ? t(UPLOAD_ERRORS.too_large) : null
  const canSend = ready && !busy && !!file && limit !== null && !problem

  async function send() {
    if (!canSend || !file) return
    const ac = new AbortController()
    pending.current = ac
    setBusy(true)
    setOutcome(null)
    let next: Outcome
    try {
      const { res, body } = await request("/api/artifacts/upload", {
        method: "POST",
        headers: { "Content-Type": UPLOAD_TYPE, [FILENAME_HEADER]: encodeName(file.name) },
        signal: ac.signal,
        body: file,
        // The server allows itself up to 160 s; the rest is for sending at 100 kB/s.
        timeoutMs: 180_000 + Math.ceil(file.size / 100),
      })
      const result = readUploadResult(res.ok ? body : (body as Partial<UploadFailure> | null)?.result) ?? undefined
      next = { name: file.name, result, ...(res.ok && result ? {} : { error: failureText(body as Partial<UploadFailure> | null) }) }
    } catch (e) {
      next = { name: file.name, error: e instanceof TimeoutError ? e.message : t(UPLOAD_ERRORS.unreachable) }
    }
    if (ac.signal.aborted) return // the dialog was closed
    setOutcome(next)
    setBusy(false)
    if (next.result) {
      setFile(null)
      setRound((n) => n + 1)
      onUploaded?.()
    }
  }

  function failureText(f: Partial<UploadFailure> | null) {
    const message = f?.code && Object.hasOwn(UPLOAD_ERRORS, f.code) ? t(UPLOAD_ERRORS[f.code]) : (f?.error ?? t(UPLOAD_ERRORS.unreachable))
    return f?.retryAfter ? message + " " + t("（{n} 秒后可重试）", { n: f.retryAfter }) : message
  }

  const result = outcome?.result
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("上传样本")}</DialogTitle>
        <DialogDescription>{t("将一个文件放入 gideon 的隔离目录，供以后分析。文件只会被计算哈希并存储")}</DialogDescription>
      </DialogHeader>

      <p className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
        <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
        {t("文件会被视为活动的恶意软件：不会预览或打开。请只上传你有权保存的样本，不要在工作站上打开它")}
      </p>

      {outcome && (
        <div data-slot="upload-outcome" aria-live="polite" className="min-w-0 space-y-2">
          {outcome.error ? (
            <p role="alert" className="text-sm text-destructive">{outcome.error}</p>
          ) : (
            <p className="text-sm">{result?.duplicate ? t("隔离目录中已有相同内容的文件") : t("文件已放入隔离目录")}</p>
          )}
          {result && (
            <>
              <ArtifactCard
                artifact={{ ...result, source: "", truncated: null, other: [[t("文件名"), outcome.name]] }}
                header={<Badge variant="outline" className="text-[11px]">{result.duplicate ? t("重复文件") : t("新文件")}</Badge>}
              />
              <div className="flex flex-wrap items-center gap-2">
                {/* The hash was checked to be 64 hex digits. */}
                <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/artifacts?q=${result.sha256}`} onClick={onClose} />}>
                  {t("在捕获文件中查看")}
                </Button>
                <span className="text-xs text-muted-foreground">{t("记录可能需要几秒才会出现")}</span>
              </div>
            </>
          )}
        </div>
      )}

      <div className="min-w-0 space-y-1.5">
        <Input
          // A new input after each upload: the browser keeps the old choice otherwise.
          key={round}
          type="file"
          aria-label={t("样本文件")}
          aria-invalid={!!problem}
          disabled={!ready || busy}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null)
            setOutcome(null)
          }}
        />
        {file && (
          <p className="font-mono text-xs break-all">
            <Printable text={file.name} /> · {artifactSize(file.size)}
          </p>
        )}
        <p className={`text-xs ${!ready || problem ? "text-destructive" : "text-muted-foreground"}`}>
          {!ready ? t("上传配置有误，请检查服务端的 GIDEON_UPLOAD_URL 和 GIDEON_UPLOAD_TOKEN") : problem}
          {ready && problem && " "}
          {ready && limit !== null && t("大小上限：{size}", { size: artifactSize(limit) })}
        </p>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {busy ? t("取消") : t("关闭")}
        </Button>
        <Button type="button" disabled={!canSend} aria-busy={busy} onClick={() => void send()}>
          {busy ? <LoaderCircleIcon className="animate-spin" /> : <UploadIcon />} {busy ? t("上传中…") : t("上传")}
        </Button>
      </DialogFooter>
    </>
  )
}
