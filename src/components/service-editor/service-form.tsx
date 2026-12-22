"use client"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { SimpleSelect } from "@/components/simple-select"
import { LinesField, NumberField, TextAreaField, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { MAZE_PLUGIN, serviceUsesLlm } from "@/lib/protocols"
import { PROTOCOLS, type ServiceConfig } from "@/lib/types"
import { addressError, goRegexError, intError } from "@/lib/validate"
import { CommandFields, CommandsEditor } from "./commands-editor"
import { FtpFields } from "./ftp-fields"
import { PluginEditor } from "./plugin-editor"
import { ToolsEditor } from "./tools-editor"

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4">{children}</CardContent>
    </Card>
  )
}

export function ServiceForm({
  config,
  onChange,
  llmManaged = false,
}: {
  config: ServiceConfig
  onChange: (c: ServiceConfig) => void
  /** Model/endpoint/key/rate limit come from the global LLM settings page. */
  llmManaged?: boolean
}) {
  const t = useT()
  const set = <K extends keyof ServiceConfig>(k: K, v: ServiceConfig[K]) => onChange({ ...config, [k]: v })
  const p = config.protocol
  const usesLLM = serviceUsesLlm(config)
  const usesMaze = [...(config.commands ?? []), config.fallbackCommand].some((c) => c?.plugin === MAZE_PLUGIN)
  const deadlineError = intError(config.deadlineTimeoutSeconds, t)
  const isShell = p === "ssh" || p === "telnet"

  return (
    <div className="grid gap-4">
      <Section title={t("基本信息")}>
        <div className="grid gap-4 md:grid-cols-3">
          <div className="grid gap-1.5">
            <Label>{t("协议")} <code className="text-[11px] font-normal text-muted-foreground">protocol</code></Label>
            <SimpleSelect value={p} onChange={(v) => set("protocol", v)} options={PROTOCOLS.map((x) => ({ value: x, label: x.toUpperCase() }))} />
          </div>
          <TextField label={t("监听地址")} yamlKey="address" mono value={config.address} onChange={(v) => set("address", v ?? "")} placeholder=":2222" error={addressError(config.address, t)} />
          <TextField label={t("API 版本")} yamlKey="apiVersion" mono value={config.apiVersion} onChange={(v) => set("apiVersion", v)} placeholder="v1" />
        </div>
        <TextField label={t("描述")} yamlKey="description" value={config.description} onChange={(v) => set("description", v)} hint={t("会写入每条事件的 Description 字段，便于在仪表盘中区分服务")} />
      </Section>

      {isShell && (
        <Section title={t("登录与会话")} description={t("攻击者看到的主机身份与可登录的密码")}>
          <div className="grid gap-4 md:grid-cols-2">
            <TextField label={t("主机名")} yamlKey="serverName" mono value={config.serverName} onChange={(v) => set("serverName", v)} placeholder="ubuntu" />
            {p === "ssh" && (
              <TextField label={t("SSH 版本")} yamlKey="serverVersion" mono value={config.serverVersion} onChange={(v) => set("serverVersion", v)} placeholder="OpenSSH" />
            )}
          </div>
          <TextField
            label={t("允许登录的密码")}
            yamlKey="passwordRegex"
            mono
            value={config.passwordRegex}
            onChange={(v) => set("passwordRegex", v)}
            placeholder="^(root|123456|admin)$"
            error={goRegexError(config.passwordRegex, t)}
            hint={t("匹配成功则放行进入交互会话，否则只记录登录尝试")}
          />
          <NumberField label={t("会话超时（秒）")} yamlKey="deadlineTimeoutSeconds" value={config.deadlineTimeoutSeconds} onChange={(v) => set("deadlineTimeoutSeconds", v)} placeholder="60" error={deadlineError} />
        </Section>
      )}

      {/* Other keys of the `ftp` section, such as files, are kept. */}
      {p === "ftp" && (
        <Section title={t("FTP 设置")} description={t("虚拟文件树（files）请在 YAML 中编辑")}>
          <div className="grid gap-4 md:grid-cols-2">
            <TextField label={t("服务器版本")} yamlKey="serverVersion" mono value={config.serverVersion} onChange={(v) => set("serverVersion", v)} placeholder="(vsFTPd 3.0.5)" />
            <NumberField label={t("会话超时（秒）")} yamlKey="deadlineTimeoutSeconds" value={config.deadlineTimeoutSeconds} onChange={(v) => set("deadlineTimeoutSeconds", v)} placeholder="600" error={deadlineError} />
          </div>
          <TextField
            label={t("允许登录的密码")}
            yamlKey="passwordRegex"
            mono
            value={config.passwordRegex}
            onChange={(v) => set("passwordRegex", v)}
            placeholder="^(admin|ftp|123456)$"
            error={goRegexError(config.passwordRegex, t) ?? (!config.passwordRegex && !config.ftp?.anonymous ? t("未允许匿名登录时必填") : null)}
            hint={t("匹配成功则放行进入交互会话，否则只记录登录尝试")}
          />
          <FtpFields config={config} onChange={(ftp) => set("ftp", ftp)} />
        </Section>
      )}

      {p === "tcp" && (
        <Section title={t("TCP 设置")}>
          <TextAreaField label={t("连接 Banner")} yamlKey="banner" rows={3} value={config.banner} onChange={(v) => set("banner", v)} hint={t("客户端连接后立即发送的内容")} />
          <div className="grid gap-4 md:grid-cols-3">
            <NumberField label={t("会话超时（秒）")} yamlKey="deadlineTimeoutSeconds" value={config.deadlineTimeoutSeconds} onChange={(v) => set("deadlineTimeoutSeconds", v)} error={deadlineError} />
            <NumberField label={t("LLM 历史条数")} yamlKey="maxHistory" value={config.maxHistory} onChange={(v) => set("maxHistory", v)} placeholder="20" error={intError(config.maxHistory, t, 0, 1000)} />
            <div className="grid gap-1.5">
              <Label>{t("字节编码")} <code className="text-[11px] font-normal text-muted-foreground">wireEncoding</code></Label>
              <SimpleSelect
                value={(config.wireEncoding as string) ?? "utf8"}
                onChange={(v) => set("wireEncoding", v === "utf8" ? undefined : v)}
                options={[{ value: "utf8", label: t("utf8（文本）") }, { value: "latin1", label: t("latin1（二进制）") }]}
              />
            </div>
          </div>
        </Section>
      )}

      {p === "http" && (
        <Section title={t("HTTP 设置")} description={t("填写证书路径即启用 HTTPS")}>
          {usesMaze && (
            <div className="grid gap-4 md:grid-cols-2">
              <TextField label={t("服务器版本")} yamlKey="serverVersion" mono value={config.serverVersion} onChange={(v) => set("serverVersion", v)} placeholder="Apache/2.4.41 (Ubuntu)" hint={t("显示在 MazeHoneypot 目录列表的页脚")} />
              <TextField label={t("主机名")} yamlKey="serverName" mono value={config.serverName} onChange={(v) => set("serverName", v)} placeholder="files.example.com" hint={t("显示在 MazeHoneypot 目录列表的页脚")} />
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <TextField label={t("TLS 证书")} yamlKey="tlsCertPath" mono value={config.tlsCertPath} onChange={(v) => set("tlsCertPath", v)} placeholder="/certs/cert.pem" />
            <TextField label={t("TLS 私钥")} yamlKey="tlsKeyPath" mono value={config.tlsKeyPath} onChange={(v) => set("tlsKeyPath", v)} placeholder="/certs/key.pem" />
          </div>
          <LinesField label={t("可信代理")} yamlKey="trustedProxies" rows={2} value={config.trustedProxies} onChange={(v) => set("trustedProxies", v)} placeholder={"10.0.0.0/8\n127.0.0.1"} hint={t("每行一个 CIDR/IP；仅信任这些上游的 X-Forwarded-For")} />
        </Section>
      )}

      {p === "mcp" ? (
        <Section title={t("MCP 工具")} description={t("暴露给 AI Agent 的诱饵工具，任何调用都会被记录")}>
          <ToolsEditor tools={config.tools ?? []} onChange={(tools) => set("tools", tools)} />
        </Section>
      ) : (
        <Section title={t("响应规则")} description={p === "http" ? t("根据请求路径返回伪造页面") : t("根据攻击者输入返回伪造输出")}>
          <CommandsEditor protocol={p} commands={config.commands ?? []} onChange={(c) => set("commands", c)} />
        </Section>
      )}

      {p === "http" && (
        <Section title={t("兜底响应")} description={t("没有规则命中时返回（fallbackCommand）")}>
          <CommandFields protocol="http" withRegex={false} cmd={config.fallbackCommand ?? {}} onChange={(c) => set("fallbackCommand", c)} />
        </Section>
      )}

      {usesLLM && p !== "mcp" && (
        <Section title={t("LLM 插件")} description={t("为 LLMHoneypot 规则提供大模型配置（plugin）")}>
          <PluginEditor plugin={config.plugin ?? {}} onChange={(pl) => set("plugin", pl)} managed={llmManaged} />
        </Section>
      )}
    </div>
  )
}
