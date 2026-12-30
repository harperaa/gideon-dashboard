"use client"

import { useState } from "react"
import { toast } from "sonner"
import { Field } from "@/components/form-fields"
import { useLocale, useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { api, useApi } from "@/lib/fetcher"
import { relTime } from "@/lib/format"
import { BROKEN_ENTRIES, OTX_PROBLEMS, type OtxStatus, type OtxTest } from "@/lib/otx"

const URL_PATH = "/api/config/otx"
const RESULTS: Record<OtxTest, string> = {
  ok: "OTX 接受了此 Key",
  rejected: "OTX 拒绝了此 Key",
  limited: "OTX 要求稍后再试",
  unavailable: "OTX 没有响应",
  invalid: "OTX 的回答无法识别",
  off: "没有发送请求：请先解决列出的问题",
}

/** Core config page: the API key for AlienVault OTX, and why nothing is sent to it. The key only ever goes in. */
export function OtxCard() {
  const t = useT()
  const locale = useLocale()
  const { data: status, error, setData } = useApi<OtxStatus>(URL_PATH, 30_000)
  const [key, setKey] = useState("")
  const [replacing, setReplacing] = useState(false)
  const [busy, setBusy] = useState(false)

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    try {
      await work()
    } catch (e) {
      toast.error(t("请求失败"), { description: t((e as Error).message) })
    } finally {
      setBusy(false)
    }
  }
  const post = <T,>(body: object) => api<T>(URL_PATH, { method: "POST", body: JSON.stringify(body) })
  const save = () => run(async () => {
    setData(await post<OtxStatus>({ action: "set", key }))
    setKey("")
    setReplacing(false)
    toast.success(t("Key 已保存"))
  })
  const remove = () => run(async () => {
    setData(await post<OtxStatus>({ action: "remove" }))
    setKey("")
    setReplacing(false)
    toast.success(t("Key 已移除，不再发送任何请求"))
  })
  const test = () => run(async () => {
    const { result, status: now } = await post<{ result: OtxTest; status: OtxStatus }>({ action: "test" })
    setData(now)
    if (result === "ok") toast.success(t(RESULTS.ok))
    else toast.error(t(RESULTS[result]))
  })

  const blocked = !!status?.problems.length
  const broken = (Object.keys(BROKEN_ENTRIES) as (keyof typeof BROKEN_ENTRIES)[]).filter((where) => status?.broken[where])
  const editing = status && (!status.set || replacing)
  return (
    <Card>
      <CardHeader>
        <CardTitle>AlienVault OTX</CardTitle>
        <CardDescription>
          {t("在来源 IP 旁显示它出现在多少个 OTX 脉冲中。设置 Key 后，日志中的公网来源 IP 会发送到 otx.alienvault.com 查询，文件哈希只在生成共享预览时发送；遮盖列表中的值从不发送。没有 Key 时不发送任何内容。")}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error && !status && <p className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
        {status && (
          <div role="status" className="grid gap-1 text-sm">
            <p>API Key: <span className="font-medium">{t(status.set ? "已设置" : "未设置")}</span></p>
            {blocked ? (
              <>
                <p className="text-destructive">{t("不会向 OTX 发送任何内容，原因：")}</p>
                <ul className="list-disc space-y-1 pl-5 text-xs">{status.problems.map((p) => <li key={p}>{t(OTX_PROBLEMS[p])}</li>)}</ul>
              </>
            ) : !broken.length && (
              <p className="text-xs text-muted-foreground">{t("遮盖列表正常，传感器的地址也已确认在其中。")}</p>
            )}
            {broken.length > 0 && (
              <>
                <p className="text-destructive">{t("有些条目看起来像写错的 IP 地址，因此原本要遮盖的地址没有被遮盖：")}</p>
                <ul className="list-disc space-y-1 pl-5 text-xs">{broken.map((where) => <li key={where}>{t(BROKEN_ENTRIES[where], { n: status.broken[where] })}</li>)}</ul>
              </>
            )}
            {status.set && status.paused && <p className="text-destructive">{t("OTX 拒绝了此 Key，查询已暂停。请测试或替换 Key。")}</p>}
            {status.set && !status.paused && !blocked && status.down && <p>{t("OTX 目前没有响应；继续显示上次的数量。")}</p>}
            {status.set && !status.paused && !blocked && status.retryAt && <p className="text-xs text-muted-foreground">{t("下次请求：{when}", { when: relTime(status.retryAt, locale) })}</p>}
          </div>
        )}
        {editing && (
          <form
            className="grid gap-2 sm:flex sm:items-end"
            onSubmit={(e) => {
              e.preventDefault()
              if (key) void save()
            }}
          >
            <Field label="OTX API Key" className="sm:flex-1" hint={t("只保存在服务器上，之后不会再显示")}>
              {(id) => <Input id={id} type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />}
            </Field>
            <Button type="submit" disabled={busy || !key} className="sm:mb-5.5">{t("保存 Key")}</Button>
          </form>
        )}
        {status?.set && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy || blocked} onClick={test}>{t("测试 Key")}</Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setReplacing(!replacing)
                setKey("")
              }}
            >
              {t(replacing ? "取消" : "替换 Key")}
            </Button>
            <Button size="sm" variant="destructive" disabled={busy} onClick={remove}>{t("移除 Key")}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
