// The glossary: every label the dashboard shows, explained. tests/docs-glossary.test.ts
// fails when a label in the UI has no entry here. Add its i18n key to `labels` of the entry
// that explains it, or write a new entry.
//
// Examples use documentation addresses (192.0.2.0/24, example.com) and made-up values only.
// The .ts extensions let scripts/check-i18n.mjs load these files in plain Node.
import { ALERTS } from "./glossary/alerts.ts"
import { DASHBOARD } from "./glossary/dashboard.ts"
import { DECOYS } from "./glossary/decoys.ts"
import { EVENTS } from "./glossary/events.ts"
import { FILES } from "./glossary/files.ts"
import { NOTEBOOK } from "./glossary/notebook.ts"
import { SESSIONS } from "./glossary/sessions.ts"
import type { GlossaryEntry, GroupId, PlaceId, Text } from "./types.ts"

export const GLOSSARY: readonly GlossaryEntry[] = [...EVENTS, ...SESSIONS, ...FILES, ...NOTEBOOK, ...ALERTS, ...DECOYS, ...DASHBOARD]

export const termAnchor = (id: string) => `term-${id}`

/** In the order the page shows them. */
export const GROUPS: readonly { id: GroupId; title: Text }[] = [
  { id: "events", title: ["事件及其字段", "Events and their fields"] },
  { id: "sessions", title: ["会话、攻击者与阶段", "Sessions, attackers and stages"] },
  { id: "files", title: ["捕获的文件与静态分析", "Artifacts and static analysis"] },
  { id: "analysis", title: ["分析员的结果", "The analyst"] },
  { id: "detonation", title: ["引爆与沙箱", "Detonation"] },
  { id: "source", title: ["来源 IP 的信息", "About a source IP"] },
  { id: "notebook", title: ["调查与笔记", "Investigations and notes"] },
  { id: "alerts", title: ["告警与通知", "Alerting"] },
  { id: "bait", title: ["诱饵、诱饵令牌与画像", "Bait, canaries and persona"] },
  { id: "services", title: ["诱饵服务的设置", "Settings of a decoy service"] },
  { id: "config", title: ["gideon 的配置", "Configuring gideon"] },
  { id: "exposure", title: ["监听与暴露", "Listeners and exposure"] },
  { id: "dashboard", title: ["仪表盘本身", "The dashboard itself"] },
]

/** `href` when a page shows it by itself; the others open from a list or the sidebar. */
export const PLACES: Record<PlaceId, { title: Text; href?: string }> = {
  overview: { title: ["概览", "Overview"], href: "/" },
  events: { title: ["事件日志", "Events"], href: "/events" },
  event: { title: ["事件详情（点击一行）", "Event details (click a row)"], href: "/events" },
  replay: { title: ["会话回放", "Session replay"] },
  profile: { title: ["攻击者画像", "Attacker profile"] },
  sessions: { title: ["攻击会话", "Sessions"], href: "/sessions" },
  thread: { title: ["攻击者线索（点击一个攻击者）", "Attacker thread (click an attacker)"], href: "/sessions" },
  attack: { title: ["ATT&CK 技战术", "ATT&CK"], href: "/attack" },
  artifacts: { title: ["捕获文件", "Artifacts"], href: "/artifacts" },
  analyst: { title: ["分析员", "Analyst"], href: "/analyst" },
  notebook: { title: ["事件响应笔记", "IR Notebook"], href: "/notebook" },
  rules: { title: ["告警 → 规则和渠道", "Alerts → Rules and channels"], href: "/alerts" },
  history: { title: ["告警 → 历史", "Alerts → History"], href: "/alerts" },
  exposure: { title: ["暴露面", "Exposure"], href: "/exposure" },
  share: { title: ["共享", "Share"], href: "/share" },
  services: { title: ["蜜罐服务", "Services"], href: "/services" },
  editor: { title: ["蜜罐服务 → 编辑", "Services → Edit"], href: "/services" },
  persona: { title: ["蜜罐服务 → 公司画像", "Services → Company persona"], href: "/services" },
  decoys: { title: ["诱饵内容", "Decoy Content"], href: "/decoys" },
  canaries: { title: ["诱饵内容 → 诱饵令牌", "Decoy Content → Canaries"], href: "/decoys" },
  infra: { title: ["基础设施构建器", "Infrastructure builder"], href: "/infrastructure" },
  llm: { title: ["LLM 模型", "LLM"], href: "/llm" },
  core: { title: ["核心配置", "Core config"], href: "/settings" },
  purge: { title: ["侧边栏 → 清除自己的测试数据", "Sidebar → Purge own test data"] },
  header: { title: ["每个页面的页眉", "Header of every page"] },
  voice: { title: ["侧边栏 → 语音提醒", "Sidebar → Voice alerts"] },
  docs: { title: ["本页", "This page"] },
}
