"use client"

import { useState, type ReactNode } from "react"
import { AlertTriangleIcon, Building2Icon, RotateCwIcon, SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { useT } from "@/components/i18n"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useUnsaved } from "@/components/unsaved"
import { api, useApi } from "@/lib/fetcher"
import { shown } from "@/lib/mask"
import { usesPersona, type PersonaInfo, type PersonaState } from "@/lib/personas/types"
import { savePersonaAndRestart } from "@/lib/restart"
import type { ServiceFile } from "@/lib/types"

/** Selects the organization that all services pretend to belong to (core.persona.name). */
export function PersonaCard({ services }: { services: ServiceFile[] }) {
  const { data, error, setData } = useApi<PersonaState>("/api/config/persona")
  /** The choice while the picker is open; null when it is closed. */
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { data: restart } = useApi<{ available: boolean }>("/api/gideon/restart")
  const t = useT()
  useUnsaved(draft !== null && draft !== data?.name, t("公司画像"))

  if (error && !data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("公司画像")}</CardTitle>
          <CardDescription className="text-destructive">{t(error)}</CardDescription>
        </CardHeader>
      </Card>
    )
  }
  if (!data) return <Skeleton className="h-24" />

  const current = data.personas.find((p) => p.id === data.name)
  const custom = !!data.name && !current
  const choice = draft ?? data.name
  const orphans = choice || data.env ? [] : services.filter((s) => s.enabled && usesPersona(s.config)).map((s) => s.file)

  const saved = (s: PersonaState) => {
    setData(s)
    setDraft(null)
  }

  const save = async () => {
    setSaving(true)
    try {
      saved(await api<PersonaState>("/api/config/persona", { method: "PUT", body: JSON.stringify({ name: draft }) }))
      toast.success(t("公司画像已保存"), { description: t("点击「应用并重启」使其生效") })
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
    } finally {
      setSaving(false)
    }
  }

  /** One toast from start to end. It outlives the page, so leaving it does not lose the result. */
  const saveAndRestart = async () => {
    if (draft === null) return
    setSaving(true)
    const id = toast.loading(t("正在保存公司画像…"), { description: null })
    const r = await savePersonaAndRestart(draft, {
      saved,
      restarting: () => toast.loading(t("已保存，正在重启 gideon…"), { id, description: t("最多等待 60 秒") }),
    })
    setSaving(false)
    const end = { id, duration: 10_000 }
    if (r.kind === "live") {
      toast.success(r.state.env ? t("公司画像已保存，gideon 已重启") : t("公司画像已保存并生效"), {
        ...end,
        description: r.state.env
          ? t("gideon 的环境变量文件设置了 GIDEON_PERSONA_NAME，它优先于这里的选择。")
          : t("gideon 已重启，{total} 个服务中有 {started} 个已启动", { started: r.started, total: r.total }),
      })
    } else if (r.kind === "not-saved") {
      toast.error(t("公司画像未保存"), { ...end, description: t(r.reason) })
    } else if (r.kind === "restart-failed") {
      toast.error(t("已保存，但重启失败"), { ...end, description: t(r.reason) })
    } else {
      toast.warning(t("已保存，但 gideon 在 60 秒后仍未恢复"), { ...end, description: t("请在服务器上检查 gideon 的日志。") })
    }
  }

  const option = (id: string, title: string, children: ReactNode, disabled = false) => (
    <label
      key={id}
      className="flex cursor-pointer flex-col gap-2 rounded-lg border p-3 text-sm transition-colors hover:bg-muted/40 has-checked:border-primary has-checked:bg-muted/40 has-disabled:cursor-not-allowed has-disabled:opacity-60 has-focus-visible:ring-2 has-focus-visible:ring-ring"
    >
      <span className="flex items-center gap-2">
        <input
          type="radio"
          name="persona"
          className="accent-primary"
          aria-label={title}
          checked={choice === id}
          disabled={disabled}
          onChange={() => setDraft(id)}
        />
        <span className="font-medium">{title}</span>
        {id && title !== shown(id) &&<code className="ml-auto text-xs text-muted-foreground">{id}</code>}
      </span>
      {children}
    </label>
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <Building2Icon className="size-4" /> {t("公司画像")}
          <Badge variant={data.name ? "secondary" : "outline"}>{current ? current.company : shown(data.name) || t("无")}</Badge>
        </CardTitle>
        <CardDescription>
          {t("让所有服务看起来属于同一家虚构的公司：gideon 用它填写服务配置中留空的主机名、版本和横幅。服务自己的值始终优先。")}
        </CardDescription>
        {draft === null && (
          <CardAction>
            <Button variant="outline" size="sm" disabled={saving} onClick={() => setDraft(data.name)}>
              {t(data.name ? "更换画像" : "选择画像")}
            </Button>
          </CardAction>
        )}
      </CardHeader>

      {(data.env || data.overrides.length > 0 || orphans.length > 0) && (
        <CardContent className="grid gap-2">
          {data.env && <Warning>{t("gideon 的环境变量文件设置了 GIDEON_PERSONA_NAME，它优先于这里的选择。")}</Warning>}
          {data.overrides.length > 0 && (
            <Warning>
              {t("gideon.yaml 中的 core.persona.overrides 会替换画像的这些值：{keys}。删除它们之前不能选择「无」。", { keys: shown(data.overrides.join(", ")) })}
            </Warning>
          )}
          {orphans.length > 0 && (
            <Warning>
              {t("这些已启用的服务使用了 Persona 变量，没有画像时 gideon 无法启动：{files}", { files: orphans.join(", ") })}
            </Warning>
          )}
        </CardContent>
      )}

      {draft !== null && (
        <>
          <CardContent>
            <fieldset disabled={saving} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <legend className="sr-only">{t("公司画像")}</legend>
              {option(
                "",
                t("无"),
                <p className="text-xs text-muted-foreground">{t("每个服务只使用自己配置文件中的值。")}</p>,
                data.overrides.length > 0,
              )}
              {custom &&
                option(
                  data.name,
                  shown(data.name),
                  <p className="text-xs text-muted-foreground">
                    {t("不是内置画像：gideon 从 core.persona.directory 读取它。换成其他画像后，只能在 gideon.yaml 中重新选择它。")}
                  </p>,
                )}
              {data.personas.map((p) => option(p.id, p.company, <PersonaPreview persona={p} />))}
            </fieldset>
          </CardContent>
          <CardFooter className="flex-wrap justify-end gap-2">
            {restart?.available && <p className="mr-auto text-xs text-muted-foreground">{t("重启期间（几秒）蜜罐端口不可用，进行中的会话会断开。")}</p>}
            <Button variant="outline" disabled={saving} onClick={() => setDraft(null)}>{t("取消")}</Button>
            <Button variant={restart?.available ? "outline" : "default"} disabled={saving || draft === data.name} onClick={save}>
              <SaveIcon /> {restart?.available ? t("仅保存") : t("保存")}
            </Button>
            {restart?.available && (
              <Button disabled={saving || draft === data.name} onClick={saveAndRestart}>
                <RotateCwIcon /> {t("保存并重启")}
              </Button>
            )}
          </CardFooter>
        </>
      )}
    </Card>
  )
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-400">
      <AlertTriangleIcon className="mt-px size-3.5 shrink-0" /> <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  )
}

/** The values gideon fills in where a service has none. */
export function PersonaPreview({ persona: p }: { persona: PersonaInfo }) {
  const t = useT()
  const v = p.versions
  const rows: [string, string][] = [
    [t("主机名"), p.hostname],
    [t("域名"), p.domain],
    [t("操作系统"), p.os],
    ["SSH", v.ssh],
    ["HTTP", v.http],
    ["FTP", v.ftp],
    ["Telnet", v.telnet],
    ["MySQL", v.mysql],
    ["PostgreSQL", v.postgresql],
    ["Redis", v.redis],
    ["SQL Server", v.mssql],
  ]
  return (
    <>
      <span className="text-xs text-muted-foreground">{p.description}</span>
      <dl className="mt-auto grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  )
}
