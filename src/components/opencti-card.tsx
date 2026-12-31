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
import { OPENCTI_PROBLEMS, OPENCTI_RESULTS, SHARING_BLOCKS, type OpenctiResult, type OpenctiStatus } from "@/lib/opencti"

const URL_PATH = "/api/config/opencti"
const DAY = 24 * 60 * 60_000
/** A test asks four times. */
const TEST_MS = 60_000

/** Core config page: the OpenCTI server and its token, and why nothing is asked there. Both only ever go in. */
export function OpenctiCard() {
  const t = useT()
  const locale = useLocale()
  const { data: status, error, setData } = useApi<OpenctiStatus>(URL_PATH, 30_000)
  const [address, setAddress] = useState("")
  const [token, setToken] = useState("")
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
  const post = <T,>(body: object) => api<T>(URL_PATH, { method: "POST", body: JSON.stringify(body), timeoutMs: TEST_MS })
  const edit = (on: boolean) => {
    setReplacing(on)
    setAddress("")
    setToken("")
  }
  const askServer = async () => {
    const { result, status: now } = await post<{ result: OpenctiResult; status: OpenctiStatus }>({ action: "test" })
    setData(now)
    if (result === "ok") toast.success(t(OPENCTI_RESULTS.ok))
    else toast.error(t(OPENCTI_RESULTS[result]))
  }
  const save = () => run(async () => {
    const now = await post<OpenctiStatus>({ action: "set", token, ...(address && { address }) })
    setData(now)
    edit(false)
    toast.success(t("服务器和令牌已保存"))
    if (!now.problems.length) await askServer()
  })
  const remove = () => run(async () => {
    setData(await post<OpenctiStatus>({ action: "remove" }))
    edit(false)
    toast.success(t("服务器和令牌已移除，不再发送任何请求"))
  })

  const isSet = !!status?.set
  const blocked = !!status?.problems.length
  // Why the first test failed says more than that there was none.
  const problem = (status?.paused === "untested" && status.down) || (status?.paused ?? status?.down)
  const canSave = !!token && (isSet || !!address)
  return (
    <Card>
      <CardHeader>
        <CardTitle>OpenCTI</CardTitle>
        <CardDescription>
          {t("在来源 IP 和捕获文件旁显示你的 OpenCTI 对它们的了解。设置后，日志中的公网来源 IP 和文件的 SHA-256 会发送到该服务器查询；遮盖列表中的值从不发送。")}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error && !status && <p className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p>}
        {status && (
          <div role="status" className="grid gap-1 text-sm">
            <p>{t("服务器和令牌")}: <span className="font-medium">{t(isSet ? "已设置" : "未设置")}</span></p>
            {status.version && (
              <p>{t("OpenCTI 版本")}: <span className="font-medium tabular-nums">{status.version}</span>{!status.tested && <> ({t("此版本未经测试")})</>}</p>
            )}
            {isSet && status.expiresAt !== null && <Expiry at={status.expiresAt} />}
            {isSet && !blocked && !status.paused && <Sharing rights={status.sharing} />}
            {blocked ? (
              <>
                <p className="text-destructive">{t("不会向 OpenCTI 发送任何内容，原因：")}</p>
                <ul className="list-disc space-y-1 pl-5 text-xs">{status.problems.map((p) => <li key={p}>{t(OPENCTI_PROBLEMS[p])}</li>)}</ul>
              </>
            ) : isSet && problem ? (
              <>
                <p className={status.paused && status.paused !== "untested" ? "text-destructive" : undefined}>{t(OPENCTI_RESULTS[problem])}</p>
                {!status.paused && <p className="text-xs text-muted-foreground">{t("继续显示上次的结果。")}{status.retryAt && <> {t("下次请求：{when}", { when: relTime(status.retryAt, locale) })}</>}</p>}
              </>
            ) : null}
          </div>
        )}
        {status && (!isSet || replacing) && (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (canSave) void save()
            }}
          >
            <Field label={t("服务器地址")} hint={t(isSet ? "留空则保留现在的服务器。更换服务器时需要重新输入令牌" : "以 https:// 开头。像令牌一样隐藏，之后不会再显示")}>
              {(id) => <Input id={id} type="password" autoComplete="off" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value)} />}
            </Field>
            <Field label={t("API 令牌")} hint={t("只保存在服务器上，之后不会再显示")}>
              {(id) => <Input id={id} type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />}
            </Field>
            <p className="text-xs text-muted-foreground">{t("如果仪表盘部署在防火墙后面，可能需要先在那里允许新的服务器。内网地址默认被拒绝，只有服务器的环境可以允许。")}</p>
            <div><Button type="submit" size="sm" disabled={busy || !canSave}>{t("保存并测试")}</Button></div>
          </form>
        )}
        {isSet && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy || blocked} onClick={() => run(askServer)}>{t("测试连接")}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => edit(!replacing)}>{t(replacing ? "取消" : "替换令牌或服务器")}</Button>
            <Button size="sm" variant="destructive" disabled={busy} onClick={remove}>{t("移除服务器和令牌")}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

/** Whether the last test found what sharing needs. Lookups don't need any of it. */
function Sharing({ rights }: { rights: OpenctiStatus["sharing"] }) {
  const t = useT()
  const { blocks, canDelete } = rights ?? { blocks: ["unknown" as const], canDelete: null }
  return (
    <div className="grid gap-1">
      <p>{t("共享到 OpenCTI")}: <span className="font-medium">{t(blocks.length ? "不可用" : "可用")}</span></p>
      {(blocks.length > 0 || canDelete === false) && (
        <ul className="list-disc space-y-1 pl-5 text-xs">
          {blocks.map((b) => <li key={b}>{t(SHARING_BLOCKS[b])}</li>)}
          {canDelete === false && <li>{t("令牌缺少删除知识（Delete knowledge）的权限：共享的内容之后无法从这里移除。")}</li>}
        </ul>
      )}
      {!blocks.length && <p className="text-xs text-muted-foreground">{t("测试不会写入任何内容，因此无法检查服务器的排除列表、必填字段，以及此用户看不到的条目。")}</p>}
    </div>
  )
}

/** OpenCTI shows a token only once, so a new one is needed in time. */
function Expiry({ at }: { at: number }) {
  const t = useT()
  const locale = useLocale()
  const [now] = useState(Date.now)
  return (
    <p className={at - now < 14 * DAY ? "text-destructive" : undefined}>
      {t("令牌到期")}: <span className="font-medium">{new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(at)}</span> ({relTime(at, locale, now)})
    </p>
  )
}
