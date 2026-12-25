"use client"

import { useEffect, useState } from "react"
import { EraserIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { useT } from "@/components/i18n"
import { api } from "@/lib/fetcher"

const CATEGORIES = [
  { key: "ips", label: "IP 地址" },
  { key: "usernames", label: "用户名" },
  { key: "userAgents", label: "User-Agent" },
  { key: "strings", label: "文本子串" },
] as const

type Category = (typeof CATEGORIES)[number]["key"]
interface Counts {
  total: number
  byCategory: Record<Category, number>
}
interface Status {
  available: boolean
  reason: string | null
  trigger: boolean
  loki: boolean
}
interface Preview extends Status {
  token: string
  expiresAt: number
  logs: { current: Counts; rotated: Counts; files: number; skipped: number } | null
  logsError: string | null
  alerts: { entries: number; groups: Counts }
}
interface Result {
  alerts: { entries: number; groups: Counts }
  rawLogRequested: boolean
}

const CLI = "node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs --apply --writer-stopped"
/** Reads all log files, rotated ones too, which takes a while. */
const post = <T,>(body: object) => api<T>("/api/purge", { method: "POST", body: JSON.stringify(body), timeoutMs: 180_000 })

/** Sidebar footer item: preview and confirm removal of the owner's own test traffic. */
export function PurgeButton() {
  const t = useT()
  const [status, setStatus] = useState<Status | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    post<Status>({ action: "status" })
      .then(setStatus)
      .catch((e) => setStatus({ available: false, reason: (e as Error).message, trigger: false, loki: false }))
  }, [])

  const runPreview = async () => {
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      setPreview(await post<Preview>({ action: "preview" }))
    } catch (e) {
      setPreview(null)
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const confirm = async () => {
    if (!preview) return
    setBusy(true)
    setError(null)
    try {
      const r = await post<Result>({ action: "confirm", previewToken: preview.token })
      setResult(r)
      setPreview(null)
      toast.success(t("已清除仪表盘数据"))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) {
      setPreview(null)
      setResult(null)
      void runPreview()
    }
  }

  const disabled = !status?.available
  // Only "nothing to do" when the logs were actually scanned; otherwise the host may still find matches.
  const nothing =
    !!preview?.logs && preview.logs.current.total + preview.logs.rotated.total + preview.alerts.groups.total === 0

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            tooltip={disabled && status?.reason ? t(status.reason) : t("清除自己的测试数据")}
            disabled={disabled}
            aria-disabled={disabled}
            onClick={() => onOpenChange(true)}
          >
            <EraserIcon />
            <span>{t("清除自己的测试数据")}</span>
          </SidebarMenuButton>
          {disabled && status?.reason && (
            <p className="px-2 pb-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">{t(status.reason)}</p>
          )}
        </SidebarMenuItem>
      </SidebarMenu>

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("清除自己的测试数据")}</DialogTitle>
            <DialogDescription>
              {t("删除与标识符文件匹配的全部事件。标识符只在服务器上读取，这里只显示数量。")}
            </DialogDescription>
          </DialogHeader>

          {busy && !preview && !result && <p className="text-muted-foreground">{t("正在统计…")}</p>}
          {error && <p className="text-destructive">{t(error)}</p>}

          {preview && (
            <div className="grid gap-3">
              {preview.logsError ? (
                <p className="text-destructive">{t(preview.logsError)}</p>
              ) : null}
              <table className="w-full text-sm">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="text-left font-normal">{t("类别")}</th>
                    <th className="text-right font-normal">{t("当前日志")}</th>
                    <th className="text-right font-normal">{t("轮转日志")}</th>
                    <th className="text-right font-normal">{t("告警历史记录")}</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {CATEGORIES.map((c) => (
                    <tr key={c.key}>
                      <td>{t(c.label)}</td>
                      <td className="text-right">{preview.logs?.current.byCategory[c.key] ?? "–"}</td>
                      <td className="text-right">{preview.logs?.rotated.byCategory[c.key] ?? "–"}</td>
                      <td className="text-right">{preview.alerts.groups.byCategory[c.key]}</td>
                    </tr>
                  ))}
                  <tr className="border-t font-medium">
                    <td>{t("合计（去重）")}</td>
                    <td className="text-right">{preview.logs?.current.total ?? "–"}</td>
                    <td className="text-right">{preview.logs?.rotated.total ?? "–"}</td>
                    <td className="text-right">{preview.alerts.groups.total}</td>
                  </tr>
                </tbody>
              </table>
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                {preview.logs && (
                  <li>
                    {t("已扫描 {files} 个日志文件，跳过 {skipped} 个（符号链接或不支持的压缩格式）。", {
                      files: preview.logs.files,
                      skipped: preview.logs.skipped,
                    })}
                  </li>
                )}
                <li>{t("告警历史：删除匹配的告警分组；分组全部匹配的告警记录整条删除（{entries} 条）。", { entries: preview.alerts.entries })}</li>
                <li>
                  {preview.trigger
                    ? t("原始日志：确认后由宿主机停止 gideon、清除日志并重新启动。")
                    : t("原始日志：未配置 GIDEON_PURGE_TRIGGER，请在宿主机上停止 gideon 后运行命令行工具。")}
                </li>
                {preview.loki && <li>{t("Loki 中的数据不会被清除，需要使用 Loki 的删除 API 并配置保留策略。")}</li>}
              </ul>
              {nothing && <p>{t("没有匹配的数据。")}</p>}
            </div>
          )}

          {result && (
            <div className="grid gap-2">
              <p>
                {t("已从告警历史删除 {groups} 个告警分组（{entries} 条记录），并刷新了缓存。", {
                  groups: result.alerts.groups.total,
                  entries: result.alerts.entries,
                })}
              </p>
              {result.rawLogRequested ? (
                <p>{t("已请求清除原始日志；由宿主机完成。")}</p>
              ) : (
                <>
                  <p>{t("请在宿主机上停止 gideon 后运行命令行工具清除原始日志：")}</p>
                  <code className="block rounded bg-muted p-2 text-xs break-all">{CLI}</code>
                </>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("关闭")}
            </Button>
            {!result && (
              <Button variant="destructive" disabled={busy || !preview || !!nothing} onClick={confirm}>
                {t("确认删除")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
