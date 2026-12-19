"use client"

import { useEffect, useState } from "react"
import { SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { PageHeader } from "@/components/page-header"
import { RestartButton } from "@/components/restart-button"
import { SwitchField, TextField } from "@/components/form-fields"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useT } from "@/components/i18n"
import { api } from "@/lib/fetcher"
import type { CoreConfig } from "@/lib/types"

interface CoreResponse {
  config: CoreConfig
  raw: string
  path: string
}

export default function SettingsPage() {
  const [data, setData] = useState<CoreResponse | null>(null)
  const [cfg, setCfg] = useState<CoreConfig | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const t = useT()

  useEffect(() => {
    api<CoreResponse>("/api/config/core").then((r) => {
      setData(r)
      setCfg(r.config)
    })
  }, [])

  /** Immutable update of a nested section of `core`. */
  function update<S extends keyof CoreConfig["core"]>(section: S, patch: Partial<CoreConfig["core"][S]>) {
    setCfg((c) => c && { core: { ...c.core, [section]: { ...c.core[section], ...patch } } })
    setDirty(true)
  }

  const save = async () => {
    setSaving(true)
    try {
      const r = await api<CoreResponse>("/api/config/core", { method: "PUT", body: JSON.stringify({ config: cfg }) })
      setData(r)
      setCfg(r.config)
      setDirty(false)
      toast.success(t("核心配置已保存"), { description: t("点击「应用并重启」使其生效") })
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
    } finally {
      setSaving(false)
    }
  }

  const c = cfg?.core
  const rabbit = c?.tracings["rabbit-mq"]
  const cloud = c?.["beelzebub-cloud"]

  return (
    <>
      <PageHeader title={t("核心配置")} description={data?.path ?? "gideon.yaml"}>
        <RestartButton />
        <Button onClick={save} disabled={!dirty || saving}>
          <SaveIcon /> {t("保存")}
        </Button>
      </PageHeader>

      <div className="grid max-w-4xl gap-4 p-4 md:p-6">
        {!c ? (
          <Skeleton className="h-96" />
        ) : (
          <>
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
                {rabbit?.enabled && (
                  <TextField label={t("连接 URI")} yamlKey="uri" mono type="password" value={rabbit.uri} onChange={(v) => update("tracings", { "rabbit-mq": { ...rabbit, uri: v ?? "" } })} placeholder="amqp://guest:guest@localhost:5672/" />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Beelzebub Cloud</CardTitle>
                <CardDescription>{t("上报事件到 Beelzebub Cloud")}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <SwitchField label={t("启用")} yamlKey="beelzebub-cloud.enabled" checked={cloud?.enabled} onChange={(v) => update("beelzebub-cloud", { enabled: v })} />
                {cloud?.enabled && (
                  <div className="grid gap-3 md:grid-cols-2">
                    <TextField label="URI" yamlKey="uri" mono value={cloud.uri} onChange={(v) => update("beelzebub-cloud", { uri: v ?? "" })} />
                    <TextField label="Auth Token" yamlKey="auth-token" mono type="password" value={cloud["auth-token"]} onChange={(v) => update("beelzebub-cloud", { "auth-token": v ?? "" })} />
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </>
  )
}
