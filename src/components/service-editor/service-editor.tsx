"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { ArrowLeftIcon, CopyIcon, InfoIcon, SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { RevealButton, SavedContext, useReveal } from "@/components/masked-input"
import { PageHeader } from "@/components/page-header"
import { RestartButton } from "@/components/restart-button"
import { ServiceForm } from "@/components/service-editor/service-form"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardAction } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { useUnsaved } from "@/components/unsaved"
import { api, useApi } from "@/lib/fetcher"
import type { LlmResponse } from "@/lib/llm"
import { canReveal, isMasked, shown } from "@/lib/mask"
import { statusesToText } from "@/lib/secrets"
import type { ServiceConfig } from "@/lib/types"
import { serviceIssues } from "@/lib/validate"
import { parseYaml, serviceToYaml } from "@/lib/yaml"

interface ServiceResponse {
  file: string
  enabled: boolean
  raw: string
  config: ServiceConfig | null
  error?: string
}

type Mode = "visual" | "yaml"

export function ServiceEditor({ file }: { file: string }) {
  const [loaded, setLoaded] = useState<ServiceResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [config, setConfig] = useState<ServiceConfig | null>(null)
  const [raw, setRaw] = useState("")
  const [mode, setMode] = useState<Mode>("visual")
  // Which representation holds edits not yet reflected in the other one.
  const [dirty, setDirty] = useState<null | Mode>(null)
  const [saving, setSaving] = useState(false)
  const [saves, setSaves] = useState(0)
  const t = useT()

  const llm = useApi<LlmResponse>("/api/llm")
  const llmManaged = !!llm.data?.services.find((x) => x.file === file)?.follows

  useEffect(() => {
    api<ServiceResponse>(`/api/config/services/${file}`)
      .then((r) => {
        setLoaded(r)
        setRaw(r.raw)
        setConfig(r.config)
        // Without a config there is no form: the file is empty, or broken (see `error`).
        if (!r.config) setMode("yaml")
      })
      .catch((e) => setLoadError(e.message))
  }, [file])

  useUnsaved(!!dirty, file)

  const preview = useMemo(() => (config ? shown(serviceToYaml(statusesToText(config))) : ""), [config])
  const reveal = useReveal()
  const yamlField = useRef<HTMLTextAreaElement>(null)
  const yamlError = mode === "yaml" ? parseYaml<ServiceConfig>(raw).error : null
  const hasComments = /^\s*#/m.test(loaded?.raw ?? "")

  const switchMode = (next: Mode) => {
    if (next === mode) return
    if (next === "yaml") {
      if (dirty === "visual" && config) setRaw(serviceToYaml(statusesToText(config)))
    } else {
      const { value, error } = parseYaml<ServiceConfig>(raw)
      if (!value) {
        toast.error(t("YAML 有错误，无法切换到可视化编辑"), { description: error ? shown(t(error)) : undefined })
        return
      }
      if (dirty === "yaml") setConfig(value)
    }
    setMode(next)
  }

  const save = async () => {
    const body =
      mode === "yaml" || dirty !== "visual" ? { raw } : { config }
    const issues = mode === "visual" && config ? serviceIssues(config, t) : []
    if (issues.length) {
      const more = issues.length > 3 ? ` (+${issues.length - 3})` : ""
      toast.error(t("请先修正 {n} 处错误", { n: issues.length }), { description: issues.slice(0, 3).join("; ") + more })
      return
    }
    setSaving(true)
    try {
      const r = await api<ServiceResponse>(`/api/config/services/${file}`, { method: "PUT", body: JSON.stringify(body) })
      setLoaded(r)
      setRaw(r.raw)
      setConfig(r.config)
      setDirty(null)
      setSaves((n) => n + 1)
      toast.success(t("已保存"), { description: t("点击「应用并重启」使其生效") })
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageHeader title={file} description={loaded ? (loaded.enabled ? t("已启用") : t("已停用")) : undefined}>
        <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/services" />}>
          <ArrowLeftIcon /> {t("返回")}
        </Button>
        <Tabs value={mode} onValueChange={(v) => switchMode(v as Mode)}>
          <TabsList>
            <TabsTrigger value="visual">{t("可视化")}</TabsTrigger>
            <TabsTrigger value="yaml">YAML</TabsTrigger>
          </TabsList>
        </Tabs>
        <RestartButton />
        <Button onClick={save} disabled={!dirty || saving || !!yamlError}>
          <SaveIcon /> {t("保存")}
        </Button>
      </PageHeader>

      <div className="p-4 md:p-6">
        {loadError && <p className="text-sm text-destructive">{t(loadError)}</p>}
        {!loaded && !loadError && <Skeleton className="h-96" />}

        {loaded && mode === "visual" && config && (
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]">
            <div className="grid gap-4">
              {hasComments && dirty === "visual" && (
                <p className="flex items-center gap-2 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                  <InfoIcon className="size-4 shrink-0" />
                  {t("原文件中的 YAML 注释在可视化保存后不会保留。如需保留注释，请在 YAML 模式下编辑。")}
                </p>
              )}
              <SavedContext value={saves}>
                <ServiceForm
                  llmManaged={llmManaged}
                  config={config}
                  onChange={(c) => {
                    setConfig(c)
                    setDirty("visual")
                  }}
                />
              </SavedContext>
            </div>
            <Card className="h-fit xl:sticky xl:top-20" size="sm">
              <CardHeader>
                <CardTitle>{t("YAML 预览")}</CardTitle>
                <CardAction>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("复制")}
                    onClick={() => navigator.clipboard.writeText(preview).then(() => toast.success(t("已复制")))}
                  >
                    <CopyIcon />
                  </Button>
                </CardAction>
              </CardHeader>
              <CardContent>
                <pre className="max-h-[calc(100vh-12rem)] overflow-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed">
                  {preview}
                </pre>
              </CardContent>
            </Card>
          </div>
        )}

        {loaded && mode === "yaml" && (
          <div className="grid gap-2">
            {loaded.error && <p className="text-sm text-destructive">{t(loaded.error)}</p>}
            <div className="flex items-center gap-2 text-xs">
              {yamlError ? (
                <Badge variant="destructive">{t("YAML 错误")}</Badge>
              ) : (
                <Badge variant="outline">{t("YAML 有效")}</Badge>
              )}
              <span className="truncate text-muted-foreground">{yamlError ? shown(t(yamlError)) : t("直接编辑原始文件，注释会被保留")}</span>
            </div>
            {isMasked(raw) && (
              <p className="text-xs text-muted-foreground">
                {t("被遮盖的值显示为 {example}。不修改就会保留实际值；要更改时，请替换整个标记。", { example: "‹0…›****" })}
              </p>
            )}
            <div {...reveal.bind} className="relative">
              <Textarea
                ref={yamlField}
                aria-label="YAML"
                value={reveal.value ?? raw}
                // The real values are for reading: typed text goes into the masked one.
                readOnly={reveal.value !== null}
                spellCheck={false}
                onChange={(e) => {
                  setRaw(e.target.value)
                  setDirty("yaml")
                }}
                className="field-sizing-fixed min-h-[calc(100vh-11rem)] font-mono text-xs leading-relaxed"
              />
              {canReveal(raw) && (
                <RevealButton
                  className="absolute top-2 right-4"
                  pressed={reveal.value !== null}
                  onClick={() => (reveal.value === null ? void reveal.show(raw, yamlField.current) : reveal.hide())}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </>
  )
}
