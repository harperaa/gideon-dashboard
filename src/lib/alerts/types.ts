// Shared (client + server) alerting model.
// Labels are Chinese i18n keys: render them through t() (see @/lib/i18n).
import { CANARY_MSG, PROMPT_BAIT } from "@/lib/canary"
import { zh, type T } from "@/lib/i18n"

/** Event fields a condition or group-by can reference (tracer.Event keys, or a path into one). */
export const ALERT_FIELDS = [
  { value: "Protocol", label: "协议" },
  { value: "Status", label: "状态" },
  { value: "SourceIp", label: "来源 IP" },
  { value: "User", label: "用户名" },
  { value: "Password", label: "密码" },
  { value: "Command", label: "命令" },
  { value: "RequestURI", label: "请求路径" },
  { value: "HTTPMethod", label: "HTTP 方法" },
  { value: "UserAgent", label: "User-Agent" },
  { value: "Body", label: "请求体" },
  { value: "Description", label: "服务描述" },
  { value: "Msg", label: "消息" },
  { value: "Client", label: "客户端" },
  { value: "Handler", label: "处理器" },
  { value: "Canary.Type", label: "诱饵令牌的类型" },
] as const
export type AlertField = (typeof ALERT_FIELDS)[number]["value"]

export const CONDITION_OPS = [
  { value: "eq", label: "等于" },
  { value: "neq", label: "不等于" },
  { value: "contains", label: "包含" },
  { value: "not_contains", label: "不包含" },
  { value: "regex", label: "匹配正则" },
  { value: "not_regex", label: "不匹配正则" },
  { value: "not_empty", label: "非空" },
] as const
export type ConditionOp = (typeof CONDITION_OPS)[number]["value"]

export interface Condition {
  field: AlertField
  op: ConditionOp
  value: string
}

export const THRESHOLD_OPS = [
  { value: "gte", label: "≥", fn: (a: number, b: number) => a >= b },
  { value: "gt", label: ">", fn: (a: number, b: number) => a > b },
  { value: "lt", label: "<", fn: (a: number, b: number) => a < b },
  { value: "lte", label: "≤", fn: (a: number, b: number) => a <= b },
] as const
export type ThresholdOp = (typeof THRESHOLD_OPS)[number]["value"]

export const SEVERITIES = [
  { value: "info", label: "提示" },
  { value: "warning", label: "警告" },
  { value: "critical", label: "严重" },
] as const
export type Severity = (typeof SEVERITIES)[number]["value"]

export const WINDOWS = [
  { value: "1m", label: "1 分钟", ms: 60_000 },
  { value: "5m", label: "5 分钟", ms: 5 * 60_000 },
  { value: "15m", label: "15 分钟", ms: 15 * 60_000 },
  { value: "1h", label: "1 小时", ms: 3600_000 },
  { value: "6h", label: "6 小时", ms: 6 * 3600_000 },
  { value: "24h", label: "24 小时", ms: 24 * 3600_000 },
] as const
export type AlertWindow = (typeof WINDOWS)[number]["value"]

export interface AlertRule {
  id: string
  name: string
  enabled: boolean
  severity: Severity
  /** All conditions must hold (AND). */
  conditions: Condition[]
  window: AlertWindow
  thresholdOp: ThresholdOp
  threshold: number
  /** Count per distinct value of this field; each group fires independently. */
  groupBy?: AlertField | null
  /** How often the rule is evaluated, seconds. */
  intervalSeconds: number
  /** Minimum time between two notifications for the same rule + group, minutes. */
  cooldownMinutes: number
  /** Channel ids to notify. */
  channels: string[]
}

export const CHANNEL_TYPES = [
  { value: "webhook", label: "通用 Webhook (JSON)" },
  { value: "feishu", label: "飞书机器人" },
  { value: "dingtalk", label: "钉钉机器人" },
  { value: "wecom", label: "企业微信机器人" },
  { value: "slack", label: "Slack" },
  { value: "discord", label: "Discord" },
  { value: "telegram", label: "Telegram Bot" },
] as const
export type ChannelType = (typeof CHANNEL_TYPES)[number]["value"]

export interface Channel {
  id: string
  name: string
  type: ChannelType
  enabled: boolean
  url: string
  /** webhook: HMAC key; feishu/dingtalk: signing secret. */
  secret?: string
  /** telegram only */
  chatId?: string
  /** webhook only: extra request headers */
  headers?: Record<string, string>
}

export interface AlertsConfig {
  rules: AlertRule[]
  channels: Channel[]
}

export interface GroupCount {
  key: string // "" when the rule is not grouped
  count: number
}

export interface Delivery {
  channelId: string
  channelName: string
  ok: boolean
  error?: string
}

export interface HistoryEntry {
  id: string
  at: string
  ruleId: string
  ruleName: string
  severity: Severity
  /** Fired for prompt bait only, so below the rule's own level (see byLevel). */
  promptBait?: boolean
  window: AlertWindow
  thresholdOp: ThresholdOp
  threshold: number
  groupBy?: AlertField | null
  groups: GroupCount[]
  deliveries: Delivery[]
}

/** Result of evaluating a rule once (also returned by the dry-run API). */
export interface Evaluation {
  query?: string
  groups: GroupCount[]
  firing: GroupCount[]
  error?: string
}

export function newId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
}

export function fieldLabel(f: string, t: T = zh) {
  const label = ALERT_FIELDS.find((x) => x.value === f)?.label
  return label ? t(label) : f
}

export const windowLabel = (w: string, t: T = zh) => {
  const label = WINDOWS.find((x) => x.value === w)?.label
  return label ? t(label) : w
}

export function describeRule(r: AlertRule, t: T = zh) {
  const conds = r.conditions.length
    ? r.conditions
        .map((c) => {
          const label = CONDITION_OPS.find((o) => o.value === c.op)?.label
          const op = label ? t(label) : c.op
          const field = fieldLabel(c.field, t)
          return c.op === "not_empty" ? `${field} ${op}` : `${field} ${op} "${c.value}"`
        })
        .join(t(" 且 "))
    : t("所有事件")
  const op = THRESHOLD_OPS.find((o) => o.value === r.thresholdOp)?.label ?? r.thresholdOp
  return t("{conds}：{window}内{per}计数 {op} {threshold}", {
    conds,
    window: windowLabel(r.window, t),
    per: r.groupBy ? t("每个{field} ", { field: fieldLabel(r.groupBy, t) }) : "",
    op,
    threshold: r.threshold,
  })
}

export const NOT_PROMPT_BAIT: Condition = { field: "Canary.Type", op: "neq", value: PROMPT_BAIT }

/** Starter rules offered in the UI. */
export const RULE_PRESETS: { label: string; rule: Omit<AlertRule, "id" | "channels"> }[] = [
  {
    label: "诱饵令牌被使用",
    rule: {
      name: "诱饵令牌被使用",
      enabled: true,
      severity: "critical",
      conditions: [{ field: "Msg", op: "eq", value: CANARY_MSG }, NOT_PROMPT_BAIT],
      window: "5m",
      thresholdOp: "gte",
      threshold: 1,
      groupBy: "SourceIp",
      intervalSeconds: 60,
      cooldownMinutes: 30,
    },
  },
  {
    // For every action: a token that only came back is a lead, so the name claims no more than a use.
    label: "触发了提示词诱饵",
    rule: {
      name: "触发了提示词诱饵",
      enabled: true,
      severity: "warning",
      conditions: [{ field: "Msg", op: "eq", value: CANARY_MSG }, { field: "Canary.Type", op: "eq", value: PROMPT_BAIT }],
      window: "5m",
      thresholdOp: "gte",
      threshold: 1,
      groupBy: "SourceIp",
      intervalSeconds: 60,
      cooldownMinutes: 30,
    },
  },
  {
    label: "SSH/TELNET 登录成功",
    rule: {
      name: "攻击者登录成功",
      enabled: true,
      severity: "critical",
      conditions: [
        { field: "Protocol", op: "regex", value: "^(SSH|TELNET)$" },
        { field: "Status", op: "eq", value: "Start" },
      ],
      window: "5m",
      thresholdOp: "gte",
      threshold: 1,
      groupBy: "SourceIp",
      intervalSeconds: 60,
      cooldownMinutes: 30,
    },
  },
  {
    label: "下载执行恶意载荷",
    rule: {
      name: "恶意载荷下载",
      enabled: true,
      severity: "critical",
      conditions: [{ field: "Command", op: "regex", value: "(wget|curl|tftp|ftpget)\\s" }],
      window: "5m",
      thresholdOp: "gte",
      threshold: 1,
      groupBy: "SourceIp",
      intervalSeconds: 60,
      cooldownMinutes: 60,
    },
  },
  {
    label: "单 IP 高频扫描",
    rule: {
      name: "高频扫描",
      enabled: true,
      severity: "warning",
      conditions: [],
      window: "5m",
      thresholdOp: "gte",
      threshold: 1000,
      groupBy: "SourceIp",
      intervalSeconds: 60,
      cooldownMinutes: 60,
    },
  },
  {
    // Any MCP event: connecting and listing the tools are some too.
    label: "MCP 客户端连接或调用工具",
    rule: {
      name: "MCP 客户端连接或调用工具",
      enabled: true,
      severity: "warning",
      conditions: [{ field: "Protocol", op: "eq", value: "MCP" }],
      window: "5m",
      thresholdOp: "gte",
      threshold: 1,
      groupBy: "SourceIp",
      intervalSeconds: 60,
      cooldownMinutes: 30,
    },
  },
  {
    label: "蜜罐无事件（疑似停摆）",
    rule: {
      name: "gideon 无事件",
      enabled: true,
      severity: "critical",
      conditions: [],
      window: "1h",
      thresholdOp: "lt",
      threshold: 1,
      groupBy: null,
      intervalSeconds: 300,
      cooldownMinutes: 180,
    },
  },
]
