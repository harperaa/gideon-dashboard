"use client"

import Link from "next/link"
import { Label } from "@/components/ui/label"
import { SimpleSelect } from "@/components/simple-select"
import { NumberField, SecretField, SwitchField, TextAreaField, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { shown } from "@/lib/mask"
import { editorSecret, isHidden } from "@/lib/secrets"
import type { PluginConfig } from "@/lib/types"
import { intError } from "@/lib/validate"

const PROVIDERS = [
  { value: "openai", label: "OpenAI 兼容" },
  { value: "ollama", label: "Ollama" },
]

export function PluginEditor({
  plugin,
  onChange,
  managed = false,
}: {
  plugin: PluginConfig
  onChange: (p: PluginConfig) => void
  managed?: boolean
}) {
  const t = useT()
  const set = <K extends keyof PluginConfig>(k: K, v: PluginConfig[K]) => onChange({ ...plugin, [k]: v })
  const provider = plugin.llmProvider ?? "openai"
  /** Shown once a limit is on: gideon needs both values then. */
  const limitError = (v: number | undefined) => (v === undefined ? t("必填") : intError(v, t, 1))

  return (
    <div className="grid gap-4">
      {managed ? (
        <div className="rounded-lg border border-dashed p-3 text-sm">
          {t("模型")} <code className="text-xs">{plugin.llmProvider} · {shown(plugin.llmModel ?? "")}</code>
          {plugin.host && !isHidden(plugin.host) && <code className="ml-1 text-xs text-muted-foreground">{shown(String(plugin.host))}</code>}
          {t("、API Key 与限流由")}{" "}
          <Link href="/llm" className="underline">{t("LLM 模型")}</Link> {t("页统一管理。如需单独设置，请在该页关闭此服务的「跟随全局」。")}
        </div>
      ) : (
      <>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="grid gap-1.5">
          <Label>{t("提供方")} <code className="text-[11px] font-normal text-muted-foreground">llmProvider</code></Label>
          <SimpleSelect value={provider} onChange={(v) => set("llmProvider", v)} options={PROVIDERS.map((x) => ({ ...x, label: t(x.label) }))} />
        </div>
        <TextField label={t("模型")} yamlKey="llmModel" mono value={plugin.llmModel} onChange={(v) => set("llmModel", v)} placeholder={provider === "ollama" ? "llama3" : "gpt-4o"} />
        {provider === "openai" && (
          <SecretField label="API Key" yamlKey="openAISecretKey" status={editorSecret(plugin.openAISecretKey)} />
        )}
        {isHidden(plugin.host) ? (
          <SecretField label={t("API 地址")} yamlKey="host" status={editorSecret(plugin.host)} />
        ) : (
          <TextField
            label={t("API 地址")}
            yamlKey="host"
            mono
            value={plugin.host as string | undefined}
            onChange={(v) => set("host", v)}
            placeholder={provider === "ollama" ? "http://localhost:11434/api/chat" : t("留空使用 OpenAI 官方地址")}
          />
        )}
      </div>
      </>
      )}
      <TextAreaField label={t("自定义系统提示词")} yamlKey="prompt" rows={4} value={plugin.prompt} onChange={(v) => set("prompt", v)} hint={t("留空使用 gideon 内置的系统模拟提示词")} />

      <SwitchField label={t("输入校验")} yamlKey="inputValidationEnabled" hint={t("用 LLM 检测针对蜜罐的提示词注入")} checked={plugin.inputValidationEnabled} onChange={(v) => set("inputValidationEnabled", v || undefined)} />
      {plugin.inputValidationEnabled && (
        <TextAreaField label={t("输入校验提示词")} yamlKey="inputValidationPrompt" rows={3} value={plugin.inputValidationPrompt} onChange={(v) => set("inputValidationPrompt", v)} />
      )}
      <SwitchField label={t("输出校验")} yamlKey="outputValidationEnabled" hint={t("检测模型输出是否暴露了蜜罐身份")} checked={plugin.outputValidationEnabled} onChange={(v) => set("outputValidationEnabled", v || undefined)} />
      {plugin.outputValidationEnabled && (
        <TextAreaField label={t("输出校验提示词")} yamlKey="outputValidationPrompt" rows={3} value={plugin.outputValidationPrompt} onChange={(v) => set("outputValidationPrompt", v)} />
      )}
      {!managed && <SwitchField label={t("限流")} yamlKey="rateLimitEnabled" hint={t("限制每个来源调用 LLM 的频率，控制成本")} checked={plugin.rateLimitEnabled} onChange={(v) => set("rateLimitEnabled", v || undefined)} />}
      {!managed && plugin.rateLimitEnabled && (
        <div className="grid gap-4 md:grid-cols-2">
          <NumberField label={t("请求数")} yamlKey="rateLimitRequests" value={plugin.rateLimitRequests} onChange={(v) => set("rateLimitRequests", v)} placeholder="10" error={limitError(plugin.rateLimitRequests)} />
          <NumberField label={t("窗口（秒）")} yamlKey="rateLimitWindowSeconds" value={plugin.rateLimitWindowSeconds} onChange={(v) => set("rateLimitWindowSeconds", v)} placeholder="60" error={limitError(plugin.rateLimitWindowSeconds)} />
        </div>
      )}
      <SwitchField label={t("服务总限流")} yamlKey="globalRateLimitEnabled" hint={t("限制此服务所有来源合计的 LLM 调用频率")} checked={plugin.globalRateLimitEnabled} onChange={(v) => set("globalRateLimitEnabled", v || undefined)} />
      {plugin.globalRateLimitEnabled && (
        <div className="grid gap-4 md:grid-cols-2">
          <NumberField label={t("请求数")} yamlKey="globalRateLimitRequests" value={plugin.globalRateLimitRequests} onChange={(v) => set("globalRateLimitRequests", v)} placeholder="100" error={limitError(plugin.globalRateLimitRequests)} />
          <NumberField label={t("窗口（秒）")} yamlKey="globalRateLimitWindowSeconds" value={plugin.globalRateLimitWindowSeconds} onChange={(v) => set("globalRateLimitWindowSeconds", v)} placeholder="60" error={limitError(plugin.globalRateLimitWindowSeconds)} />
        </div>
      )}
    </div>
  )
}
