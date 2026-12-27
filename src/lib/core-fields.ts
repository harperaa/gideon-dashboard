import { isMasked } from "@/lib/mask"
import { isSecretStatus, SECRET_URL } from "@/lib/secrets"
import type { Vars } from "@/lib/i18n"

// The core settings with a form field on the settings page, besides logging,
// Prometheus and RabbitMQ. Shared by the page, which renders them, and the server,
// which validates them. Ranges and defaults are those of gideon's own validation.
// A field that is not in the file stays out of it: its default is only a placeholder.

interface Base {
  /** Path below `core`. */
  path: string
  label: string
  hint?: string
  placeholder?: string
}
export type CoreField =
  | (Base & { kind: "switch" | "text" | "address" | "url" | "lines" | "secret" })
  /** gideon reads 0 as "use the default". Without `max` there is no upper limit. */
  | (Base & { kind: "number"; min: number; max?: number })
  /** The first option is the default. */
  | (Base & { kind: "select"; options: { value: string; label: string }[] })
  /** A secret that gideon reads only from this environment variable. */
  | { kind: "env"; variable: EnvOnlyKey; label: string }

export interface CoreSection {
  title: string
  description: string
  /** The first field is the section's `enabled` switch. */
  fields: CoreField[]
}

export const ENV_ONLY_KEYS = ["ABUSEIPDB_API_KEY", "GREYNOISE_API_KEY"] as const
export type EnvOnlyKey = (typeof ENV_ONLY_KEYS)[number]

const LIMIT = 10_000
const WEEK = 7 * 24 * 3600
const MIB = 1024 * 1024
const LOOPBACK = "只应监听回环或管理地址，且不能与其他监听地址冲突"
const TOKEN_REQUIRED = "需要访问令牌：没有令牌时启用，gideon 会拒绝启动"

export const CORE_FORM: CoreSection[] = [
  {
    title: "实时事件流",
    description: "通过 Server-Sent Events 向仪表盘推送事件。事件包含捕获到的凭据",
    fields: [
      { kind: "switch", path: "tracings.liveEvents.enabled", label: "启用", hint: TOKEN_REQUIRED },
      { kind: "address", path: "tracings.liveEvents.listenAddress", label: "监听地址", placeholder: "127.0.0.1:2113", hint: LOOPBACK },
      { kind: "secret", path: "tracings.liveEvents.bearerToken", label: "访问令牌" },
    ],
  },
  {
    title: "文件捕获",
    description: "把上传的文件和载荷存入隔离目录，并记录下载链接。不会执行或下载任何内容",
    fields: [
      { kind: "switch", path: "artifacts.enabled", label: "启用" },
      { kind: "text", path: "artifacts.directory", label: "隔离目录", placeholder: "./quarantine", hint: "只有目录所有者可以访问" },
      { kind: "number", path: "artifacts.minBodyBytes", label: "最小请求体（字节）", placeholder: "256", min: 1, hint: "小于此值的 HTTP 请求体不会被捕获；上传的文件不受限制" },
      { kind: "number", path: "artifacts.maxArtifactBytes", label: "单个文件上限（字节）", placeholder: "5242880", min: 1, max: 64 * MIB, hint: "超出部分会被截断，最大 64 MiB" },
      { kind: "number", path: "artifacts.maxTotalBytes", label: "隔离目录总上限（字节）", placeholder: "1073741824", min: 1, hint: "达到后不再存储文件，但仍会计算哈希并记录" },
      { kind: "number", path: "artifacts.rateLimitRequests", label: "每个来源的文件数上限", placeholder: "30", min: 1, hint: "每个时间窗口内，每个来源 IP" },
      { kind: "number", path: "artifacts.rateLimitWindowSeconds", label: "时间窗口（秒）", placeholder: "60", min: 1 },
      { kind: "number", path: "artifacts.queueSize", label: "队列长度", placeholder: "64", min: 1, max: LIMIT, hint: "队列满后，新的条目会被丢弃" },
    ],
  },
  {
    title: "分析员",
    description: "让大模型向操作员解释会话和报告。捕获的内容会发送给所选模型，攻击者看不到结果",
    fields: [
      { kind: "switch", path: "analyst.enabled", label: "启用" },
      {
        kind: "select",
        path: "analyst.provider",
        label: "提供方",
        options: [
          { value: "local", label: "本地 (Ollama)" },
          { value: "openai", label: "OpenAI 兼容" },
        ],
        hint: "OpenAI 兼容接口必须设置地址、模型和 API Key",
      },
      { kind: "url", path: "analyst.host", label: "API 地址", placeholder: "http://127.0.0.1:11434", hint: "完整的请求 URL" },
      { kind: "text", path: "analyst.model", label: "模型", placeholder: "llama3" },
      { kind: "secret", path: "analyst.apiKey", label: "API Key" },
      { kind: "text", path: "analyst.reportsDirectory", label: "静态分析报告目录", hint: "留空则不解释文件" },
      { kind: "text", path: "analyst.detonationReportsDirectory", label: "引爆报告目录", hint: "留空则不解释引爆结果" },
      { kind: "number", path: "analyst.maxInteractions", label: "最大交互次数", placeholder: "50", min: 1, max: LIMIT, hint: "达到后不等会话结束就开始分析" },
      { kind: "number", path: "analyst.idleTimeoutSeconds", label: "空闲超时（秒）", placeholder: "300", min: 1, max: WEEK, hint: "没有输入超过此时间后开始分析" },
      { kind: "number", path: "analyst.maxAnalysesPerMinute", label: "每分钟分析数", placeholder: "6", min: 1, max: LIMIT },
      { kind: "number", path: "analyst.sourceCooldownSeconds", label: "来源冷却时间（秒）", placeholder: "300", min: 1, max: WEEK, hint: "在此期间跳过同一来源 IP 的其他会话" },
      { kind: "number", path: "analyst.queueSize", label: "队列长度", placeholder: "64", min: 1, max: LIMIT, hint: "队列满后，新的条目会被丢弃" },
      { kind: "number", path: "analyst.maxPromptBytes", label: "提示词上限（字节）", placeholder: "16384", min: 1024, max: 262_144, hint: "每次分析发送的捕获内容" },
      { kind: "number", path: "analyst.maxResponseTokens", label: "回复上限（token）", placeholder: "2048", min: 1, max: 32_768 },
    ],
  },
  {
    title: "分析员问答",
    description: "供操作员提问的 API，本仪表盘的「向分析员提问」使用它。需要先启用分析员",
    fields: [
      { kind: "switch", path: "analyst.chat.enabled", label: "启用", hint: TOKEN_REQUIRED },
      { kind: "address", path: "analyst.chat.listenAddress", label: "监听地址", placeholder: "127.0.0.1:2114", hint: LOOPBACK },
      { kind: "number", path: "analyst.chat.requestsPerMinute", label: "每分钟提问数", placeholder: "10", min: 1, max: LIMIT },
      { kind: "secret", path: "analyst.chat.bearerToken", label: "访问令牌" },
    ],
  },
  {
    title: "IP 信息补充",
    description: "被动查询来源地址的信息，不会连接这些地址",
    fields: [
      { kind: "switch", path: "enrichment.enabled", label: "启用", hint: "至少需要一个数据来源：ASN 数据库、反向 DNS 或信誉服务的密钥" },
      { kind: "switch", path: "enrichment.reverseDNS", label: "反向 DNS", hint: "地址的所有者可能会看到你的解析器发出的查询" },
      { kind: "text", path: "enrichment.asnDatabase", label: "ASN 数据库", placeholder: "asn.mmdb", hint: "MaxMind DB 格式文件的路径" },
      { kind: "number", path: "enrichment.cacheTTLSeconds", label: "缓存时间（秒）", placeholder: "86400", min: 1, max: 30 * 24 * 3600 },
      { kind: "number", path: "enrichment.lookupsPerMinute", label: "每分钟查询数", placeholder: "30", min: 1, max: LIMIT },
      { kind: "number", path: "enrichment.queueSize", label: "队列长度", placeholder: "256", min: 1, max: LIMIT, hint: "队列满后，新的条目会被丢弃" },
      { kind: "env", variable: "ABUSEIPDB_API_KEY", label: "AbuseIPDB API Key" },
      { kind: "env", variable: "GREYNOISE_API_KEY", label: "GreyNoise API Key" },
    ],
  },
  {
    title: "引爆",
    description: "允许 gideon detonate 在你提供的沙箱中运行捕获的文件，也就是真实的恶意软件。没有可靠的隔离环境时请保持关闭",
    fields: [
      { kind: "switch", path: "detonation.enabled", label: "启用" },
      {
        kind: "select",
        path: "detonation.runner",
        label: "运行方式",
        options: [
          { value: "wrapper", label: "wrapper（你的沙箱程序）" },
          { value: "fake", label: "fake（不执行任何内容）" },
        ],
      },
      { kind: "text", path: "detonation.wrapperPath", label: "沙箱程序路径", hint: "绝对路径；组和其他用户不能有写权限" },
      { kind: "text", path: "detonation.reportsDirectory", label: "报告目录", placeholder: "./detonation/reports", hint: "私有目录，位于隔离目录之外" },
      { kind: "text", path: "detonation.outputDirectory", label: "输出目录", placeholder: "./detonation/output", hint: "私有目录，位于隔离目录之外" },
      {
        kind: "select",
        path: "detonation.networkMode",
        label: "网络模式",
        options: [
          { value: "none", label: "none" },
          { value: "simulated", label: "simulated" },
          { value: "filtered", label: "filtered" },
        ],
        hint: "只写入报告，gideon 不会强制执行",
      },
      { kind: "number", path: "detonation.timeoutSeconds", label: "观察时间（秒）", placeholder: "90", min: 5, max: 600 },
      { kind: "number", path: "detonation.maxConcurrent", label: "同时引爆数", placeholder: "1", min: 1, max: 8 },
      { kind: "number", path: "detonation.maxPerHour", label: "每小时引爆数", placeholder: "10", min: 1, max: 1000 },
      { kind: "number", path: "detonation.maxOutputBytes", label: "单次输出上限（字节）", placeholder: "67108864", min: MIB, max: 1024 * MIB },
      { kind: "number", path: "detonation.maxReportsBytes", label: "报告目录上限（字节）", placeholder: "268435456", min: MIB, max: 1024 * 1024 * MIB, hint: "达到后不再开始引爆" },
      { kind: "switch", path: "detonation.auto.enabled", label: "自动引爆", hint: "无需请求即引爆下列类型的新文件" },
      { kind: "lines", path: "detonation.auto.mimeTypes", label: "MIME 类型", placeholder: "text/x-shellscript", hint: "每行一个，小写；自动引爆必填" },
      { kind: "number", path: "detonation.auto.maxPerHour", label: "每小时自动引爆数", placeholder: "5", min: 1, max: 1000 },
      { kind: "switch", path: "detonation.api.enabled", label: "引爆 API", hint: TOKEN_REQUIRED },
      { kind: "address", path: "detonation.api.listenAddress", label: "监听地址", placeholder: "127.0.0.1:2115", hint: LOOPBACK },
      { kind: "number", path: "detonation.api.requestsPerMinute", label: "每分钟请求数", placeholder: "30", min: 1, max: LIMIT },
      { kind: "secret", path: "detonation.api.bearerToken", label: "访问令牌" },
    ],
  },
  {
    title: "Gideon Cloud",
    description: "向 Gideon Cloud 上报事件，并从中获取配置",
    fields: [
      { kind: "switch", path: "gideon-cloud.enabled", label: "启用", hint: "需要接口地址和访问令牌" },
      { kind: "text", path: "gideon-cloud.uri", label: "接口地址", placeholder: "https://cloud.example.com" },
      { kind: "number", path: "gideon-cloud.pollingIntervalSeconds", label: "轮询间隔（秒）", placeholder: "15", min: 1 },
      { kind: "secret", path: "gideon-cloud.auth-token", label: "访问令牌" },
    ],
  },
  {
    title: "部署工具",
    description: "MCP 工具 gideon:deploy，可在运行时启动新服务。能调用它的人就能在主机上打开端口，只应在管理地址的 MCP 服务上声明",
    fields: [
      { kind: "switch", path: "mcp-deploy.enabled", label: "启用", hint: TOKEN_REQUIRED },
      { kind: "secret", path: "mcp-deploy.auth-token", label: "访问令牌" },
    ],
  },
]

type SettingField = Exclude<CoreField, { kind: "env" | "secret" }>
const SETTINGS = CORE_FORM.flatMap((s) => s.fields).filter((f): f is SettingField => f.kind !== "env" && f.kind !== "secret")

/**
 * Every setting the page can clear. When one is missing from a submitted form it was
 * cleared; any other key missing there is unknown to the form and must be kept.
 */
export const FORM_KEYS: ReadonlySet<string> = new Set([
  "logging.debug",
  "logging.debugReportCaller",
  "logging.logDisableTimestamp",
  "logging.logsPath",
  "prometheus.enabled",
  "prometheus.path",
  "prometheus.port",
  "tracings.rabbit-mq.enabled",
  ...SETTINGS.map((f) => f.path),
])

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v)

export const getSetting = (core: unknown, path: string) =>
  path.split(".").reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), core)

/** Immutable update; other keys are kept. An undefined value clears the setting. */
export function setSetting<C>(core: C, path: string, value: unknown): C {
  const set = (node: unknown, [key, ...rest]: string[]): Obj => {
    const base = isObj(node) ? node : {}
    return { ...base, [key]: rest.length ? set(base[key], rest) : value }
  }
  return set(core, path.split(".")) as C
}

/** The form's lists without the blank lines left from typing. */
export function trimLists<C>(core: C): C {
  return SETTINGS.filter((f) => f.kind === "lines").reduce((c, f) => {
    const v = getSetting(c, f.path)
    return Array.isArray(v) ? setSetting(c, f.path, v.map((s) => String(s).trim()).filter(Boolean)) : c
  }, core)
}

export interface CoreProblem {
  path: string
  message: string
  vars?: Vars
}

const ENV_REF = /^\$\{.*\}$/
const MIME = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/

function isAddress(v: string) {
  const m = /^(?:\[[^\][]+\]|[^:\][]*):(\d{1,5})$/.exec(v)
  return !!m && Number(m[1]) >= 1 && Number(m[1]) <= 65535
}

function isHttpUrl(v: string) {
  const url = URL.canParse(v) ? new URL(v) : null
  return !!url && /^https?:$/.test(url.protocol) && !!url.host
}

function check(field: SettingField, value: unknown): Omit<CoreProblem, "path"> | null {
  // A masked value is the saved one: the server checks it.
  if (value === undefined || value === null || value === "" || isSecretStatus(value) || isMasked(value)) return null
  switch (field.kind) {
    case "number": {
      if (value === 0) return null
      const { min, max } = field
      if (Number.isSafeInteger(value) && Number(value) >= min && (max === undefined || Number(value) <= max)) return null
      return max === undefined
        ? { message: "请输入不小于 {min} 的整数，留空使用默认值", vars: { min } }
        : { message: "请输入 {min} 到 {max} 之间的整数，留空使用默认值", vars: { min, max } }
    }
    case "address":
      return ENV_REF.test(String(value)) || isAddress(String(value).trim()) ? null : { message: "格式应为 host:端口，端口为 1 到 65535" }
    case "url":
      return ENV_REF.test(String(value)) || isHttpUrl(String(value).trim()) ? null : { message: "接口地址需以 http:// 或 https:// 开头" }
    case "select":
      return field.options.some((o) => o.value === String(value).trim().toLowerCase())
        ? null
        : { message: "可用的值：{values}", vars: { values: field.options.map((o) => o.value).join(", ") } }
    case "lines":
      return Array.isArray(value) && value.every((v) => String(v).trim() === "" || MIME.test(String(v).trim()))
        ? null
        : { message: "每行应为小写的 MIME 类型，例如 text/x-shellscript" }
    default:
      return null
  }
}

/**
 * What gideon would reject in the settings of CORE_FORM. Like gideon, it does not
 * check the values of a disabled feature, except that a number must be one: any
 * other value there keeps gideon from reading the file at all.
 */
export function coreProblems(core: unknown): CoreProblem[] {
  const problems: CoreProblem[] = []
  for (const field of SETTINGS) {
    const value = getSetting(core, field.path)
    const top = field.path.startsWith("tracings.") ? "tracings.liveEvents" : field.path.split(".")[0]
    const enabled = getSetting(core, `${top}.enabled`) === true
    const badNumber = field.kind === "number" && value !== undefined && value !== null && !Number.isSafeInteger(value)
    if (!enabled && !badNumber) continue
    const problem = check(field, value)
    if (problem) problems.push({ path: field.path, ...problem })
  }
  if (getSetting(core, "artifacts.enabled") === true) {
    const total = getSetting(core, "artifacts.maxTotalBytes") || 1024 * MIB
    const single = getSetting(core, "artifacts.maxArtifactBytes") || 5 * MIB
    if (Number(total) < Number(single) && !problems.some((p) => p.path === "artifacts.maxTotalBytes")) {
      problems.push({ path: "artifacts.maxTotalBytes", message: "不能小于单个文件上限" })
    }
  }
  return problems
}

/**
 * Settings that were given a URL with credentials in the browser. The server never
 * saves those from a form, so the page has to say so. Ones on disk arrive as a status.
 */
export function typedCredentials(core: unknown): CoreProblem[] {
  return SETTINGS.filter((f) => {
    const v = getSetting(core, f.path)
    return typeof v === "string" && SECRET_URL.test(v)
  }).map((f) => ({ path: f.path, message: "URL 中不能包含凭据，请在服务器的环境变量文件中设置" }))
}
