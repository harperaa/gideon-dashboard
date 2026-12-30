"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { CoreSectionCard } from "@/components/core-section-card"
import { SavedContext } from "@/components/masked-input"
import { PageHeader } from "@/components/page-header"
import { MaskingCard } from "@/components/masking-card"
import { OpenctiCard } from "@/components/opencti-card"
import { OtxCard } from "@/components/otx-card"
import { PurgeIdentifiersCard } from "@/components/purge-identifiers-card"
import { RestartButton } from "@/components/restart-button"
import { SecretField, SwitchField, TextField } from "@/components/form-fields"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useT } from "@/components/i18n"
import { useUnsaved } from "@/components/unsaved"
import { CORE_FORM, coreProblems, getSetting, setSetting, typedCredentials, type EnvOnlyKey } from "@/lib/core-fields"
import { api } from "@/lib/fetcher"
import { shown } from "@/lib/mask"
import type { CoreConfig, CoreSections, SecretStatus } from "@/lib/types"

interface CoreResponse {
  envKeys: Record<EnvOnlyKey, boolean> | null
  config: CoreConfig
  raw: string
  path: string
}

export default function SettingsPage() {
  const [data, setData] = useState<CoreResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [cfg, setCfg] = useState<CoreConfig | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saves, setSaves] = useState(0)
  const t = useT()

  useEffect(() => {
    api<CoreResponse>("/api/config/core")
      .then((r) => {
        setData(r)
        setCfg(r.config)
      })
      .catch((e) => setLoadError((e as Error).message))
  }, [])
  useUnsaved(dirty, t("核心配置"))

  /** Immutable update of a nested section of `core`; other keys are kept. */
  function update<S extends keyof CoreSections>(section: S, patch: Partial<CoreSections[S]>) {
    setCfg((c) => c && { ...c, core: { ...c.core, [section]: { ...c.core[section], ...patch } } })
    setDirty(true)
  }

  const problems = cfg ? [...typedCredentials(cfg.core), ...coreProblems(cfg.core)] : []

  const save = async () => {
    if (problems.length) {
      const [p] = problems
      toast.error(t("保存失败"), { description: `core.${p.path}: ${t(p.message, p.vars)}` })
      return
    }
    setSaving(true)
    try {
      const r = await api<CoreResponse>("/api/config/core", { method: "PUT", body: JSON.stringify({ config: cfg }) })
      setData(r)
      setCfg(r.config)
      setDirty(false)
      setSaves((n) => n + 1)
      toast.success(t("核心配置已保存"), { description: t("点击「应用并重启」使其生效") })
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
    } finally {
      setSaving(false)
    }
  }

  const c = cfg?.core
  const rabbit = c?.tracings["rabbit-mq"]

  return (
    <>
      <PageHeader title={t("核心配置")} description={data ? shown(data.path) : "gideon.yaml"}>
        <RestartButton />
        <Button onClick={save} disabled={!dirty || saving}>
          <SaveIcon /> {t("保存")}
        </Button>
      </PageHeader>

      <div className="grid max-w-4xl gap-4 p-4 md:p-6">
        {!c ? (
          loadError ? <p className="text-sm text-destructive">{t(loadError)}</p> : <Skeleton className="h-96" />
        ) : (
          <SavedContext value={saves}>
            {/* Read-only: it is chosen on the Services page, and saving this form keeps it. */}
            <Card>
              <CardHeader>
                <CardTitle>{t("公司画像")}</CardTitle>
                <CardDescription className="flex flex-wrap gap-x-2">
                  <code>core.persona.name</code>
                  <span className="text-foreground">{shown(String(getSetting(c, "persona.name") || t("无")))}</span>
                  <Link href="/services" className="underline underline-offset-4 hover:text-foreground">
                    {t("在「服务」页面选择")}
                  </Link>
                </CardDescription>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t("日志")}</CardTitle>
                <CardDescription>{t("事件以 JSON 行写入日志文件，本仪表盘也从这里读取数据")}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <TextField
                  label={t("日志文件路径")}
                  yamlKey="logging.logsPath"
                  mono
                  value={c.logging.logsPath}
                  onChange={(v) => update("logging", { logsPath: v })}
                  placeholder="./logs"
                  hint={t("相对路径以 GIDEON_DIR 为基准；也可用 GIDEON_LOG_FILE 环境变量覆盖")}
                />
                <div className="grid gap-3 md:grid-cols-3">
                  <SwitchField label={t("调试日志")} yamlKey="debug" checked={c.logging.debug} onChange={(v) => update("logging", { debug: v })} />
                  <SwitchField label={t("记录调用位置")} yamlKey="debugReportCaller" checked={c.logging.debugReportCaller} onChange={(v) => update("logging", { debugReportCaller: v })} />
                  <SwitchField label={t("禁用时间戳")} yamlKey="logDisableTimestamp" checked={c.logging.logDisableTimestamp} onChange={(v) => update("logging", { logDisableTimestamp: v })} />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Prometheus</CardTitle>
                <CardDescription>{t("暴露事件计数指标供 Prometheus 抓取")}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <SwitchField label={t("启用")} yamlKey="prometheus.enabled" checked={c.prometheus.enabled} onChange={(v) => update("prometheus", { enabled: v })} />
                {c.prometheus.enabled && (
                  <div className="grid gap-3 md:grid-cols-2">
                    <TextField label={t("监听端口")} yamlKey="port" mono value={c.prometheus.port} onChange={(v) => update("prometheus", { port: v ?? "" })} placeholder=":2112" />
                    <TextField label={t("路径")} yamlKey="path" mono value={c.prometheus.path} onChange={(v) => update("prometheus", { path: v ?? "" })} placeholder="/metrics" />
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>RabbitMQ</CardTitle>
                <CardDescription>{t("把每个事件以 JSON 发布到 “event” 队列")}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <SwitchField label={t("启用")} yamlKey="tracings.rabbit-mq.enabled" checked={rabbit?.enabled} onChange={(v) => update("tracings", { "rabbit-mq": { ...rabbit!, enabled: v } })} />
                <SecretField label={t("连接 URI")} yamlKey="uri" status={rabbit?.uri as SecretStatus | undefined} />
              </CardContent>
            </Card>

            {CORE_FORM.map((section) => (
              <CoreSectionCard
                key={section.title}
                section={section}
                core={c}
                problems={problems}
                envKeys={data?.envKeys ?? null}
                onChange={(path, value) => {
                  setCfg((prev) => prev && { ...prev, core: setSetting(prev.core, path, value) })
                  setDirty(true)
                }}
              />
            ))}
          </SavedContext>
        )}
        {/* Saved separately from gideon.yaml; they need no restart. */}
        <MaskingCard />
        <PurgeIdentifiersCard />
        <OtxCard />
        <OpenctiCard />
      </div>
    </>
  )
}
