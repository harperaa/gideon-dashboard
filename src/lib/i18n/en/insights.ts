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
  "气泡大小表示事件数；点击查看攻击者画像": "Bubble size is the event count; click for the attacker profile",
  "未配置地理信息（DASHBOARD_GEO_FILE）": "No geo data configured (DASHBOARD_GEO_FILE)",
  "国家/地区": "Country / region",
  "{n} 个事件": "{n} events",
  "实时事件流": "Live events",
  "每 5 秒刷新": "Refreshed every 5 seconds",
  "活动热力图": "Activity heatmap",
  "最近 7 天每小时事件数（本地时间）": "Events per hour over the last 7 days (local time)",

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
}

export default d
