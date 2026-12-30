// What the browser and the server tell each other about AlienVault OTX (lib/server/otx).

/** Why nothing is sent to OTX. The texts name no value. */
export const OTX_PROBLEMS = {
  sensor_unconfirmed: "服务器的环境中没有 DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true，因此无法确定传感器自身的地址已在遮盖列表中。",
  sensor_unlisted: "遮盖列表中没有传感器的地址：「仅遮盖的 IP 地址」或「主机名」中至少要有一个公网 IP 地址。",
  no_entries: "遮盖列表为空。",
  file_bad: "遮盖列表文件已损坏、过大或无法读取。",
  file_missing: "遮盖列表文件不见了。",
  purge_bad: "清除标识符文件已损坏、过大或无法读取。",
  purge_missing: "清除标识符文件不见了。",
  env_bad: "服务器环境变量中的遮盖列表有无效的条目：它不是有效的 IP 地址、网段、主机名或用户名。含空格或特殊字符的用户名请改为加入「始终遮盖的值」。",
  env_missing: "以前在服务器环境变量中设置过遮盖列表，现在没有了。",
  config_bad: "仪表盘自身的配置（LLM 或通知渠道）无法读取，因此无法排除其中的地址。",
  settings_bad: "OTX 设置已损坏或无法保存。移除 Key 后重新设置即可。",
  key_bad: "Key 文件已损坏或无法读取。请替换 Key。",
  no_stand_in: "这不是生产构建：它只连接本机上的 OTX 替身，而替身没有设置。",
} as const
export type OtxProblem = keyof typeof OTX_PROBLEMS

/** Where an entry can be that looks like a mistyped address. Only one in the environment stops everything. */
export const BROKEN_ENTRIES = {
  env: "服务器环境变量：{n} 个。更正之前不会向 OTX 发送任何内容。",
  file: "始终遮盖的值：{n} 个",
  purge: "清除标识符文件：{n} 个",
} as const

/** GET /api/config/otx. Nothing of the key is ever in it. */
export interface OtxStatus {
  /** A key is stored. */
  set: boolean
  /** Nothing is sent while there is one. */
  problems: OtxProblem[]
  /** How many entries of the masking list look like a mistyped address, by where they are. */
  broken: Record<keyof typeof BROKEN_ENTRIES, number>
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
  /** For one address only: some names, which anyone can choose, and the address's page at OTX. */
  names?: string[]
  page?: string
}
/** By address. One that is masked or not public is not in it. */
export type PulsesByIp = Record<string, Pulses>
/** The one way to look a count up: a source in the log can be any text, "constructor" too. */
export const pulsesFor = (all: PulsesByIp | undefined, ip: string): Pulses | undefined => (all && Object.hasOwn(all, ip) ? all[ip] : undefined)
/** What some routes add to their answers. Without it, OTX is off or can't be asked. */
export interface WithPulses {
  otx?: PulsesByIp
}
