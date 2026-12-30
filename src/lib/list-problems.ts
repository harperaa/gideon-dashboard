// Why nothing may be sent to another service (lib/server/owner-check). The texts name no value.
export const LIST_PROBLEMS = {
  sensor_unconfirmed: "服务器的环境中没有 DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true，因此无法确定传感器自身的地址已在遮盖列表中。",
  sensor_unlisted: "遮盖列表中没有传感器的地址：「仅遮盖的 IP 地址」或「主机名」中至少要有一个公网 IP 地址。",
  no_entries: "遮盖列表为空。",
  file_bad: "遮盖列表文件已损坏、过大或无法读取。",
  file_missing: "遮盖列表文件不见了。",
  purge_bad: "清除标识符文件已损坏、过大或无法读取。",
  purge_missing: "清除标识符文件不见了。",
  env_bad: "服务器环境变量中的遮盖列表有无效的条目：它不是有效的 IP 地址、网段、主机名或用户名。含空格或特殊字符的用户名请改为加入「始终遮盖的值」。",
  env_missing: "以前在服务器环境变量中设置过遮盖列表，现在没有了。",
  config_bad: "仪表盘自身的配置（LLM、通知渠道或 OpenCTI）无法读取，因此无法排除其中的地址。",
} as const
export type ListProblem = keyof typeof LIST_PROBLEMS

/** How many entries look like a mistyped address: in the environment, the masking list and the purge file. */
export type BrokenEntries = Record<"env" | "file" | "purge", number>
