// Canaries: fake secrets planted in bait, and the events gideon logs when a client uses
// one. Shared by the browser, /api/canaries and the event views.
//
// A canary's value exists in one place only: the answer to the request that creates it
// (MintedCanary). Everything else is read through readCanary / readHit, which copy known
// fields only, so a value can't slip into a list, a detail view or a hit.
import type { GideonEvent } from "@/lib/types"

/** `Msg` of the event for a used canary. */
export const CANARY_MSG = "Canary triggered"

export const CANARY_TYPES = { credential: "用户名和密码", api_key: "API 密钥", url: "URL 路径" } as const
export type CanaryType = keyof typeof CANARY_TYPES

/**
 * Planted text that tells a language model to do something. gideon makes these itself, so
 * they can't be created here, and always gives a hit the severity "high", however often.
 */
export const PROMPT_BAIT = "prompt_bait"
/** Every type an event or list can have. "bait": a secret gideon made up for a bait file. */
export const CANARY_TYPE_LABELS: Record<string, string> = { ...CANARY_TYPES, bait: "诱饵文件中的密钥", [PROMPT_BAIT]: "提示词诱饵" }

/**
 * What a client did with prompt bait. Only an echo shows a language model: it did what the
 * text asks. A fetch is a lead: the token came back, in an opened address, a header, a login
 * or a body, and crawlers, scanners and copied text do that too. Bait on a web decoy asks for
 * a page request, so a hit on it is always a fetch.
 */
export const PROMPT_ECHO = "echo"
export const CANARY_ACTIONS: Record<string, string> = { echo: "照做了植入的指令", fetch: "诱饵中的令牌再次出现" }

/** Where a client used it. */
export const CANARY_WHERE: Record<string, string> = {
  ssh_login: "SSH 登录",
  telnet_login: "Telnet 登录",
  ftp_login: "FTP 登录",
  http_login: "HTTP 登录",
  http_header: "HTTP 请求头",
  http_query: "HTTP 查询参数",
  http_body: "HTTP 请求体",
  http_path: "HTTP 路径",
  mcp_header: "MCP 请求头",
  mcp_method: "MCP 方法",
  mcp_params: "MCP 参数",
  tcp_payload: "TCP 数据",
  command: "命令中",
}

/** The UI text for a known key, else the raw value. */
export const canaryLabel = (map: Record<string, string>, key: string, t: (k: string) => string) => (Object.hasOwn(map, key) ? t(map[key]) : key)

export interface Placement {
  service: string
  location: string
}

export interface Canary {
  id: string
  type: string
  label: string
  createdAt: string
  revokedAt: string | null
  placements: Placement[]
  hitCount: number
  lastHitAt: string | null
}

/** The only shape with a value. Never store, log or cache it. */
export interface MintedCanary extends Canary {
  /** Every type but a credential. */
  value?: string
  /** A credential. */
  username?: string
  password?: string
}

export interface CanaryHit {
  at: string
  /** Of the session or request that used it. */
  eventId: string
  protocol: string
  ip: string
  port: string
  service: string
  where: string
  /** Of prompt bait only, see CANARY_ACTIONS. */
  action: string
  first: boolean
  /** It was revoked before this use. */
  revoked: boolean
}

// ---- gideon's limits ----

export const MAX_CANARY_BODY = 16 * 1024
export const MAX_LABEL = 100
export const MAX_PLACEMENTS = 20
export const MAX_PLACE = 200
export const MAX_HITS = 100

/** gideon makes IDs from labels: lower-case words joined by single dashes, at most 63 bytes. */
export const isCanaryId = (v: unknown): v is string => typeof v === "string" && v.length <= 63 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v)

/** One line of printable characters. */
export const isCanaryText = (v: string, max: number) => /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]+$/u.test(v) && [...v].length <= max
export const isCanaryUsername = (v: string) => /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/.test(v)

export interface MintRequest {
  type: CanaryType
  label: string
  username?: string
  placements: Placement[]
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === "string" ? v : "")
const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0)

/** A request gideon would accept, trimmed, or null. */
export function parseMint(v: unknown): MintRequest | null {
  if (!isObj(v)) return null
  const { type, label, username, placements = [] } = v
  if (typeof type !== "string" || !Object.hasOwn(CANARY_TYPES, type)) return null
  if (typeof label !== "string" || !isCanaryText(label.trim(), MAX_LABEL)) return null
  if (username !== undefined && username !== "" && (type !== "credential" || typeof username !== "string" || !isCanaryUsername(username))) return null
  if (!Array.isArray(placements) || placements.length > MAX_PLACEMENTS) return null
  const places: Placement[] = []
  for (const p of placements) {
    const place = { service: str(isObj(p) && p.service).trim(), location: str(isObj(p) && p.location).trim() }
    if (!isCanaryText(place.service, MAX_PLACE) || !isCanaryText(place.location, MAX_PLACE)) return null
    places.push(place)
  }
  return { type: type as CanaryType, label: label.trim(), ...(username ? { username: username as string } : {}), placements: places }
}

// ---- Answers of gideon's API ----

/** A canary's metadata: known fields only, so never its value. */
export function readCanary(v: unknown): Canary | null {
  if (!isObj(v) || !isCanaryId(v.id) || typeof v.type !== "string") return null
  return {
    id: v.id,
    type: v.type,
    label: str(v.label),
    createdAt: str(v.createdAt),
    revokedAt: str(v.revokedAt) || null,
    placements: (Array.isArray(v.placements) ? v.placements : []).filter(isObj).slice(0, MAX_PLACEMENTS).map((p) => ({ service: str(p.service), location: str(p.location) })),
    hitCount: count(v.hitCount),
    lastHitAt: str(v.lastHitAt) || null,
  }
}

/** The answer to creating a canary: metadata and the value. */
export function readMinted(v: unknown): MintedCanary | null {
  const canary = readCanary(v)
  if (!canary || !isObj(v)) return null
  if (canary.type === "credential") return str(v.username) && str(v.password) ? { ...canary, username: str(v.username), password: str(v.password) } : null
  return str(v.value) ? { ...canary, value: str(v.value) } : null
}

/** One use of a canary: known fields of its event only. */
export function readHit(v: unknown): CanaryHit | null {
  if (!isObj(v) || !isObj(v.Canary)) return null
  return {
    at: str(v.DateTime),
    eventId: str(v.ID),
    protocol: str(v.Protocol),
    ip: str(v.SourceIp),
    port: str(v.SourcePort),
    service: str(v.Description),
    where: str(v.Canary.Where),
    action: str(v.Canary.Action),
    first: v.Canary.FirstHit === true,
    revoked: v.Canary.Revoked === true,
  }
}

// ---- Events ----

export interface CanaryUse {
  id: string
  type: string
  label: string
  placements: Placement[]
  where: string
  /** Of prompt bait only, see CANARY_ACTIONS. */
  action: string
  first: boolean
  hitCount: number
  revoked: boolean
}

/** The canary a "Canary triggered" event reports, or null. */
export function canaryOf(e: Pick<GideonEvent, "Msg" | "Canary">): CanaryUse | null {
  const c = e.Canary
  if (e.Msg !== CANARY_MSG || !isObj(c)) return null
  return {
    id: str(c.CanaryID),
    type: str(c.Type),
    label: str(c.Label),
    placements: (Array.isArray(c.PlacedIn) ? c.PlacedIn : []).filter(isObj).slice(0, MAX_PLACEMENTS).map((p) => ({ service: str(p.Service), location: str(p.Location) })),
    where: str(c.Where),
    action: str(c.Action),
    first: c.FirstHit === true,
    hitCount: count(c.HitCount),
    revoked: c.Revoked === true,
  }
}

/** One line for tables and feeds. */
export const canarySummary = (c: CanaryUse) => [c.label || c.id, c.where].filter(Boolean).join(" · ")

/** Text for the global search. */
export function canaryText(e: Pick<GideonEvent, "Msg" | "Canary">): string[] {
  const c = canaryOf(e)
  return c ? [c.id, c.type, c.label, c.where, ...c.placements.flatMap((p) => [p.service, p.location])].filter(Boolean) : []
}

// ---- Errors ----

/** Why a request failed, with the message shown for it. */
export const CANARY_ERRORS = {
  off: "未配置诱饵令牌接口",
  invalid: "请求无效",
  not_found: "没有此诱饵令牌",
  exists: "已有使用此名称或 ID 的诱饵令牌。名称不能重复使用，撤销后也不行",
  too_large: "请求过大",
  rate_limited: "请求过于频繁，请稍后再试",
  unavailable: "诱饵令牌登记表已满（最多 500 个）或暂时不可用",
  unauthorized: "gideon 拒绝了访问令牌，请检查 GIDEON_CANARY_TOKEN",
  misconfigured: "诱饵令牌接口配置有误，请检查 GIDEON_CANARY_URL",
  unreachable: "无法连接 gideon 的诱饵令牌接口",
  timeout: "gideon 响应超时",
} as const
export type CanaryErrorCode = keyof typeof CANARY_ERRORS

export interface CanaryFailure {
  error: string
  code: CanaryErrorCode
  /** Seconds. */
  retryAfter?: number
}
