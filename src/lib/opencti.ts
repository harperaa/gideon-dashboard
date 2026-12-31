// What the browser and the server tell each other about OpenCTI (lib/server/opencti). The
// server's address and the token are never in it.
import { LIST_PROBLEMS } from "./list-problems"

/** Why nothing is sent to OpenCTI. The texts name no value. */
export const OPENCTI_PROBLEMS = {
  ...LIST_PROBLEMS,
  settings_bad: "OpenCTI 设置已损坏或无法保存。移除后重新设置即可。",
  token_bad: "令牌文件已损坏或无法读取。请重新输入令牌。",
  no_stand_in: "这不是生产构建：它只连接本机上的 OpenCTI 替身，而替身没有设置。",
} as const
export type OpenctiProblem = keyof typeof OPENCTI_PROBLEMS

/** The versions this was written for: 7.x from here on. */
export const TESTED_FROM = [7, 261224, 0] as const

/** What came of a test, or why lookups are paused or get no answer. */
export const OPENCTI_RESULTS = {
  ok: "OpenCTI 接受了此令牌，查询已开启",
  untested: "尚未测试：测试成功后才会开始查询",
  unreachable: "无法连接到服务器。它可能被防火墙拦截",
  certificate: "服务器的证书不被接受",
  address: "仪表盘自身的规则拒绝了此地址：它不是公网地址，服务器环境也没有允许它",
  rejected: "OpenCTI 拒绝了此令牌：它可能有误、已过期或已被撤销，或者其角色没有使用令牌的权限",
  expired: "令牌已过期。请在 OpenCTI 中创建新的令牌",
  forbidden: "令牌缺少所需的权限：访问知识（Access knowledge）",
  ip_forbidden: "OpenCTI 自己的允许列表拒绝了仪表盘的地址",
  version: "不支持此 OpenCTI 版本",
  limited: "OpenCTI 要求稍后再试",
  unavailable: "OpenCTI 出现错误，没有给出回答",
  invalid: "该地址的回答不是来自受支持的 OpenCTI",
  off: "没有发送请求：请先解决列出的问题",
} as const
export type OpenctiResult = keyof typeof OPENCTI_RESULTS

/** Why nothing can be shared to OpenCTI, though lookups may work. */
export const SHARING_BLOCKS = {
  version: "只能共享到 7.261224.0 及之后的 7.x 版本；更早的版本未经测试",
  /** Only shown, never stored: see `blocksOf` in lib/server/opencti/client. */
  retest: "共享之前需要再次测试连接：上次测试没有把此版本视为受支持的版本",
  create: "令牌缺少所需的权限：创建和更新知识（Create / Update knowledge）",
  amber: "令牌的用户不能使用 TLP:AMBER 标记",
  confidence: "令牌的用户没有设置最高置信度",
  unknown: "无法读取共享所需的权限，请再次测试",
} as const
export type SharingBlock = keyof typeof SHARING_BLOCKS
/** What the last test found out about sharing, without writing anything. */
export interface SharingRights {
  /** Nothing is shared while there is one. */
  blocks: SharingBlock[]
  /** Whether what was shared can be removed again. */
  canDelete: boolean
}

/** GET /api/config/opencti. */
export interface OpenctiStatus {
  /** An address and a token are stored. */
  set: boolean
  /** Nothing is sent while there is one. */
  problems: OpenctiProblem[]
  /** Why nothing is looked up until the next test. */
  paused: OpenctiResult | null
  /** Why the last request got no answer. What is known stays. */
  down: OpenctiResult | null
  /** The next request is made then. */
  retryAt: number | null
  /** As the last test found it. */
  version: string | null
  tested: boolean
  /** When the token expires, if the server said so. */
  expiresAt: number | null
  /** Null until a test succeeds. `canDelete` is null when it couldn't be read. */
  sharing: { blocks: SharingBlock[]; canDelete: boolean | null } | null
}

/** What is known of one address or file. `known` is null when it wasn't looked up yet, or got no valid answer. */
export interface Known {
  known: boolean | null
  /** When OpenCTI was asked. */
  at?: number
  /** Older than it should be, because OpenCTI could not be asked again. */
  old?: true
  /** Null: the answer had no valid number. */
  reports?: number | null
  indicators?: number | null
  /** 0 to 100, or null when OpenCTI has none. */
  score?: number | null
  /** OpenCTI's ID of its entry, for a link. */
  id?: string
}
/** By address or hash. One that is masked or not public is not in it. */
export type KnownByValue = Record<string, Known>
/** What some routes add to their answers. Without it, OpenCTI is off or can't be asked. */
export interface WithKnown {
  opencti?: KnownByValue
}
