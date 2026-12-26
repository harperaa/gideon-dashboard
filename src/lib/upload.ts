// Operator sample upload: what the browser, /api/artifacts/upload and gideon exchange.
// The file is treated as live malware: it is passed on as bytes and never shown.
import { isSha256 } from "@/lib/analyst"
import { getSetting } from "@/lib/core-fields"

/** The only accepted body: the file itself. Browsers can't send it cross-origin without a preflight. */
export const UPLOAD_TYPE = "application/octet-stream"
/** The file's name, percent-encoded by the browser. Only a label in gideon's metadata. */
export const FILENAME_HEADER = "X-Filename"

/** gideon's default for artifacts.maxArtifactBytes. */
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
/**
 * Next.js holds the body of every request that passes src/proxy.ts in memory and silently
 * cuts it off here. Same value as experimental.proxyClientMaxBodySize in next.config.ts.
 * Only uploads after login may be this large (src/lib/server/body-gate.ts).
 */
export const BODY_BUFFER_BYTES = 10 * 1024 * 1024

/** The largest file accepted: gideon's own limit, as far as the dashboard can receive it. */
export function uploadLimit(core: unknown): number {
  const n = Number(getSetting(core, "artifacts.maxArtifactBytes"))
  return Math.min(Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_BYTES, BODY_BUFFER_BYTES)
}

export interface UploadResult {
  sha256: string
  md5: string
  /** Empty when none could be computed. */
  ssdeep: string
  size: number
  /** Detected from the content, so whoever made the file chose it. */
  mimeType: string
  stored: boolean
  duplicate: boolean
}

/** The known fields of an answer, or null when it isn't one. */
export function readUploadResult(v: unknown): UploadResult | null {
  if (typeof v !== "object" || v === null) return null
  const { sha256, md5, ssdeep, size, mimeType, stored, duplicate } = v as Record<string, unknown>
  if (typeof sha256 !== "string" || !isSha256(sha256)) return null
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return null
  if (typeof stored !== "boolean" || typeof duplicate !== "boolean") return null
  const text = (x: unknown) => (typeof x === "string" ? x : "")
  return { sha256, md5: text(md5), ssdeep: text(ssdeep), size, mimeType: text(mimeType), stored, duplicate }
}

/** Why a file was not stored, with the message shown for it. */
export const UPLOAD_ERRORS = {
  off: "未启用样本上传",
  invalid: "文件为空或未完整送达",
  wrong_type: "请求必须是文件本身（application/octet-stream）",
  length_required: "请求缺少 Content-Length",
  too_large: "文件超过大小上限",
  rate_limited: "上传过于频繁，请稍后再试",
  busy: "gideon 正忙，请稍后再试",
  full: "隔离目录已满，文件未存储",
  unauthorized: "gideon 拒绝了访问令牌，请检查 GIDEON_UPLOAD_TOKEN",
  misconfigured: "上传地址配置有误，请检查 GIDEON_UPLOAD_URL",
  failed: "gideon 无法存储文件，原因见其日志",
  unreachable: "无法连接 gideon 的上传接口",
  timeout: "gideon 响应超时，可以重新发送同一文件",
} as const
export type UploadErrorCode = keyof typeof UPLOAD_ERRORS

export interface UploadFailure {
  error: string
  code: UploadErrorCode
  /** Seconds. */
  retryAfter?: number
  /** The hashes, when gideon processed the file but could not store it. */
  result?: UploadResult
}
