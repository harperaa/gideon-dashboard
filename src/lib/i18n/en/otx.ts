// AlienVault OTX: the key on the core config page, and the counts beside source IPs.
const d: Record<string, string> = {
  // the card
  "在来源 IP 旁显示它出现在多少个 OTX 脉冲中。设置 Key 后，日志中的公网来源 IP 会发送到 otx.alienvault.com 查询，文件哈希只在生成共享预览时发送；遮盖列表中的值从不发送。没有 Key 时不发送任何内容。":
    "Shows beside a source IP how many OTX pulses it is in. Once a key is set, the public source IPs in the log are sent to otx.alienvault.com to look them up, and file hashes only when you make a preview for sharing; values on the masking list never are. Nothing is sent without a key.",
  "只保存在服务器上，之后不会再显示": "Stored on the server only, and never shown again",
  "保存 Key": "Save key",
  "测试 Key": "Test key",
  "替换 Key": "Replace key",
  "移除 Key": "Remove key",
  "Key 已保存": "Key saved",
  "Key 已移除，不再发送任何请求": "Key removed. No more requests are sent",
  "Key 无效：需要 8 到 256 个可见的 ASCII 字符，不含空格和换行": "Invalid key: use 8 to 256 visible ASCII characters, without spaces or line breaks",
  "下次请求：{when}": "Next request: {when}",
  "遮盖列表正常，传感器的地址也已确认在其中。": "The masking list is in order, and the sensor's addresses are confirmed to be on it.",
  "OTX 拒绝了此 Key，查询已暂停。请测试或替换 Key。": "OTX refused this key, so lookups are paused. Test or replace the key.",
  "OTX 目前没有响应；继续显示上次的数量。": "OTX isn't answering at the moment. The last counts stay visible.",

  // the result of a test
  "OTX 接受了此 Key": "OTX accepted the key",
  "OTX 拒绝了此 Key": "OTX refused the key",
  "OTX 要求稍后再试": "OTX asks to try again later",
  "OTX 没有响应": "OTX did not answer",
  "OTX 的回答无法识别": "OTX gave an answer that makes no sense",
  "没有发送请求：请先解决列出的问题": "No request was sent: solve the problems in the list first",

  // why nothing is sent (lib/otx.ts)
  "不会向 OTX 发送任何内容，原因：": "Nothing is sent to OTX, because:",
  "服务器的环境中没有 DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true，因此无法确定传感器自身的地址已在遮盖列表中。":
    "The server's environment doesn't have DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true, so it isn't certain that the sensor's addresses are on the masking list.",
  "遮盖列表中没有传感器的地址：「仅遮盖的 IP 地址」或「主机名」中至少要有一个公网 IP 地址。":
    "The masking list has no address of the sensor: at least one public IP address must be under “Mask-only IP addresses” or “Hostname”.",
  "遮盖列表为空。": "The masking list is empty.",
  "遮盖列表文件已损坏、过大或无法读取。": "The file with the masking list is damaged, too large or can't be read.",
  "遮盖列表文件不见了。": "The file with the masking list is gone.",
  "清除标识符文件已损坏、过大或无法读取。": "The file with the purge identifiers is damaged, too large or can't be read.",
  "清除标识符文件不见了。": "The file with the purge identifiers is gone.",
  "服务器环境变量中的遮盖列表有无效的条目：它不是有效的 IP 地址、网段、主机名或用户名。含空格或特殊字符的用户名请改为加入「始终遮盖的值」。":
    "The masking list in the server's environment has an invalid entry: it is no valid IP address, range, host name or username. Put a username with spaces or special characters on the list of always masked values instead.",
  "以前在服务器环境变量中设置过遮盖列表，现在没有了。": "The server's environment had a masking list before, and now it has none.",
  "仪表盘自身的配置（LLM、通知渠道或 OpenCTI）无法读取，因此无法排除其中的地址。":
    "The dashboard's own settings (LLM, notification channels or OpenCTI) can't be read, so the addresses in them can't be excluded.",
  "OTX 设置已损坏或无法保存。移除 Key 后重新设置即可。": "The OTX settings are damaged or can't be saved. Remove the key and set it again.",
  "Key 文件已损坏或无法读取。请替换 Key。": "The key file is damaged or can't be read. Replace the key.",
  "这不是生产构建：它只连接本机上的 OTX 替身，而替身没有设置。": "This is not a production build: it only talks to a stand-in for OTX on this machine, and none is set.",

  // entries that look like a mistyped address
  "有些条目看起来像写错的 IP 地址，因此原本要遮盖的地址没有被遮盖：": "Some entries look like a mistyped IP address, so the address that was meant isn't masked:",
  "服务器环境变量：{n} 个。更正之前不会向 OTX 发送任何内容。": "In the server's environment: {n}. Nothing is sent to OTX until it is corrected.",
  "始终遮盖的值：{n} 个": "Always masked values: {n}",
  "清除标识符文件：{n} 个": "In the file with the purge identifiers: {n}",

  // the counts
  "OTX 脉冲": "OTX pulses",
  "包含此 IP 的 OTX 脉冲数，查询于{age}": "OTX pulses with this IP, looked up {age}",
  "包含此 IP 的 OTX 脉冲数，查询于{age}；目前无法重新查询": "OTX pulses with this IP, looked up {age}; it can't be looked up again at the moment",
  "尚未在 OTX 查询此 IP": "This IP has not been looked up at OTX yet",
  "OTX 没有给出有效的脉冲数（{age}）": "OTX gave no valid number of pulses ({age})",
  "已知误报": "Known false positive",
  "在白名单中": "Whitelisted",
  "在 OTX 中打开": "Open in OTX",
  "OTX {count}：在 OTX 中打开，新标签页": "OTX {count}: open in OTX, new tab",
  "还有 {n} 个": "{n} more",
  "最多为此数：其中可能有自己共享的脉冲。": "It can be lower: a pulse shared from here may be among them.",
}

export default d
