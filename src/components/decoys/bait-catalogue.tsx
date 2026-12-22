"use client"

import Link from "next/link"
import { AlertTriangleIcon } from "lucide-react"
import { Bait } from "@/components/decoys/pack-browser"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import type { BaitState } from "@/lib/bait/types"
import { useApi } from "@/lib/fetcher"
import { eventsHref } from "@/lib/filters"
import type { Stats } from "@/lib/types"

/** gideon's categories, in its order. */
const CATEGORIES: Record<string, string> = {
  "credentials-config": "凭据与配置",
  databases: "数据库",
  documents: "文档",
  "source-devops": "源码与运维",
  "logs-backups": "日志与备份",
}
const RANGE = "7d"

/** The bait templates by category, read-only, with how often attackers read their files. */
export function BaitCatalogue({ bait }: { bait: BaitState | null }) {
  const t = useT()
  const { data: stats } = useApi<Stats>(`/api/stats?range=${RANGE}`)
  if (!bait) return <Skeleton className="h-96" />

  const reads = stats?.baitReads ?? []
  const count = new Map(reads.map((r) => [r.key, r.count]))
  const known = new Set([...bait.templates.map((x) => x.name), ...bait.operator])
  const others = reads.filter((r) => !known.has(r.key))
  return (
    <div className="grid gap-5">
      <p className="text-xs text-muted-foreground">
        {t("gideon 启动时用这些模板生成诱饵文件，其中的密钥都是合成的。在「FTP 文件」和「HTTP 响应」中为文件或响应选择模板。")}
      </p>
      {bait.seed === false && (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <AlertTriangleIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          {t("没有设置 core.bait.seed：每次重启 gideon，诱饵文件的内容都会改变，再次来访的攻击者可能会发现。请在服务器上设置一个私密的值。")}
        </p>
      )}
      {Object.entries(CATEGORIES).map(([category, title]) => (
        <section key={category} aria-label={t(title)} className="grid gap-2">
          <h2 className="text-sm font-medium">{t(title)}</h2>
          <Accordion multiple className="rounded-lg border">
            {bait.templates.filter((x) => x.category === category).map((x) => (
              <AccordionItem key={x.name} value={x.name} className="px-3">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <AccordionTrigger className="min-w-0 gap-2 py-2.5 hover:no-underline">
                      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        <code>{x.name}</code>
                        <span className="font-normal text-muted-foreground">{x.description}</span>
                      </span>
                    </AccordionTrigger>
                  </div>
                  <Reads name={x.name} count={count.get(x.name)} />
                </div>
                <AccordionContent className="grid gap-2 pb-4">
                  <p className="text-xs text-muted-foreground">
                    {t("常见文件名")}: <code>{x.file}</code> · {t("下面是模板源码，不是生成的文件")}
                  </p>
                  <Bait text={x.source} />
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>
      ))}
      <section aria-label={t("自己的模板")} className="grid gap-2">
        <h2 className="text-sm font-medium">{t("自己的模板")}</h2>
        {bait.operator.length > 0 ? (
          <ul className="divide-y rounded-lg border">
            {bait.operator.map((name) => (
              <li key={name} className="flex items-center gap-2 px-3 py-2 text-xs">
                <code className="min-w-0 flex-1 break-all"><Printable text={name} /></code>
                <Reads name={name} count={count.get(name)} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            {bait.directory === "env"
              ? t("gideon 的环境变量文件设置了 GIDEON_BAIT_TEMPLATES_DIRECTORY。为仪表盘设置同一个变量后，才能列出其中的模板。")
              : bait.directory === "unreadable"
                ? t("仪表盘无法读取 core.bait.templatesDirectory 中的目录")
                : bait.directory === "ok"
                  ? t("模板目录中没有可用的 .tmpl 文件")
                  : t("没有配置 core.bait.templatesDirectory。其中的 <name>.tmpl 文件会列在这里，只显示名称。")}
          </p>
        )}
      </section>
      {others.length > 0 && (
        <section aria-label={t("其他被读取的模板")} className="grid gap-2">
          <h2 className="text-sm font-medium">{t("其他被读取的模板")}</h2>
          <ul className="divide-y rounded-lg border">
            {others.map((r) => (
              <li key={r.key} className="flex items-center gap-2 px-3 py-2 text-xs">
                <code className="min-w-0 flex-1 break-all"><Printable text={r.key} /></code>
                <Reads name={r.key} count={r.count} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function Reads({ name, count }: { name: string; count: number | undefined }) {
  const t = useT()
  if (!count) return null
  return (
    <Badge variant="secondary" className="shrink-0" render={<Link href={eventsHref({ bait: name, range: RANGE })} />}>
      {t("7 天内读取 {n} 次", { n: count })}
    </Badge>
  )
}
