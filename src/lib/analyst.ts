// Operator questions to gideon's analyst: what the browser and /api/analyst/ask exchange.

/** gideon's own limits. */
export const MAX_QUESTION_BYTES = 4000
export const MAX_SESSION_ID_BYTES = 128
/** Of a question on the docs page; the server fills the rest of MAX_QUESTION_BYTES with docs excerpts. */
export const MAX_DOCS_QUESTION_BYTES = 800
export const isSha256 = (v: string) => /^[0-9a-f]{64}$/.test(v)

export const byteLength = (s: string) => new TextEncoder().encode(s).length

export interface AskRequest {
  question: string
  sessionId?: string
  sha256?: string
}

export interface AskAnswer {
  /** Plain text written by a model that read attacker input. */
  answer: string
  provider: string
  model: string
  /** Set when the dashboard shows only the start of it (docs questions). */
  clipped?: boolean
}

/** Why a question got no answer, with the message shown for it. */
export const ASK_ERRORS = {
  off: "未配置分析员",
  invalid: "问题无效",
  too_large: "问题过长",
  rate_limited: "提问过于频繁，请稍后再试",
  busy: "分析员正忙，请稍后再试",
  unauthorized: "分析员拒绝了访问令牌，请检查 GIDEON_ANALYST_TOKEN",
  misconfigured: "分析员地址配置有误，请检查 GIDEON_ANALYST_URL",
  not_found: "分析员没有此会话或文件的记录（可能已过期或尚未分析）",
  model_failed: "模型不可用或回答无效",
  model_unavailable: "目前无法连接模型服务，请稍后再试",
  model_timeout: "模型响应时间过长，请缩短问题或稍后再试",
  model_rate_limited: "模型服务限制了请求频率，请稍后再试",
  model_bad_reply: "模型的回答为空或过长，请换一种问法",
  analysis_unavailable: "gideon 无法读取此会话或文件已存储的分析",
  unreachable: "无法连接分析员",
  timeout: "分析员响应超时",
} as const
export type AskErrorCode = keyof typeof ASK_ERRORS

export interface AskFailure<Code extends string = AskErrorCode> {
  error: string
  code: Code
  /** Seconds. */
  retryAfter?: number
}

/** Why a file's analysis was not run again, with the message shown for it. */
export const REANALYZE_ERRORS = {
  off: ASK_ERRORS.off,
  invalid: "文件哈希无效",
  not_stored: "gideon 没有存储此文件，无法重新分析",
  in_progress: "此文件正在分析中；结果会显示在此处",
  rate_limited: "重新分析过于频繁，请稍后再试",
  queue_full: "等待分析的文件过多，请稍后再试",
  no_report: "gideon 没有此文件的静态报告",
  analysis_unavailable: "gideon 目前无法分析文件：gideon analyze 未运行或未配置报告目录",
  busy: ASK_ERRORS.busy,
  unauthorized: ASK_ERRORS.unauthorized,
  misconfigured: ASK_ERRORS.misconfigured,
  method_not_allowed: "gideon 不接受此请求方法，请检查 GIDEON_ANALYST_URL 及其前面的代理",
  unsupported_media_type: "gideon 不接受此请求的内容类型，请检查 GIDEON_ANALYST_URL 前面的代理",
  request_too_large: "gideon 认为请求过大，请检查 GIDEON_ANALYST_URL 前面的代理",
  invalid_request: "gideon 认为请求无效，仪表盘与 gideon 的版本可能不匹配",
  unsupported: "此版本的 gideon 不支持重新分析",
  failed: "gideon 无法重新分析此文件，原因见其日志",
  unreachable: ASK_ERRORS.unreachable,
  timeout: ASK_ERRORS.timeout,
} as const
export type ReanalyzeErrorCode = keyof typeof REANALYZE_ERRORS
export type ReanalyzeFailure = AskFailure<ReanalyzeErrorCode>
