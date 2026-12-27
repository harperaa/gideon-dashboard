"use client"

import { ListsCard } from "@/components/lists-card"

const CATEGORIES = [
  { key: "ips", label: "IP 地址", hint: "精确 IP 或 CIDR，例如 203.0.113.0/24（最大 IPv4 /8、IPv6 /16）", placeholder: "203.0.113.0/24\n198.51.100.7\n2001:db8::/32" },
  { key: "usernames", label: "用户名", hint: "精确匹配", placeholder: "example-user" },
  { key: "userAgents", label: "User-Agent", hint: "字面子串，区分大小写，至少 3 个字符", placeholder: "ExampleAgent/1.0" },
  { key: "strings", label: "文本子串", hint: "在命令、路径/URI、请求体、请求头等字段中查找的字面子串，至少 3 个字符", placeholder: "example-marker" },
] as const

/** Core config page: edit the "purge own test data" identifiers (GIDEON_PURGE_FILE). */
export function PurgeIdentifiersCard() {
  return (
    <ListsCard
      url="/api/purge/identifiers"
      title="清除自己的测试数据"
      description="侧边栏「清除自己的测试数据」使用的标识符，保存到 GIDEON_PURGE_FILE。每行一个；与核心配置分开保存，无需重启。"
      categories={CATEGORIES}
      savedNote="无需重启；下次预览时生效"
    />
  )
}
