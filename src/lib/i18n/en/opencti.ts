// OpenCTI: the server and token on the core config page, and what is known beside source IPs and files.
const d: Record<string, string> = {
  // the card
  "在来源 IP 和捕获文件旁显示你的 OpenCTI 对它们的了解。设置后，日志中的公网来源 IP 和文件的 SHA-256 会发送到该服务器查询；遮盖列表中的值从不发送。":
    "Shows beside source IPs and captured files what your OpenCTI knows about them. Once it is set, the public source IPs in the log and the SHA-256 of files are sent to that server to look them up; values on the masking list never are.",
  "服务器和令牌": "Server and token",
  "OpenCTI 版本": "OpenCTI version",
  "此版本未经测试": "not tested with this version",
  "令牌到期": "Token expires",
  "服务器地址": "Server address",
  "API 令牌": "API token",
  "以 https:// 开头。像令牌一样隐藏，之后不会再显示": "Starts with https://. Hidden like the token, and never shown again",
  "留空则保留现在的服务器。更换服务器时需要重新输入令牌": "Leave empty to keep the current server. Another server needs its token entered too",
  "如果仪表盘部署在防火墙后面，可能需要先在那里允许新的服务器。内网地址默认被拒绝，只有服务器的环境可以允许。":
    "If the dashboard is deployed behind a firewall, a new server may first have to be allowed there. Private addresses are refused unless the server's environment allows them.",
  "保存并测试": "Save and test",
  "替换令牌或服务器": "Replace token or server",
  "移除服务器和令牌": "Remove server and token",
  "服务器和令牌已保存": "Server and token saved",
  "服务器和令牌已移除，不再发送任何请求": "Server and token removed. No more requests are sent",
  "继续显示上次的结果。": "The last results stay visible.",
  "地址无效：需要 https:// 开头的地址，不含凭据、? 和 #": "Invalid address: it has to start with https://, without credentials, ? or #",
  "令牌无效：需要 8 到 512 个可见的 ASCII 字符，不含空格和换行": "Invalid token: use 8 to 512 visible ASCII characters, without spaces or line breaks",
  "请输入服务器地址": "Enter the server address",
  "未找到": "Not found",

  // the result of a test, or why there is no answer (lib/opencti.ts)
  "OpenCTI 接受了此令牌，查询已开启": "OpenCTI accepted the token. Lookups are on",
  "尚未测试：测试成功后才会开始查询": "Not tested yet: lookups begin once a test succeeds",
  "无法连接到服务器。它可能被防火墙拦截": "The server can't be reached. It may be blocked by the firewall",
  "服务器的证书不被接受": "The server's certificate isn't accepted",
  "仪表盘自身的规则拒绝了此地址：它不是公网地址，服务器环境也没有允许它": "The dashboard's own rule refuses this address: it isn't public, and the server's environment doesn't allow it",
  "OpenCTI 拒绝了此令牌：它可能有误、已过期或已被撤销，或者其角色没有使用令牌的权限":
    "OpenCTI refused the token: it may be wrong, expired or revoked, or its role isn't allowed to use tokens",
  "令牌已过期。请在 OpenCTI 中创建新的令牌": "The token has expired. Create a new one in OpenCTI",
  "令牌缺少所需的权限：访问知识（Access knowledge）": "The token lacks a permission that is needed: Access knowledge",
  "OpenCTI 自己的允许列表拒绝了仪表盘的地址": "OpenCTI's own list of allowed addresses refuses the dashboard's address",
  "不支持此 OpenCTI 版本": "This version of OpenCTI isn't supported",
  "OpenCTI 要求稍后再试": "OpenCTI asks to try again later",
  "OpenCTI 出现错误，没有给出回答": "OpenCTI had an error and gave no answer",
  "该地址的回答不是来自受支持的 OpenCTI": "What answers at this address isn't a supported OpenCTI",

  // why nothing is sent (lib/opencti.ts); the rest is in ./otx
  "不会向 OpenCTI 发送任何内容，原因：": "Nothing is sent to OpenCTI, because:",
  "OpenCTI 设置已损坏或无法保存。移除后重新设置即可。": "The OpenCTI settings are damaged or can't be saved. Remove them and set them again.",
  "令牌文件已损坏或无法读取。请重新输入令牌。": "The token file is damaged or can't be read. Enter the token again.",
  "这不是生产构建：它只连接本机上的 OpenCTI 替身，而替身没有设置。": "This is not a production build: it only talks to a stand-in for OpenCTI on this machine, and none is set.",

  // what is known
  "尚未在 OpenCTI 查询": "Not looked up at OpenCTI yet",
  "OpenCTI 没有给出有效的回答（{age}）": "OpenCTI gave no valid answer ({age})",
  "OpenCTI 中与此值有关的条目，查询于{age}": "What OpenCTI has about this, looked up {age}",
  "OpenCTI 中与此值有关的条目，查询于{age}；目前无法重新查询": "What OpenCTI has about this, looked up {age}; it can't be looked up again at the moment",
  "报告 {n}": "Reports {n}",
  "指标 {n}": "Indicators {n}",
  "评分 {n}": "Score {n}",
  "无记录": "No record",
  "在 OpenCTI 中打开": "Open in OpenCTI",
  "打开的页面会显示服务器地址。": "The page that opens shows the server's address.",
}

export default d
