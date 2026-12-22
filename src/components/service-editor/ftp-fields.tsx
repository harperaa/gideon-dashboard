"use client"

import { NumberField, SwitchField, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import type { FtpConfig, ServiceConfig } from "@/lib/types"
import { FTP_LIMITS, goRegexError, intError, ipv4Error, ownPortError, passivePortsError } from "@/lib/validate"

const LIMIT_LABELS: Record<keyof typeof FTP_LIMITS, string> = {
  idleTimeoutSeconds: "空闲超时（秒）",
  dataTimeoutSeconds: "数据连接超时（秒）",
  maxCommandLength: "命令最大字节数",
  maxCommandsPerSession: "每会话最多命令数",
  maxLoginAttempts: "最多登录失败次数",
  maxSessions: "最多并发会话",
  maxSessionsPerIp: "每个 IP 最多并发会话",
  maxDataConnections: "最多并发数据连接",
  maxTransfersPerSession: "每会话最多传输次数",
  maxDownloadBytes: "单个文件最多发送字节数",
}

/** The `ftp` section except its file tree. Every other key of it is passed on unchanged. */
export function FtpFields({ config, onChange }: { config: ServiceConfig; onChange: (f: FtpConfig) => void }) {
  const t = useT()
  const ftp = config.ftp ?? {}
  const set = <K extends keyof FtpConfig>(k: K, v: FtpConfig[K]) => onChange({ ...ftp, [k]: v })

  return (
    <>
      <SwitchField
        label={t("允许匿名登录")}
        yamlKey="ftp.anonymous"
        hint={t("用户 anonymous 和 ftp 可用任意密码登录；关闭时始终拒绝这两个用户")}
        checked={ftp.anonymous}
        onChange={(v) => set("anonymous", v || undefined)}
      />
      <TextField
        label={t("允许登录的用户")}
        yamlKey="ftp.userRegex"
        mono
        value={ftp.userRegex}
        onChange={(v) => set("userRegex", v)}
        placeholder="^(admin|backup)$"
        error={goRegexError(ftp.userRegex, t)}
        hint={t("留空表示所有用户都可以尝试上面的密码")}
      />
      <div className="grid gap-4 md:grid-cols-2">
        <TextField
          label={t("被动端口范围")}
          yamlKey="ftp.passivePorts"
          mono
          value={ftp.passivePorts}
          onChange={(v) => set("passivePorts", v)}
          placeholder="50000-50019"
          error={passivePortsError(ftp.passivePorts, t) ?? ownPortError(config, t)}
          hint={t("这些端口也需要对外发布；留空则随机选择")}
        />
        <TextField
          label={t("被动模式地址")}
          yamlKey="ftp.passiveAddress"
          mono
          value={ftp.passiveAddress}
          onChange={(v) => set("passiveAddress", v)}
          placeholder="192.0.2.10"
          error={ipv4Error(ftp.passiveAddress, t)}
          hint={t("PASV 应答中的 IPv4 地址；位于 NAT 或容器中时填写公网地址")}
        />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {(Object.keys(FTP_LIMITS) as (keyof typeof FTP_LIMITS)[]).map((k) => (
          <NumberField
            key={k}
            label={t(LIMIT_LABELS[k])}
            yamlKey={`ftp.${k}`}
            value={ftp[k]}
            onChange={(v) => set(k, v)}
            placeholder={String(FTP_LIMITS[k])}
            error={intError(ftp[k], t)}
          />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t("留空或 0 表示使用默认值，而不是不限制")}</p>
    </>
  )
}
