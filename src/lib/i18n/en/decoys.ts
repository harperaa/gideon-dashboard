// Decoy profiles and pack, FTP settings, rule severity, value checks.
const d: Record<string, string> = {
  // profiles
  "HTTP 管理面板、暴露的文件和目录迷宫": "HTTP admin panels, exposed files and a directory maze",
  "Redis、MySQL、PostgreSQL、SQL Server 和 Memcached": "Redis, MySQL, PostgreSQL, SQL Server and Memcached",
  "Docker API、Jenkins、Grafana、Kubernetes API 和 Ollama": "Docker API, Jenkins, Grafana, Kubernetes API and Ollama",
  "FTP、SMB、LDAP、RDP、VNC、SSH 和 Telnet": "FTP, SMB, LDAP, RDP, VNC, SSH and Telnet",

  // dialog
  "添加诱饵": "Add decoys",
  "选择一个或多个配置组合，也可以单独勾选文件。文件来自 gideon 自带的诱饵包。":
    "Choose one or more profiles, or tick single files. The files come with gideon's decoy pack.",
  "配置组合": "Profiles",
  "文件": "Files",
  "已选 {n} 个": "{n} selected",
  "已存在": "Exists",
  "下一步": "Next",
  "确认要写入的服务": "Review the services to write",
  "不会覆盖任何未勾选的文件。": "No file is overwritten unless you tick it.",
  "覆盖": "Overwrite",
  "新建": "New",
  "保留现有文件": "Existing file is kept",
  "替换现有内容；文件中的密钥会保留": "Replaces the current content; secrets in the file are kept",
  "替换现有内容；文件中的密钥会保留，服务仍保持停用":
    "Replaces the current content; secrets in the file are kept and the service stays disabled",
  "覆盖 {file}": "Overwrite {file}",
  "端口冲突：gideon 无法同时启动这些服务": "Port conflicts: gideon cannot start these services together",
  "端口 {port}：{file} 与 {other}": "Port {port}: {file} and {other}",
  "请停用其中一个，或在添加后修改监听地址。": "Disable one of them, or change its listen address after adding.",
  "没有端口冲突": "No port conflicts",
  "写入后需要重启 gideon 才会生效。": "Restart gideon afterwards to put the changes into effect.",
  "其中的密钥均为合成的 EXAMPLE 值。可以换成你自己的诱饵令牌，切勿使用真实凭据。":
    "Every secret in these files is a synthetic EXAMPLE value. Replace them with your own canary tokens if you like, never with real credentials.",
  "写入 {n} 个服务": "Write {n} service(s)",
  "已写入 {n} 个服务": "{n} service(s) written",
  "{files} 已存在，需要逐个确认覆盖": "{files} already exist(s); confirm overwriting each file",
  "请选择至少一个文件": "Choose at least one file",
  "诱饵包中没有 {file}": "{file} is not in the decoy pack",
  "写入 {file} 失败：{error}。此前已写入 {n} 个文件": "Could not write {file}: {error}. {n} file(s) were written before it",

  // rules
  "MazeHoneypot (目录迷宫)": "MazeHoneypot (directory maze)",
  "自动生成无尽的目录列表；页脚使用上方的服务器版本和主机名":
    "Generates an endless directory listing. The footer uses the server version and hostname above",
  "MazeHoneypot 只能用于 HTTP": "MazeHoneypot works with HTTP only",
  "显示在 MazeHoneypot 目录列表的页脚": "Shown in the footer of MazeHoneypot listings",
  "严重级别": "Severity",
  "未分级": "None",
  "低": "Low",
  "中": "Medium",
  "高": "High",
  "写入命中该规则的每条事件": "Written to every event the rule matches",
  "服务总限流": "Service-wide rate limit",
  "限制此服务所有来源合计的 LLM 调用频率": "Limit LLM calls across all sources of this service together",

  // FTP
  "允许匿名登录": "Anonymous login",
  "用户 anonymous 和 ftp 可用任意密码登录；关闭时始终拒绝这两个用户":
    "The users anonymous and ftp get in with any password; when off, they are always refused",
  "允许登录的用户": "Accepted users",
  "留空表示所有用户都可以尝试上面的密码": "Leave empty to let every user try the passwords above",
  "被动端口范围": "Passive port range",
  "这些端口也需要对外发布；留空则随机选择": "Publish these ports too; leave empty for random ones",
  "被动模式地址": "Passive address",
  "PASV 应答中的 IPv4 地址；位于 NAT 或容器中时填写公网地址":
    "IPv4 address in PASV replies; set the public one behind NAT or in a container",
  "空闲超时（秒）": "Idle timeout (seconds)",
  "数据连接超时（秒）": "Data connection timeout (seconds)",
  "命令最大字节数": "Max command length (bytes)",
  "每会话最多命令数": "Max commands per session",
  "最多登录失败次数": "Max failed logins",
  "最多并发会话": "Max sessions",
  "每个 IP 最多并发会话": "Max sessions per IP",
  "最多并发数据连接": "Max data connections",
  "每会话最多传输次数": "Max transfers per session",
  "单个文件最多发送字节数": "Max bytes sent per file",
  "留空或 0 表示使用默认值，而不是不限制": "Empty or 0 means the default, not unlimited",
  "未允许匿名登录时必填": "Required unless anonymous login is on",

  // value checks
  "Go 正则不支持 {syntax}": "Go regular expressions do not support {syntax}",
  "必须是整数": "Must be a whole number",
  "不能小于 {n}": "Must be at least {n}",
  "不能大于 {n}": "Must be at most {n}",
  "端口必须在 1 到 65535 之间": "The port must be between 1 and 65535",
  "格式应为 50000-50019": "Use a range such as 50000-50019",
  "必须是 1024 到 65535 之间的升序范围": "Must be an ascending range within 1024-65535",
  "最多 1000 个端口": "At most 1,000 ports",
  "必须是 IPv4 地址": "Must be an IPv4 address",
  "必须是 low、medium 或 high": "Must be low, medium or high",
}

export default d
