"use client"

import { useState } from "react"
import Link from "next/link"
import { PlugZapIcon, SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { Field, NumberField, SwitchField, TextField } from "@/components/form-fields"
import { PageHeader } from "@/components/page-header"
import { RestartButton } from "@/components/restart-button"
import { SimpleSelect } from "@/components/simple-select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useT } from "@/components/i18n"
import { api, useApi } from "@/lib/fetcher"
import { DEFAULT_ENDPOINTS, LLM_PRESETS, type LlmProvider, type LlmResponse, type LlmSettings } from "@/lib/llm"

type TestResult = { ok: boolean; latencyMs: number; reply?: string; model?: string; error?: string }

export default function LlmPage() {
  const { data, setData } = useApi<LlmResponse>("/api/llm")
  return (
    <>{data ? <LlmForm key={JSON.stringify(data.settings)} data={data} onSaved={setData} /> : <Loading />}</>
  )
}

function Loading() {
  const t = useT()
  return (
    <>
      <PageHeader title={t("LLM 模型")} description={t("统一配置所有 LLM 蜜罐服务使用的大模型")} />
      <Skeleton className="m-6 h-96" />
    </>
  )
}

function LlmForm({ data, onSaved }: { data: LlmResponse; onSaved: (d: LlmResponse) => void }) {
  const t = useT()
  const [s, setS] = useState<LlmSettings>(data.settings)
  const [apiKey, setApiKey] = useState("")
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState<TestResult | null>(null)
  const set = <K extends keyof LlmSettings>(k: K, v: LlmSettings[K]) => {
    setS((x) => ({ ...x, [k]: v }))
    setDirty(true)
  }
  const following = data.services.filter((x) => !s.excluded.includes(x.file))

  const save = async () => {
    setSaving(true)
    try {
      const r = await api<LlmResponse & { applied: string[]; keyChanged: boolean }>("/api/llm", {
        method: "PUT",
        body: JSON.stringify({ settings: s, apiKey: apiKey || null }),
      })
      toast.success(t("已保存，更新了 {n} 个服务配置", { n: r.applied.length }), {
        description: r.keyChanged || r.applied.length ? t("点击「应用并重启」让 gideon 加载新配置") : undefined,
      })
      setApiKey("")
      setDirty(false)
      onSaved(r)
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
    } finally {
      setSaving(false)
    }
  }

  const runTest = async () => {
    setTesting(true)
    setTest(null)
    try {
      setTest(await api<TestResult>("/api/llm/test", { method: "POST", body: JSON.stringify({ settings: s, apiKey: apiKey || null }) }))
    } catch (e) {
      setTest({ ok: false, latencyMs: 0, error: t((e as Error).message) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <>
      <PageHeader title={t("LLM 模型")} description={t("统一配置所有 LLM 蜜罐服务使用的大模型")}>
        <RestartButton />
        <Button onClick={save} disabled={(!dirty && !apiKey) || saving}>
          <SaveIcon /> {t("保存并应用")}
        </Button>
      </PageHeader>

      <div className="grid max-w-5xl gap-4 p-4 md:p-6">
        <Card>
          <CardHeader>
            <CardTitle>{t("模型与接口")}</CardTitle>
            <CardDescription>{t("OpenAI 兼容的服务（DeepSeek、通义千问、Kimi 等）选择 OpenAI 协议并填写接口地址即可。")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="flex flex-wrap gap-1.5">
              {LLM_PRESETS.map((p) => (
                <Button
                  key={p.label}
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setS((x) => ({ ...x, provider: p.provider, host: p.host, model: p.model }))
                    setDirty(true)
                  }}
                >
                  {t(p.label)}
                </Button>
              ))}
            </div>
            <div className="grid gap-4 md:grid-cols-[12rem_1fr]">
              <Field label={t("协议")} yamlKey="llmProvider">
                {() => (
                  <SimpleSelect
                    value={s.provider}
                    onChange={(v) => set("provider", v as LlmProvider)}
                    options={[
                      { value: "openai", label: t("OpenAI 兼容") },
                      { value: "ollama", label: "Ollama" },
                    ]}
                  />
                )}
              </Field>
              <TextField label={t("模型")} yamlKey="llmModel" mono value={s.model} onChange={(v) => set("model", v ?? "")} placeholder="gpt-4o" />
            </div>
            <TextField
              label={t("接口地址")}
              yamlKey="host"
              mono
              value={s.host}
              onChange={(v) => set("host", v ?? "")}
              placeholder={t("留空使用默认：{url}", { url: DEFAULT_ENDPOINTS[s.provider] })}
              hint={s.provider === "ollama" ? t("注意：地址是从 gideon 容器内访问的，localhost 指容器自身") : t("完整的 chat/completions 地址")}
            />
            {s.provider === "openai" && (
              <TextField
                label="API Key"
                type="password"
                mono
                value={apiKey}
                onChange={(v) => {
                  setApiKey(v ?? "")
                }}
                placeholder={data.keySet ? t("已设置 {hint}（留空保持不变）", { hint: data.keyHint ?? "" }) : "sk-..."}
                hint={
                  data.keyStore === "env"
                    ? t("保存在 gideon 的 .env（{name}），对所有服务生效，不写入服务配置文件", { name: data.keyVar })
                    : t("未配置 GIDEON_ENV_FILE：API Key 仅用于测试连接，不会保存，也不会写入服务配置")
                }
              />
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" onClick={runTest} disabled={testing || !s.model}>
                <PlugZapIcon /> {testing ? t("测试中…") : t("测试连接")}
              </Button>
              {test &&
                (test.ok ? (
                  <span className="text-sm">
                    <Badge variant="outline">{t("✓ 连接成功")}</Badge>{" "}
                    <span className="text-muted-foreground">{t("{ms} ms · {model} · 回复：", { ms: test.latencyMs, model: test.model ?? "" })}</span>
                    <code className="text-xs">{test.reply}</code>
                  </span>
                ) : (
                  <span className="text-sm text-destructive">✗ {test.error}</span>
                ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("限流")}</CardTitle>
            <CardDescription>{t("限制每个攻击来源触发 LLM 的频率，控制费用")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <SwitchField label={t("启用限流")} yamlKey="rateLimitEnabled" checked={s.rateLimitEnabled} onChange={(v) => set("rateLimitEnabled", v)} />
            {s.rateLimitEnabled && (
              <div className="grid gap-4 md:grid-cols-2">
                <NumberField label={t("请求数")} yamlKey="rateLimitRequests" value={s.rateLimitRequests} onChange={(v) => set("rateLimitRequests", v ?? 10)} />
                <NumberField label={t("窗口（秒）")} yamlKey="rateLimitWindowSeconds" value={s.rateLimitWindowSeconds} onChange={(v) => set("rateLimitWindowSeconds", v ?? 60)} />
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("应用到服务")}</CardTitle>
            <CardDescription>
              {t("使用 LLMHoneypot 的服务。保存时，跟随全局的 {n} 个服务会写入以上配置（保留各自的提示词和文件注释）；关闭开关的服务保持独立配置。", { n: following.length })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.services.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("还没有服务使用 LLM。")}{" "}
                <Link href="/services" className="underline">
                  {t("在蜜罐服务中把规则的响应方式设为 LLMHoneypot。")}
                </Link>
              </p>
            ) : (
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-28">{t("跟随全局")}</TableHead>
                      <TableHead>{t("服务")}</TableHead>
                      <TableHead>{t("当前配置")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.services.map((svc) => {
                      const follows = !s.excluded.includes(svc.file)
                      return (
                        <TableRow key={svc.file}>
                          <TableCell>
                            <Switch
                              checked={follows}
                              aria-label={t("跟随全局")}
                              onCheckedChange={(v) =>
                                set("excluded", v ? s.excluded.filter((f) => f !== svc.file) : [...s.excluded, svc.file])
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <Link href={`/services/${svc.file}`} className="font-mono text-xs hover:underline">
                              {svc.file}
                            </Link>
                            <div className="text-xs text-muted-foreground">
                              {svc.description}
                              {!svc.enabled && t("（已停用）")}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs">
                            <code>
                              {svc.provider ?? "—"} · {svc.model ?? "—"}
                            </code>
                            {svc.host && <div className="truncate text-muted-foreground">{svc.host}</div>}
                            {svc.inlineKey && data.keyStore === "env" && follows && (
                              <Badge variant="outline" className="mt-1">{t("文件内 Key 将被移除（由 .env 统一提供）")}
                              </Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  )
}
