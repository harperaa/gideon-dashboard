"use client"

import { useState } from "react"
import { RotateCwIcon } from "lucide-react"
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
import { api, useApi } from "@/lib/fetcher"

/** Applies saved config by restarting gideon (only shown when the server supports it). */
export function RestartButton() {
  const { data } = useApi<{ available: boolean }>("/api/gideon/restart")
  const [busy, setBusy] = useState(false)
  const t = useT()
  if (!data?.available) return null

  const restart = async () => {
    setBusy(true)
    try {
      await api("/api/gideon/restart", { method: "POST" })
      toast.success(t("已请求重启 gideon"), { description: t("几秒后新配置生效") })
    } catch (e) {
      toast.error(t((e as Error).message))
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
          <AlertDialogTitle>{t("重启 gideon？")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("重新加载所有已保存的配置。重启期间（几秒）蜜罐端口不可用，进行中的会话会断开。")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
          <AlertDialogAction onClick={restart}>{t("重启")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
