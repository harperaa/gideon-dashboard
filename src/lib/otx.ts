// What the browser and the server tell each other about AlienVault OTX (lib/server/otx).

import { LIST_PROBLEMS, type BrokenEntries } from "./list-problems"

/** Why nothing is sent to OTX. The texts name no value. */
export const OTX_PROBLEMS = {
  ...LIST_PROBLEMS,
  settings_bad: "OTX 设置已损坏或无法保存。移除 Key 后重新设置即可。",
  key_bad: "Key 文件已损坏或无法读取。请替换 Key。",
  no_stand_in: "这不是生产构建：它只连接本机上的 OTX 替身，而替身没有设置。",
} as const
export type OtxProblem = keyof typeof OTX_PROBLEMS

/** Only one in the environment stops everything. */
export const BROKEN_ENTRIES = {
  env: "服务器环境变量：{n} 个。更正之前不会向 OTX 发送任何内容。",
  file: "始终遮盖的值：{n} 个",
  purge: "清除标识符文件：{n} 个",
} as const satisfies Record<keyof BrokenEntries, string>

/** GET /api/config/otx. Nothing of the key is ever in it. */
export interface OtxStatus {
  /** A key is stored. */
  set: boolean
  /** Nothing is sent while there is one. */
  problems: OtxProblem[]
  /** How many entries of the masking list look like a mistyped address, by where they are. */
  broken: BrokenEntries
  /** OTX refused the key: nothing is sent until it is tested or replaced. */
  paused: boolean
  /** The last request got no answer. */
  down: boolean
  /** The next request is made then, when OTX was down or asked to wait. */
  retryAt: number | null
}

export type OtxTest = "ok" | "rejected" | "limited" | "unavailable" | "invalid" | "off"

/** What is known of one address. Without a count: not looked up yet, or no valid answer. */
export interface Pulses {
  count: number | null
  /** When OTX was asked. */
  at?: number
  /** The count is older than it should be, because OTX could not be asked again. */
  old?: true
  /** One of our own pulses may be in it, so it can be lower. */
  atMost?: true
  falsePositive?: true
  whitelisted?: true
  /** The address's page at OTX. Only the server makes this link, for an address that may be sent there. */
  page?: string
  /** For one address only: some names, which anyone can choose. */
  names?: string[]
}
/** By address. One that is masked or not public is not in it. */
export type PulsesByIp = Record<string, Pulses>
/** What some routes add to their answers. Without it, OTX is off or can't be asked. */
export interface WithPulses {
  otx?: PulsesByIp
}
