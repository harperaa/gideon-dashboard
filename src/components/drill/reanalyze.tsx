"use client"

import { useState } from "react"
import { RotateCwIcon } from "lucide-react"
import { useT } from "@/components/i18n"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { REANALYZE_ERRORS, type ReanalyzeErrorCode, type ReanalyzeFailure } from "@/lib/analyst"
import { request, TimeoutError, useApi } from "@/lib/fetcher"

/** How the last request ended. */
type Outcome = { code: "queued" | ReanalyzeErrorCode; retryAfter?: number } | { error: string }

/**
 * Has gideon analyse a stored file again, after a confirmation: it can cost a request to
 * the model. The result is a new event in the log, so the panel waits for it (`waiting`, from
 * `onQueued` until it is there). Hidden unless the analyst is set up.
 */
export function Reanalyze({ sha256, waiting, onQueued }: { sha256: string; waiting: boolean; onQueued: () => void }) {
  const t = useT()
  const { data } = useApi<{ enabled: boolean; ready: boolean }>("/api/analyst/ask")
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  if (!data?.enabled || !data.ready) return null

  async function run() {
    setConfirming(false)
    setBusy(true)
    setOutcome(null)
    let next: Outcome
    try {
      const { res, body } = await request(`/api/analyst/artifacts/${sha256}/reanalyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
      const f = body as Partial<ReanalyzeFailure> | null
      if (res.status === 202) next = { code: "queued" }
      else if (f?.code && Object.hasOwn(REANALYZE_ERRORS, f.code)) next = { code: f.code, retryAfter: f.retryAfter }
      else next = { error: f?.error ?? t(REANALYZE_ERRORS.unreachable) }
    } catch (e) {
      next = { error: e instanceof TimeoutError ? e.message : t(REANALYZE_ERRORS.unreachable) }
    }
    setBusy(false)
    setOutcome(next)
    if ("code" in next && (next.code === "queued" || next.code === "in_progress")) onQueued()
  }

  const code = outcome && "code" in outcome ? outcome.code : null
  const pending = code === "queued" || code === "in_progress"
  const unsupported = code === "unsupported"
  let note = ""
  if (outcome && "error" in outcome) note = outcome.error
  else if (code === "queued") note = waiting ? t("已排队；结果会显示在此处") : ""
  else if (code === "in_progress") note = waiting ? t(REANALYZE_ERRORS.in_progress) : ""
  else if (code) note = t(REANALYZE_ERRORS[code]) + (outcome && "retryAfter" in outcome && outcome.retryAfter ? " " + t("（{n} 秒后可重试）", { n: outcome.retryAfter }) : "")

  return (
    <div data-slot="reanalyze" className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button type="button" size="sm" variant="outline" disabled={busy || waiting || unsupported} onClick={() => setConfirming(true)}>
        <RotateCwIcon /> {busy ? t("请求中…") : t("重新分析")}
      </Button>
      {note && (
        <p role={pending || unsupported ? "status" : "alert"} className={`text-xs ${pending || unsupported ? "text-muted-foreground" : "text-destructive"}`}>
          {note}
        </p>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("请 gideon 重新分析此文件？")}</AlertDialogTitle>
            <AlertDialogDescription>{t("分析模型得到的是文件的静态报告，而不是文件本身。")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void run()}>{t("重新分析")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
