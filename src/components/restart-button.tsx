"use client"

import { useState } from "react"
import { AlertTriangleIcon, RotateCwIcon } from "lucide-react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { useT } from "@/components/i18n"
import { useUnsavedLabels } from "@/components/unsaved"
import { useApi } from "@/lib/fetcher"
import { requestRestart } from "@/lib/restart"

/** Applies saved config by restarting gideon (only shown when the server supports it). */
export function RestartButton() {
  const { data } = useApi<{ available: boolean }>("/api/gideon/restart")
  const [busy, setBusy] = useState(false)
  const unsaved = useUnsavedLabels()
  const t = useT()
  if (!data?.available) return null

  const restart = async () => {
    setBusy(true)
    try {
      await requestRestart()
      toast.success(t("已请求重启 gideon"), { description: t("几秒后新配置生效") })
    } catch (e) {
      toast.error(t("重启失败"), { description: t((e as Error).message) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="outline" disabled={busy} />}>
        <RotateCwIcon /> {t("应用并重启")}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{unsaved.length ? t("有未保存的更改") : t("重启 gideon？")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("重新加载所有已保存的配置。重启期间（几秒）蜜罐端口不可用，进行中的会话会断开。")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {unsaved.length > 0 && (
          <div role="alert" className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
            <AlertTriangleIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="grid min-w-0 gap-1">
              <p>{t("这些更改还没有保存，重启后不会生效。请先取消并保存：")}</p>
              <ul className="list-inside list-disc wrap-anywhere">
                {unsaved.map((label, i) => <li key={i}>{label}</li>)}
              </ul>
            </div>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
          <AlertDialogAction variant={unsaved.length ? "destructive" : "default"} onClick={restart}>
            {unsaved.length ? t("不保存，直接重启") : t("重启")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
