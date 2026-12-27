import { zh, type T } from "@/lib/i18n"
import { isMasked } from "@/lib/mask"
import { LLM_PLUGIN, MAZE_PLUGIN } from "@/lib/protocols"
import type { Command, FtpConfig, ServiceConfig } from "@/lib/types"

// Checks of the service form, following gideon's own validation. Each returns a
// translated message, or null when the value is fine.

export const RULE_SEVERITIES = ["low", "medium", "high"] as const

/** Limits of the `ftp` section and gideon's defaults for them; 0 also means the default. */
export const FTP_LIMITS = {
  idleTimeoutSeconds: 60,
  dataTimeoutSeconds: 10,
  maxCommandLength: 512,
  maxCommandsPerSession: 500,
  maxLoginAttempts: 5,
  maxSessions: 200,
  maxSessionsPerIp: 5,
  maxDataConnections: 50,
  maxTransfersPerSession: 100,
  maxDownloadBytes: 4194304,
} as const satisfies Partial<Record<keyof FtpConfig, number>>

const GO_ESCAPES = "pPdDsSwWbBAzafnrtvxQEC"
const TOKENS = /\\[\s\S]|\[\^?\]?(?:\\[\s\S]|\[:\^?\w+:\]|[^\]\\])*\]|\(\?P<|\(\?[imsU-]+[:)]|\(\?<?[=!]|\{\d+(?:,\d*)?\}/g

/**
 * Syntax check for gideon's Go (RE2) expressions. Syntax only Go knows, such as (?i)
 * and (?P<name>), is translated for the browser's parser; what Go lacks is refused.
 */
export function goRegexError(src: string | undefined, t: T = zh): string | null {
  // A masked value is the saved one. The same goes for the checks below.
  if (!src || isMasked(src)) return null
  let unsupported = ""
  const js = src
    .replace(/\\Q([\s\S]*?)(?:\\E|$)/g, (_, text: string) => text.replace(/[^\w\s]/g, "\\$&"))
    .replace(TOKENS, (tok) => {
      if (tok[0] === "[") return tok.replace(/^\[(\^?)\]/, "[$1\\]")
      if (tok === "(?P<") return "(?<"
      if (/^\(\?[imsU-]/.test(tok)) return tok.endsWith(":") ? "(?:" : ""
      const bad =
        tok[0] === "\\"
          ? /[1-9]/.test(tok[1]) || (/[A-Za-z]/.test(tok[1]) && !GO_ESCAPES.includes(tok[1]))
          : tok[0] === "{"
            ? (tok.match(/\d+/g) ?? []).some((n) => Number(n) > 1000)
            : true
      if (bad) unsupported ||= tok
      return tok
    })
  if (unsupported) return t("Go 正则不支持 {syntax}", { syntax: unsupported })
  try {
    new RegExp(js)
    return null
  } catch (e) {
    return t("正则可能无效：{msg}", { msg: (e as Error).message })
  }
}

export function intError(v: unknown, t: T = zh, min = 0, max = Number.MAX_SAFE_INTEGER): string | null {
  if (v === undefined || v === null) return null
  if (typeof v !== "number" || !Number.isInteger(v)) return t("必须是整数")
  if (v < min) return t("不能小于 {n}", { n: min })
  return v > max ? t("不能大于 {n}", { n: max }) : null
}

export function addressError(addr: string | undefined, t: T = zh): string | null {
  if (!addr) return t("必填")
  if (isMasked(addr)) return null
  const m = /^(?:[^\s:]*|\[[0-9A-Fa-f:.]+\]):(\d{1,5})$/.exec(addr)
  if (!m) return t("格式应为 :端口 或 host:端口")
  return Number(m[1]) >= 1 && Number(m[1]) <= 65535 ? null : t("端口必须在 1 到 65535 之间")
}

function portRange(v: unknown): [first: number, last: number] | null {
  const m = /^\s*(\d{1,5})\s*(?:-\s*(\d{1,5})\s*)?$/.exec(String(v))
  return m && [Number(m[1]), Number(m[2] ?? m[1])]
}

/** An inclusive range from port 1024 with at most 1,000 ports, or a single port. */
export function passivePortsError(v: string | undefined, t: T = zh): string | null {
  if (!v) return null
  const range = portRange(v)
  if (!range) return t("格式应为 50000-50019")
  const [first, last] = range
  if (first < 1024 || last > 65535 || first > last) return t("必须是 1024 到 65535 之间的升序范围")
  return last - first >= 1000 ? t("最多 1000 个端口") : null
}

/** gideon refuses an FTP service whose passive ports include the port it listens on. */
export function ownPortError(config: ServiceConfig, t: T = zh): string | null {
  const range = config.protocol === "ftp" && portRange(config.ftp?.passivePorts)
  const port = Number(/:(\d+)$/.exec(String(config.address))?.[1] ?? NaN)
  return range && port >= range[0] && port <= range[1] ? t("不能包含服务自身的监听端口 {port}", { port }) : null
}

export function ipv4Error(v: string | undefined, t: T = zh): string | null {
  if (!v || isMasked(v)) return null
  const ok = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/.test(v)
  return ok ? null : t("必须是 IPv4 地址")
}

export function severityError(v: unknown, t: T = zh): string | null {
  return v === undefined || RULE_SEVERITIES.some((s) => s === v) ? null : t("必须是 low、medium 或 high")
}

/** Everything wrong with the values the form edits, as "yaml key: message". */
export function serviceIssues(config: ServiceConfig, t: T = zh): string[] {
  const out: string[] = []
  const add = (path: string, error: string | null) => {
    if (error) out.push(`${path}: ${error}`)
  }
  add("address", addressError(config.address, t))
  add("deadlineTimeoutSeconds", intError(config.deadlineTimeoutSeconds, t))
  add("maxHistory", intError(config.maxHistory, t, 0, 1000))
  add("passwordRegex", goRegexError(config.passwordRegex, t))

  if (config.protocol === "ftp") {
    const ftp = config.ftp ?? {}
    if (!ftp.anonymous && !config.passwordRegex) add("passwordRegex", t("未允许匿名登录时必填"))
    add("ftp.userRegex", goRegexError(ftp.userRegex, t))
    add("ftp.passivePorts", passivePortsError(ftp.passivePorts, t) ?? ownPortError(config, t))
    add("ftp.passiveAddress", ipv4Error(ftp.passiveAddress, t))
    for (const key of Object.keys(FTP_LIMITS) as (keyof typeof FTP_LIMITS)[]) add(`ftp.${key}`, intError(ftp[key], t))
  }

  const command = (path: string, c: Command) => {
    add(`${path} statusCode`, intError(c.statusCode, t, 100, 599))
    add(`${path} severity`, severityError(c.severity, t))
    if (c.plugin === MAZE_PLUGIN && config.protocol !== "http") add(`${path} plugin`, t("MazeHoneypot 只能用于 HTTP"))
  }
  const commands = config.commands ?? []
  // Numbered from 1, like the rule list of the form.
  commands.forEach((c, i) => {
    add(`commands #${i + 1} regex`, c.regex ? goRegexError(c.regex, t) : t("必填"))
    command(`commands #${i + 1}`, c)
  })
  if (config.fallbackCommand) command("fallbackCommand", config.fallbackCommand)

  const plugin = config.plugin
  if (plugin && [...commands, config.fallbackCommand].some((c) => c?.plugin === LLM_PLUGIN)) {
    for (const p of ["rateLimit", "globalRateLimit"] as const) {
      if (!plugin[`${p}Enabled`]) continue
      for (const k of [`${p}Requests`, `${p}WindowSeconds`] as const) {
        add(`plugin.${k}`, plugin[k] === undefined ? t("必填") : intError(plugin[k], t, 1))
      }
    }
  }
  return out
}
