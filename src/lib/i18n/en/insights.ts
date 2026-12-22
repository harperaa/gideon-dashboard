// Overview widgets, drill-downs (attacker profile, session replay, event details) and event filters.
const d: Record<string, string> = {
  // Overview
  "Top 攻击者": "Top attackers",
  "点击查看攻击者画像": "Click for the attacker profile",
  "Top 凭据组合": "Top credential pairs",
  "用户名 / 密码": "Username / password",
  "对比上一周期：{n}": "Previous period: {n}",
  "点击时间段查看事件": "Click a time slot to see its events",
  "攻击来源地图": "Attack origins",
  "颜色越深事件越多；点击国家查看事件，点击圆点查看攻击者画像": "Darker means more events; click a country for its events, a dot for the attacker profile",
  "更少": "Fewer",
  "更多": "More",
  "攻击者 IP": "Attacker IP",
  "无事件": "No events",
  "未配置地理信息（DASHBOARD_GEO_FILE）": "No geo data configured (DASHBOARD_GEO_FILE)",
  "国家/地区": "Country / region",
  "{n} 个事件": "{n} events",
  "实时事件流": "Live events",
  "每 5 秒刷新": "Refreshed every 5 seconds",
  "活动热力图": "Activity heatmap",
  "最近 7 天每小时事件数（本地时间）": "Events per hour over the last 7 days (local time)",

  // Analyst output, IP enrichment and questions to the analyst
  "分析": "Analysis",
  "沙箱运行分析": "Sandbox run analysis",
  "高风险": "High risk",
  "中风险": "Medium risk",
  "低风险": "Low risk",
  "模型分析不可用": "Model analysis unavailable",
  "输入过长，仅分析了一部分": "Long input, only partly analysed",
  "意图": "Intent",
  "ATT&CK 技术": "ATT&CK techniques",
  "威胁指标": "Indicators",
  "解码的载荷": "Decoded payloads",
  "由语言模型生成，可能有误": "Written by a language model; may be wrong",
  "来源 IP 信息": "Source IP details",
  "反向 DNS": "Reverse DNS",
  "信誉": "Reputation",
  "信誉评分（0–100）": "Reputation score (0–100)",
  "询问分析员": "Ask the analyst",
  "问题": "Question",
  "例如：攻击者想做什么？": "e.g. What was the attacker trying to do?",
  "提问": "Ask",
  "回答中…": "Answering…",
  "每个问题单独回答，不会记住之前的对话。回答由语言模型生成，可能有误":
    "Each question is answered on its own, without memory of earlier ones. Answers are written by a language model and may be wrong",
  "（{n} 秒后可重试）": "(try again in {n} s)",
  "分析员配置有误，请检查服务端的 GIDEON_ANALYST_URL 和 GIDEON_ANALYST_TOKEN":
    "The analyst is misconfigured. Check GIDEON_ANALYST_URL and GIDEON_ANALYST_TOKEN on the server",
  "未配置分析员": "The analyst isn't set up",
  "问题无效": "Invalid question",
  "问题过长": "The question is too long",
  "提问过于频繁，请稍后再试": "Too many questions. Try again later",
  "分析员正忙，请稍后再试": "The analyst is busy. Try again shortly",
  "分析员拒绝了访问令牌，请检查 GIDEON_ANALYST_TOKEN": "The analyst refused the access token. Check GIDEON_ANALYST_TOKEN",
  "分析员地址配置有误，请检查 GIDEON_ANALYST_URL": "The analyst address looks wrong. Check GIDEON_ANALYST_URL",
  "分析员没有此会话或文件的记录（可能已过期或尚未分析）": "The analyst has no record of this session or file (it may have expired, or not been analysed yet)",
  "模型不可用或回答无效": "The model is unavailable or gave no valid answer",
  "无法连接分析员": "Can't reach the analyst",
  "分析员响应超时": "The analyst took too long to answer",

  // Drill-downs
  "攻击者画像": "Attacker profile",
  "会话回放": "Session replay",
  "查看全部事件": "View all events",
  "事件": "Events",
  "首次出现": "First seen",
  "最近出现": "Last seen",
  "活跃 {d}": "active for {d}",
  "每日活动": "Daily activity",
  "{n} 条命令": "{n} commands",
  "{n} 轮对话": "{n} turns",
  "1 轮对话": "1 turn",
  "字节": "Bytes",
  "{n} 字节": "{n} bytes",
  "本会话共 {n} 字节": "{n} bytes in this session",
  "尝试的凭据": "Credentials tried",
  "次数": "Count",
  "执行的命令": "Commands run",
  "客户端指纹": "Client fingerprints",
  "最近事件": "Recent events",
  "仅汇总了最近的 {n} 条事件": "Only the most recent {n} events are summarised",
  "在事件日志中查看": "Open in event log",
  "时长": "Duration",
  "会话时间线": "Session timeline",
  "认证": "Authentication",
  "其他": "Other",
  "该 IP 的全部事件": "All events from this IP",
  "复制 JSON": "Copy JSON",

  // Captured files
  "捕获文件": "Artifacts",
  "共 {n} 个捕获文件": "{n} captured files",
  "没有捕获文件": "No captured files",

  // analyst page
  "沙箱运行": "Sandbox run",
  "共 {n} 条分析": "{n} analyses",
  "风险": "Risk",
  "摘要": "Summary",
  "不可用": "Unavailable",
  "没有分析。在核心配置中启用分析员后，gideon 会记录分析结果":
    "No analyses. gideon logs them once the analyst is enabled in the core config",
  "提问未启用。请在服务端设置 GIDEON_ANALYST_URL 和 GIDEON_ANALYST_TOKEN":
    "Questions are off. Set GIDEON_ANALYST_URL and GIDEON_ANALYST_TOKEN on the server",
  "一般性问题：模型只看到你的问题，看不到你的事件。要询问某个会话或文件，请从列表中打开它":
    "General questions: the model sees only your question, not your events. To ask about a session or file, open it from the list",
  "例如：技术 T1105 是什么？": "e.g. What is technique T1105?",

  "捕获方式": "Captured from",
  "文件类型": "MIME type",
  "大小": "Size",
  "已截断": "Truncated",
  "文件已存档": "Stored",
  "文件未存档": "Not stored",
  "复制 {name}": "Copy {name}",
  "命令中的下载地址": "Download URLs in the command",
  "所属请求或会话": "Captured from this request or session",

  // Event filters
  "会话": "Session",
  "开始时间": "From",
  "结束时间": "Until",
  "移除筛选": "Remove filter",
  "清除全部筛选": "Clear all filters",
  "事件分布": "Event distribution",
  "点击柱形缩小时间范围": "Click a bar to zoom into that time",

  "LLM 驱动的服务": "Answered by LLM-backed services",

  // Services
  "事件 · 24 小时": "events · 24 h",
  "{n} 个 IP": "{n} IPs",
  "最近 24 小时没有流量": "No traffic in the last 24 hours",

  // Alerts
  "启用的规则": "Enabled rules",
  "告警趋势": "Alert trend",
  "最近 14 天每天触发的告警（按级别）": "Alerts fired per day over the last 14 days, by severity",
  "显示更多（剩余 {n} 条）": "Show more ({n} left)",

  // LLM provider profiles
  "已更新 {n} 个服务配置。点击「应用并重启」让 gideon 加载新配置":
    "{n} service config(s) updated. Click “Apply & restart” to load them into gideon",
  "已切换到「{name}」": "Switched to “{name}”",
  "切换失败": "Switch failed",
  "删除失败": "Delete failed",
  "提供方配置": "Provider profiles",
  "保存多套模型接口，同一时间只启用一套。切换后，跟随全局的服务会改用所选配置；其他配置及其 Key 都会保留。":
    "Save several model endpoints; one is active at a time. Switching points every following service at the chosen profile; the other profiles and their keys stay saved.",
  "新增配置": "Add profile",
  "编辑配置": "Edit profile",
  "尚未保存：编辑或启用一个配置后才会写入服务配置。": "Not saved yet: service configs are written once you edit or activate a profile.",
  "部分服务的接口地址或模型由环境变量管理，切换配置不会改变它们":
    "Some services take their endpoint or model from environment variables; switching profiles won't change them",
  "在 gideon 的环境中修改这些变量，或在服务配置里改成固定值，切换才会生效。":
    "Change those variables in gideon's environment, or set fixed values in the service config, for a switch to take effect.",
  "已新增「{name}」": "Added “{name}”",
  "已保存「{name}」": "Saved “{name}”",
  "删除配置「{name}」？": "Delete profile “{name}”?",
  "配置会被删除；如果没有其他配置使用同一变量，gideon .env 中的 {name} 也会被移除。":
    "The profile is deleted, and {name} is removed from gideon's .env unless another profile uses it.",
  "正在使用": "Active",
  "启用此配置": "Use this profile",
  "默认地址：{url}": "Default endpoint: {url}",
  "Key 已设置 {hint}": "Key set {hint}",
  "未设置 Key": "No key set",
  "切换中…": "Switching…",
  "不能删除正在使用的配置": "The active profile can't be deleted",
  "连接成功": "Connected",
  "名称仅用于在此页面区分配置。": "The name only tells profiles apart on this page.",
  "粘贴 API Key": "Paste the API key",
  "保存在 gideon 的 .env（{name}），不写入服务配置文件": "Stored in gideon's .env ({name}), never in service config files",
  "保存在 gideon 的 .env（此配置专用的变量），不写入服务配置文件":
    "Stored in gideon's .env (a variable of its own for this profile), never in service config files",
  "接口地址已修改：测试时不会发送已保存的 Key，如需测试请重新输入。":
    "Endpoint changed: the saved key isn't sent to it. Type the key again to test.",
  "限制每个攻击来源触发 LLM 的频率，控制费用。对所有配置生效。":
    "Limit how often each attacker source can trigger the LLM, to control cost. Applies to every profile.",
  "跟随全局的 {n} 个服务使用当前启用的配置「{name}」（保留各自的提示词和文件注释）；关闭开关的服务保持独立配置。":
    "{n} following service(s) use the active profile “{name}” (their prompts and file comments are kept); services switched off keep their own settings.",
  "由环境变量管理": "Set by environment",
  "无效的变量名": "Invalid variable name",
  "请填写配置名称": "Enter a profile name",
  "配置名称过长": "Profile name is too long",
  "模型名称无效": "Invalid model name",
  "配置数量已达上限": "Too many profiles",
  "配置不存在": "Profile not found",
  // Sortable tables
  "轮次": "Turns",
  "开始": "Started",
  "占比": "Share",
  "排序仅覆盖最新的 {n} 条匹配事件": "Sorted within the newest {n} matching events",
}

export default d
