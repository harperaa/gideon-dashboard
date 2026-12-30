"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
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
import { SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { useT } from "@/components/i18n"
import { useLiveEvents } from "@/components/live"
import { api, useApi } from "@/lib/fetcher"
import { linkForm } from "@/lib/mask-ref"
import { threadHref } from "@/lib/threads/types"
import { sumOf, totalOf, type KindCounts, type PurgeCount, type PurgePreview, type PurgeResult, type PurgeStatus } from "@/lib/purge/kinds"

const TYPES = { ips: "IP 地址", usernames: "用户名", userAgents: "User-Agent", strings: "文本子串" } as const

const CLI = "node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs --apply --confirmed --writer-stopped"
/** Live events come in bursts; the count follows once in this time. */
const LIVE_DELAY_MS = 5_000
/** Reads all log files, rotated ones too, which takes a while. */
const post = <T,>(body: object) => api<T>("/api/purge", { method: "POST", body: JSON.stringify(body), timeoutMs: 180_000 })

/** The number of records per place, for the tooltip and the popup. Never a value. */
export function PurgeBreakdown({ n }: { n: KindCounts }) {
  const t = useT()
  return (
    <ul className="tabular-nums">
      <li>{t("{n} 个事件（{sessions} 个会话）", { n: n.events, sessions: n.sessions })}</li>
      <li>{t("{n} 条告警记录", { n: n.alerts })}</li>
      <li>{t("{n} 处事件响应笔记", { n: n.notebook })}</li>
      {n.shared > 0 && <li>{t("{n} 条共享到 OTX 或 OpenCTI 的记录", { n: n.shared })}</li>}
      {n.files > 0 && <li>{t("保留：{n} 个捕获的文件，仍在 gideon 的隔离区中", { n: n.files })}</li>}
    </ul>
  )
}

/** Sidebar footer item: how much of one's own test traffic there is, and the popup that deletes it. */
export function PurgeButton() {
  const t = useT()
  const [status, setStatus] = useState<PurgeStatus | null>(null)
  const [open, setOpen] = useState(false)
  const { data: count, reload } = useApi<PurgeCount>("/api/purge/count", 60_000)

  useEffect(() => {
    post<PurgeStatus>({ action: "status" })
      .then(setStatus)
      .catch((e) => setStatus({ available: false, reason: (e as Error).message, logPurge: "unset", loki: false }))
  }, [])

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  useLiveEvents(() => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined
      void reload()
    }, LIVE_DELAY_MS)
  })

  const disabled = !status?.available
  return (
    <>
      <PurgeMenuItem count={count} disabled={disabled} reason={(disabled && status?.reason) || null} onOpen={() => setOpen(true)} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("清除自己的测试数据")}</DialogTitle>
            <DialogDescription>{t("从日志、告警历史和事件响应笔记中永久删除所选标识符的记录。")}</DialogDescription>
          </DialogHeader>
          {open && <PurgePanel onClose={() => setOpen(false)} onPurged={reload} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

/** The entry in the sidebar. The number is not shown at 0; on the narrow sidebar it is a dot. */
export function PurgeMenuItem({ count, disabled, reason, onOpen }: { count: PurgeCount | null; disabled: boolean; reason: string | null; onOpen: () => void }) {
  const t = useT()
  const label = t("清除自己的测试数据")
  const total = disabled ? 0 : (count?.total ?? 0)
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip={total && count ? { hidden: false, children: <div><p className="font-medium">{label}</p><PurgeBreakdown n={count} /></div> } : reason ? t(reason) : label}
          aria-label={total ? `${label} (${total})` : undefined}
          disabled={disabled}
          aria-disabled={disabled}
          onClick={onOpen}
        >
          <EraserIcon />
          <span className={total ? "pr-8" : undefined}>{label}</span>
        </SidebarMenuButton>
        {total > 0 && (
          <>
            <SidebarMenuBadge aria-hidden className="bg-primary/15">{total > 9999 ? "9999+" : total}</SidebarMenuBadge>
            <span aria-hidden className="pointer-events-none absolute top-1 right-1 hidden size-2 rounded-full bg-primary group-data-[collapsible=icon]:block" />
          </>
        )}
        {reason && <p className="px-2 pb-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">{t(reason)}</p>}
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

/** Shows what was found, and deletes what stays checked once it is confirmed. */
function PurgePanel({ onClose, onPurged }: { onClose: () => void; onPurged: () => void }) {
  const t = useT()
  const [preview, setPreview] = useState<PurgePreview | null>(null)
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set())
  const [result, setResult] = useState<PurgeResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let current = true
    post<PurgePreview>({ action: "preview" }).then(
      (p) => {
        if (!current) return
        setPreview(p)
        setChosen(new Set(p.rows.keys()))
      },
      (e) => current && setError((e as Error).message),
    )
    return () => {
      current = false
    }
  }, [])

  const confirm = async () => {
    if (!preview) return
    setBusy(true)
    setError(null)
    try {
      setResult(await post<PurgeResult>({ action: "confirm", previewToken: preview.token, selected: [...chosen] }))
      toast.success(t("已清除仪表盘数据"))
      onPurged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {!preview && !error && <p className="text-muted-foreground">{t("正在统计…")}</p>}
      {error && <p className="text-destructive">{t(error)}</p>}
      {preview && !result && <PurgeSelection preview={preview} chosen={chosen} onChange={setChosen} />}
      {result && <PurgeDone result={result} />}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {t("关闭")}
        </Button>
        {!result && (
          <Button variant="destructive" disabled={busy || !preview || preview.waiting || !chosen.size} onClick={confirm}>
            {t("确认删除")}
          </Button>
        )}
      </DialogFooter>
    </>
  )
}

export function PurgeSelection({ preview, chosen, onChange }: { preview: PurgePreview; chosen: ReadonlySet<number>; onChange: (next: ReadonlySet<number>) => void }) {
  const t = useT()
  const { rows, groups, log } = preview
  const sum = sumOf(groups, chosen)
  const anyShared = groups.some((g) => g.n.shared)
  const toggle = (i: number) => {
    const next = new Set(chosen)
    if (!next.delete(i)) next.add(i)
    onChange(next)
  }
  return (
    <div className="grid gap-3">
      {log.error && <p className="text-destructive">{t(log.error)}</p>}
      {preview.waiting && <p role="status">{t("上一次确认仍在等待宿主机清除日志。完成后或一小时后可再次确认。")}</p>}
      {preview.failed && <p role="alert" className="text-destructive">{t("上一次清除日志未完成：日志中可能仍有匹配的记录。请再次确认以重新清除。")}</p>}
      {rows.length ? (
        <>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={chosen.size === rows.length} onClick={() => onChange(new Set(rows.keys()))}>{t("全选")}</Button>
            <Button size="sm" variant="outline" disabled={!chosen.size} onClick={() => onChange(new Set())}>{t("全不选")}</Button>
          </div>
          <div className="max-h-[45vh] overflow-auto rounded border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-popover text-muted-foreground">
                <tr className="[&>th]:px-2 [&>th]:py-1 [&>th]:font-normal">
                  <th />
                  <th className="text-left">{t("标识符")}</th>
                  <th className="text-left">{t("类别")}</th>
                  <th className="text-right">{t("事件")}</th>
                  <th className="text-right">{t("告警历史记录")}</th>
                  <th className="text-right">{t("事件响应笔记")}</th>
                  {anyShared && <th className="text-right">{t("已共享")}</th>}
                  <th className="text-right">{t("合计（去重）")}</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {rows.map((row, i) => {
                  const n = sumOf(groups, new Set([i]))
                  return (
                    <tr key={i} className="border-t [&>td]:px-2 [&>td]:py-1">
                      <td>
                        <input type="checkbox" className="block size-4 accent-primary" checked={chosen.has(i)} onChange={() => toggle(i)} aria-label={t("选择 {name}", { name: row.value })} />
                      </td>
                      <td className="max-w-56 truncate font-mono text-xs">
                        <Link
                          href={row.type === "ips" ? threadHref(row.value) : `/events?${new URLSearchParams({ range: "all", q: linkForm(row.value) })}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline-offset-2 hover:underline"
                        >
                          {row.value}
                        </Link>
                      </td>
                      <td>{t(TYPES[row.type])}</td>
                      <td className="text-right">{log.error ? "–" : n.events}</td>
                      <td className="text-right">{n.alerts}</td>
                      <td className="text-right">{n.notebook}</td>
                      {anyShared && <td className="text-right">{n.shared}</td>}
                      <td className="text-right font-medium">{totalOf(n)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="text-sm" aria-live="polite">
            <p className="font-medium">{t("将删除 {n} 条记录（已选 {chosen}/{all} 个标识符）", { n: totalOf(sum), chosen: chosen.size, all: rows.length })}</p>
            <PurgeBreakdown n={sum} />
            {sum.shared > 0 && <p className="mt-1">{t("其中有内容已共享到 OTX 或 OpenCTI。确认后，仪表盘会先在此处删除，再请对方移除；其他人已复制的内容无法收回。")}</p>}
          </div>
        </>
      ) : (
        !log.error && <p>{t("没有匹配的数据。")}</p>
      )}
      <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
        {rows.length > 1 && <li>{t("匹配多个标识符的记录在每一行中都会计入，但在合计中只计一次；只要选中其中一个就会删除。")}</li>}
        {preview.more > 0 && <li>{t("还有 {n} 个标识符未显示；清除这些后再次打开即可看到。", { n: preview.more })}</li>}
        {preview.hostnames && <li>{t("列出的主机名会被遮盖，但不用于选择记录：攻击者也会发送它们。")}</li>}
        {!log.error && <li>{t("已扫描 {files} 个日志文件，跳过 {skipped} 个（符号链接或不支持的压缩格式）。", { files: log.read, skipped: log.skipped })}</li>}
        <li>{t("值或 IP 匹配的笔记条目会被移除；在其他文字中，标识符替换为 [purged]。")}</li>
        <li>
          {preview.logPurge === "requested"
            ? t("原始日志：确认后由宿主机停止 gideon、清除日志并重新启动。")
            : preview.logPurge === "manual"
              ? t("原始日志：仪表盘未获准通知宿主机（GIDEON_PURGE_TRIGGER 和 GIDEON_PURGE_TRIGGER_ENABLED），请在宿主机上停止 gideon 后运行命令行工具。")
              : t("原始日志：未配置 GIDEON_PURGE_FILE，因此无法清除；所选内容要通过它旁边的文件交给宿主机。")}
        </li>
        {preview.loki && <li>{t("Loki 中的数据不会被清除，需要使用 Loki 的删除 API 并配置保留策略。")}</li>}
      </ul>
    </div>
  )
}

function PurgeDone({ result }: { result: PurgeResult }) {
  const t = useT()
  const { purged, log, shared, opencti } = result
  return (
    <div className="grid gap-2">
      <p>{t("已删除 {alerts} 条告警记录和 {notebook} 处事件响应笔记，并刷新了缓存。", { alerts: purged.alerts, notebook: purged.notebook })}</p>
      {purged.files > 0 && <p>{t("保留：{n} 个捕获的文件，仍在 gideon 的隔离区中", { n: purged.files })}</p>}
      {shared === "removed" && <p>{t("OTX 已移除共享的内容。其他人已复制的内容无法收回。")}</p>}
      {(shared === "pending" || shared === "other_key") && (
        <p className="text-destructive">
          {t("OTX 尚未移除共享的内容；此处只保留了用于移除的编号。请在「共享」页面重试。其他人已复制的内容无法收回。")}{" "}
          {shared === "other_key" && t("其中有内容需要共享时所用 OTX 账户的 Key。请先在配置页设置它。")}{" "}
          <Link href="/share" className="underline underline-offset-4">{t("共享")}</Link>
        </p>
      )}
      {opencti === "removed" && <p>{t("OpenCTI 已移除共享的内容。其他人已复制的内容无法收回。")}</p>}
      {(opencti === "pending" || opencti === "other_server" || opencti === "left") && (
        <p className="text-destructive">
          {t(opencti === "left"
            ? "部分内容会留在或可能仍在 OpenCTI 上：他人已使用或更改，此用户已看不到，仍在服务器的回收站中，或其共享记录已在此期间删除。"
            : "OpenCTI 尚未移除共享的内容；此处只保留了用于移除的编号。请在「共享」页面重试。其他人已复制的内容无法收回。")}{" "}
          {opencti === "other_server" && t("其中有内容需要共享时所用的服务器和用户。请先在配置页设置它们。")}{" "}
          <Link href="/share" className="underline underline-offset-4">{t("共享")}</Link>
        </p>
      )}
      {log === "requested" && <p>{t("已请求清除原始日志；由宿主机完成。")}</p>}
      {log === "manual" && (
        <>
          <p>{t("请在一小时内在宿主机上停止 gideon 后运行命令行工具，只清除所选内容：")}</p>
          <code className="block rounded bg-muted p-2 text-xs break-all">{CLI}</code>
        </>
      )}
      {log === "unset" && <p>{t("原始日志：未配置 GIDEON_PURGE_FILE，因此无法清除；所选内容要通过它旁边的文件交给宿主机。")}</p>}
    </div>
  )
}
