// "Purge own test data": sidebar dialog and /api/purge messages.
const d: Record<string, string> = {
  "清除自己的测试数据": "Purge own test data",
  "从日志、告警历史和事件响应笔记中永久删除所选标识符的记录。":
    "Permanently deletes the records of the selected identifiers from the log, the alert history and the IR Notebook.",
  "正在统计…": "Counting…",
  "无法统计": "Counting failed",
  "类别": "Category",
  "标识符": "Identifier",
  "全选": "Select all",
  "全不选": "Select none",
  "未删除任何内容：无法在 GIDEON_PURGE_FILE 所在目录读写 purge-run.json": "Nothing was deleted: purge-run.json can't be read or written in the directory of GIDEON_PURGE_FILE",
  "未删除任何内容：上一次确认仍在等待宿主机清除日志。完成后或一小时后可再次确认。":
    "Nothing was deleted: the last confirmed purge is still waiting for the host. You can confirm again when it is done, or after an hour.",
  "上一次确认仍在等待宿主机清除日志。完成后或一小时后可再次确认。":
    "The last confirmed purge is still waiting for the host. You can confirm again when it is done, or after an hour.",
  "上一次清除日志未完成：日志中可能仍有匹配的记录。请再次确认以重新清除。":
    "The last purge of the log was not completed: it can still have matching records. Confirm again to run it once more.",
  "请至少选择一项": "Select at least one row of the preview",
  "告警历史记录": "Alert history",
  "{n} 个事件（{sessions} 个会话）": "{n} event(s) in {sessions} session(s)",
  "保留：{n} 个捕获的文件，仍在 gideon 的隔离区中": "Not deleted: {n} captured file(s), which stay in gideon's quarantine",
  "{n} 条告警记录": "{n} alert record(s)",
  "{n} 处事件响应笔记": "{n} IR Notebook record(s)",
  "将删除 {n} 条记录（已选 {chosen}/{all} 个标识符）": "{n} record(s) will be deleted ({chosen} of {all} identifiers selected)",
  "匹配多个标识符的记录在每一行中都会计入，但在合计中只计一次；只要选中其中一个就会删除。":
    "A record that matches several identifiers counts in each of their rows but once in the total. It is deleted when any of them is selected.",
  "还有 {n} 个标识符未显示；清除这些后再次打开即可看到。": "{n} more identifier(s) are not shown. Purge these, then open this again to see them.",
  "列出的主机名会被遮盖，但不用于选择记录：攻击者也会发送它们。": "Listed host names are masked but don't select records: attackers send them too.",
  "值或 IP 匹配的笔记条目会被移除；在其他文字中，标识符替换为 [purged]。":
    "Notebook items whose value or IP matches are removed. In all other text, the identifier is replaced with [purged].",
  "原始日志：未配置 GIDEON_PURGE_FILE，因此无法清除；所选内容要通过它旁边的文件交给宿主机。":
    "Raw log: can't be purged because GIDEON_PURGE_FILE is not set. The selection is handed to the host in a file next to it.",
  "已删除 {alerts} 条告警记录和 {notebook} 处事件响应笔记，并刷新了缓存。":
    "Purged {alerts} alert record(s) and {notebook} IR Notebook record(s), and cleared the caches.",
  "请在一小时内在宿主机上停止 gideon 后运行命令行工具，只清除所选内容：":
    "To purge the selection from the raw log, stop gideon and run the CLI on the host within an hour:",
  "IP 地址": "IP addresses",
  "文本子串": "Text substrings",
  "合计（去重）": "Total (distinct)",
  "已扫描 {files} 个日志文件，跳过 {skipped} 个（符号链接或不支持的压缩格式）。":
    "Scanned {files} log file(s); skipped {skipped} (symlinks or unsupported compression).",
  "原始日志：确认后由宿主机停止 gideon、清除日志并重新启动。":
    "Raw log: after you confirm, the host stops gideon, purges the log and starts gideon again.",
  "原始日志：仪表盘未获准通知宿主机（GIDEON_PURGE_TRIGGER 和 GIDEON_PURGE_TRIGGER_ENABLED），请在宿主机上停止 gideon 后运行命令行工具。":
    "Raw log: the dashboard is not set up to start the purge on the host (GIDEON_PURGE_TRIGGER and GIDEON_PURGE_TRIGGER_ENABLED). Stop gideon and run the CLI there.",
  "Loki 中的数据不会被清除，需要使用 Loki 的删除 API 并配置保留策略。":
    "Data already in Loki is not purged. That needs Loki's delete API and retention settings.",
  "没有匹配的数据。": "Nothing matches.",
  "已请求清除原始日志；由宿主机完成。": "Raw-log purge requested; the host completes it.",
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
  "仅遮盖的 IP 地址": "Mask-only IP addresses",
  "IP 或 CIDR，会被遮盖，但不用于选择要清除的记录": "IPs or CIDR ranges that are masked, but never select records for a purge",
  "主机名或域名，包括其下的所有名称。此处的 IP 地址仅遮盖，不会清除":
    "Host names or domains, with every name below them. An IP address here is masked, never purged",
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
