"use client"

import { useT } from "@/components/i18n"
import { ListsCard } from "@/components/lists-card"

const CATEGORIES = [
  { key: "ips", label: "IP 地址", hint: "精确 IP 或 CIDR，例如 203.0.113.0/24（最大 IPv4 /8、IPv6 /16）", placeholder: "203.0.113.0/24\n198.51.100.7\n2001:db8::/32" },
  { key: "maskOnlyIps", label: "仅遮盖的 IP 地址", hint: "IP 或 CIDR，会被遮盖，但不用于选择要清除的记录", placeholder: "192.0.2.10\n2001:db8:1::/48" },
  { key: "hostnames", label: "主机名", hint: "主机名或域名，包括其下的所有名称。此处的 IP 地址仅遮盖，不会清除", placeholder: "host.example.com" },
  { key: "usernames", label: "用户名", hint: "不区分大小写，匹配完整的词", placeholder: "example-user" },
] as const

/** What the route adds to the lists. */
interface Extra {
  others: { env: number; purge: number }
  defaults: boolean
}

/** Core config page: edit the values that are masked in every view (lib/server/always-mask). */
export function MaskingCard() {
  const t = useT()
  return (
    <ListsCard
      url="/api/config/masking"
      title="始终遮盖的值"
      description="这些值在所有页面、回答、导出和通知中都会被遮盖，无法在那里显示。每行一个；立即生效，无需重启。"
      categories={CATEGORIES}
      savedNote="已在所有视图中生效"
      note={(answer) => {
        const { others, defaults } = answer as unknown as Extra
        const parts = [
          defaults && t("共享地址 100.64.0.0/10"),
          others.purge > 0 && t("{n} 个清除标识符", { n: others.purge }),
          others.env > 0 && t("{n} 个来自环境变量", { n: others.env }),
        ].filter(Boolean)
        return parts.length > 0 && <p className="text-xs text-muted-foreground">{t("同样遮盖：{list}", { list: parts.join(" · ") })}</p>
      }}
    />
  )
}
