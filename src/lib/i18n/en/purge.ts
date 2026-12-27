// "Purge own test data": sidebar dialog and /api/purge messages.
const d: Record<string, string> = {
  "清除自己的测试数据": "Purge own test data",
  "删除与标识符文件匹配的全部事件。标识符只在服务器上读取，这里只显示数量。":
    "Deletes every event that matches the identifiers file. Identifiers are read on the server only; this dialog shows counts.",
  "正在统计…": "Counting…",
  "类别": "Category",
  "当前日志": "Live log",
  "轮转日志": "Rotated logs",
  "告警历史记录": "Alert history",
  "IP 地址": "IP addresses",
  "文本子串": "Text substrings",
  "合计（去重）": "Total (distinct)",
  "已扫描 {files} 个日志文件，跳过 {skipped} 个（符号链接或不支持的压缩格式）。":
    "Scanned {files} log file(s); skipped {skipped} (symlinks or unsupported compression).",
  "告警历史：删除匹配的告警分组；分组全部匹配的告警记录整条删除（{entries} 条）。":
    "Alert history: matching alert groups are deleted; records whose groups all match are deleted entirely ({entries}).",
  "原始日志：确认后由宿主机停止 gideon、清除日志并重新启动。":
    "Raw log: after you confirm, the host stops gideon, purges the log and starts gideon again.",
  "原始日志：未配置 GIDEON_PURGE_TRIGGER，请在宿主机上停止 gideon 后运行命令行工具。":
    "Raw log: GIDEON_PURGE_TRIGGER is not set. Stop gideon and run the CLI on the host.",
  "Loki 中的数据不会被清除，需要使用 Loki 的删除 API 并配置保留策略。":
    "Data already in Loki is not purged. That needs Loki's delete API and retention settings.",
  "没有匹配的数据。": "Nothing matches.",
  "已从告警历史删除 {groups} 个告警分组（{entries} 条记录），并刷新了缓存。":
    "Deleted {groups} alert group(s) ({entries} record(s)) from alert history and cleared the caches.",
  "已请求清除原始日志；由宿主机完成。": "Raw-log purge requested; the host completes it.",
  "请在宿主机上停止 gideon 后运行命令行工具清除原始日志：": "To purge the raw log, stop gideon and run the CLI on the host:",
  "已清除仪表盘数据": "Dashboard data purged",
  "关闭": "Close",
  "确认删除": "Confirm delete",
  // core config page: identifiers editor
  "侧边栏「清除自己的测试数据」使用的标识符，保存到 GIDEON_PURGE_FILE。每行一个；与核心配置分开保存，无需重启。":
    "Identifiers used by \"Purge own test data\" in the sidebar, saved to GIDEON_PURGE_FILE. One per line; saved separately from the core config, no restart needed.",
  "精确 IP 或 CIDR，例如 203.0.113.0/24（最大 IPv4 /8、IPv6 /16）":
    "Exact IPs or CIDR ranges, e.g. 203.0.113.0/24 (broadest: IPv4 /8, IPv6 /16)",
  "精确匹配": "Exact match",
  "字面子串，区分大小写，至少 3 个字符": "Literal, case-sensitive substrings, at least 3 characters",
  "在命令、路径/URI、请求体、请求头等字段中查找的字面子串，至少 3 个字符":
    "Literal substrings searched in the command, path/URI, body, headers and other fields; at least 3 characters",
  "展开标识符": "Show identifiers",
  "收起标识符": "Hide identifiers",
  "标识符已保存": "Identifiers saved",
  "无需重启；下次预览时生效": "No restart needed; used from the next preview",
  // core config page: values that are masked everywhere
  "始终遮盖的值": "Always masked values",
  "这些值在所有页面、回答、导出和通知中都会被遮盖，无法在那里显示。每行一个；立即生效，无需重启。":
    "Masked on every page and in answers, exports and notifications, with no way to show them there. One per line; takes effect at once, no restart needed.",
  "主机名或域名，包括其下的所有名称": "Host names or domains, with every name below them",
  "不区分大小写，匹配完整的词": "Whole words, in upper or lower case",
  "已在所有视图中生效": "Now in effect in every view",
  "搜索失败": "Search failed",
  "共享地址 100.64.0.0/10": "shared addresses 100.64.0.0/10",
  "{n} 个清除标识符": "{n} purge identifier(s)",
  "{n} 个来自环境变量": "{n} from the environment",
  "同样遮盖：{list}": "Also masked: {list}",
  // server messages
  "无效的主机名": "Invalid host name",
  "未配置 GIDEON_PURGE_FILE": "GIDEON_PURGE_FILE is not set",
  "无法读取标识符文件": "The identifiers file cannot be read",
  "标识符文件过大": "The identifiers file is too large",
  "标识符文件不是有效的 YAML": "The identifiers file is not valid YAML",
  "标识符文件顶层必须是映射": "The identifiers file must be a mapping at the top level",
  "标识符文件含未知键": "The identifiers file has an unknown key",
  "标识符文件的值必须是列表": "Values in the identifiers file must be lists",
  "标识符文件条目过多": "The identifiers file has too many entries",
  "标识符必须是字符串（数字请加引号）": "Identifiers must be strings (quote numbers)",
  "标识符不能为空": "Identifiers cannot be empty",
  "标识符过长": "Identifier is too long",
  "标识符含控制字符": "Identifier contains control characters",
  "无效的 IP 地址": "Invalid IP address",
  "无效的 CIDR": "Invalid CIDR",
  "CIDR 范围过大": "CIDR range is too broad",
  "子串过短（至少 3 个字符）": "Substring is too short (at least 3 characters)",
  "标识符文件中没有任何标识符": "The identifiers file lists no identifiers",
  "无法读取日志文件": "The log files cannot be read",
  "预览令牌无效，请重新预览": "Invalid preview token; preview again",
  "预览已过期，请重新预览": "The preview expired; preview again",
  "标识符文件已更改，请重新预览": "The identifiers file changed; preview again",
  "该预览已确认过，请重新预览": "This preview was already confirmed; preview again",
  "拒绝跨站请求": "Cross-site request refused",
  "请求必须是 JSON": "The request must be JSON",
  "未知操作": "Unknown action",
  "请求过于频繁，请稍后再试": "Too many requests; try again shortly",
  "清除失败": "Purge failed",
}

export default d
