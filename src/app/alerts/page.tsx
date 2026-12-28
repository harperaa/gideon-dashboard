"use client"

import { useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { CheckIcon, PencilIcon, PlusIcon, RefreshCwIcon, Trash2Icon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { blankChannel, ChannelDialog } from "@/components/alerts/channel-dialog"
import { blankRule, RuleDialog } from "@/components/alerts/rule-dialog"
import { AlertsSummary, SEV_COLOR } from "@/components/alerts/alerts-summary"
import { SeverityBadge } from "@/components/alerts/severity-badge"
import { DrillProvider, useDrill } from "@/components/drill/drill"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { PageHeader } from "@/components/page-header"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  CHANNEL_TYPES,
  THRESHOLD_OPS,
  WINDOWS,
  describeRule,
  fieldLabel,
  windowLabel,
  type AlertRule,
  type AlertsConfig,
  type Channel,
  type HistoryEntry,
  type Severity,
} from "@/lib/alerts/types"
import { api, useApi } from "@/lib/fetcher"
import { shown } from "@/lib/mask"
import { clipText } from "@/lib/mask-ref"
import { useSearchQuery, withSearch } from "@/components/search"
import { eventsHref } from "@/lib/filters"
import { useLocale, useT } from "@/components/i18n"
import { SortHeader, useSort } from "@/components/sortable"
import type { T } from "@/lib/i18n"
import { valueItem } from "@/lib/notebook/items"
import type { ItemType } from "@/lib/notebook/types"
import type { Sort, SortColumns } from "@/lib/sort"

interface RuleStatus {
  lastEvalAt?: string
  lastError?: string
  lastFiredAt?: string
  firing?: number
}
type ConfigResponse = AlertsConfig & { status: Record<string, RuleStatus> }

const formatters = new Map<string, Intl.DateTimeFormat>()
function useFmt() {
  const locale = useLocale()
  let dt = formatters.get(locale)
  if (!dt) formatters.set(locale, (dt = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" })))
  return (s?: string) => (s ? dt.format(new Date(s)) : "—")
}

export default function AlertsPage() {
  return (
    <DrillProvider>
      <AlertsView />
    </DrillProvider>
  )
}

function AlertsView() {
  const t = useT()
  const fmt = useFmt()
  const { data, error, setData, reload } = useApi<ConfigResponse>("/api/alerts", 30_000)
  const q = useSearchQuery()
  const history = useApi<HistoryEntry[]>(withSearch("/api/alerts/history", q), 30_000)
  const [severity, setSeverity] = useState<Severity | null>(null)
  const [tab, setTab] = useState("history")
  const firing = data ? Object.values(data.status ?? {}).filter((s) => s.firing).length : 0
  const [editingRule, setEditingRule] = useState<AlertRule | null>(null)
  const [editingChannel, setEditingChannel] = useState<Channel | null>(null)
  const [deleting, setDeleting] = useState<{ kind: "rule" | "channel"; id: string; name: string } | null>(null)

  /** Every change persists the whole document; the server sanitizes and assigns ids. */
  const persist = async (next: AlertsConfig, okMsg: string) => {
    try {
      setData(await api<ConfigResponse>("/api/alerts", { method: "PUT", body: JSON.stringify(next) }))
      toast.success(okMsg)
      return true
    } catch (e) {
      toast.error(t("保存失败"), { description: (e as Error).message })
      return false
    }
  }

  const upsert = <T extends { id: string }>(list: T[], item: T) =>
    item.id ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item]

  const saveRule = async (r: AlertRule) => {
    if (!data) return
    if (await persist({ ...data, rules: upsert(data.rules, r) }, t("规则已保存"))) setEditingRule(null)
  }
  const saveChannel = async (c: Channel) => {
    if (!data) return
    if (await persist({ ...data, channels: upsert(data.channels, c) }, t("渠道已保存"))) setEditingChannel(null)
  }
  const confirmDelete = async () => {
    if (!data || !deleting) return
    const next =
      deleting.kind === "rule"
        ? { ...data, rules: data.rules.filter((r) => r.id !== deleting.id) }
        : { ...data, channels: data.channels.filter((c) => c.id !== deleting.id) }
    if (await persist(next, t("已删除「{name}」", { name: deleting.name }))) setDeleting(null)
  }

  const channelName = (id: string) => shown(data?.channels.find((c) => c.id === id)?.name ?? "?")
  const ruleColumns = useMemo<SortColumns<AlertRule>>(() => {
    const names = new Map(data?.channels.map((c) => [c.id, shown(c.name)]))
    return {
      enabled: { type: "number", value: (r) => (r.enabled ? 1 : 0) },
      name: { type: "text", value: (r) => shown(r.name) },
      severity: { type: "number", value: (r) => SEV_RANK[r.severity] },
      channels: { type: "text", value: (r) => r.channels.map((id) => names.get(id) ?? "?").join(", ") },
      status: { type: "number", value: (r) => ruleStateRank(r, data?.status[r.id]) },
    }
  }, [data])
  const rules = useSort(data?.rules, ruleColumns)
  const ruleHead = (column: string, label: string, className?: string) => (
    <SortHeader column={column} sort={rules.sort} onSort={rules.onSort} className={className}>
      {label}
    </SortHeader>
  )

  return (
    <>
      <PageHeader title={t("告警")} description={t("基于规则检测攻击行为并推送到 Webhook")}>
        <Button
          variant="outline"
          size="icon"
          aria-label={t("刷新")}
          onClick={() => {
            reload()
            history.reload()
          }}
        >
          <RefreshCwIcon />
        </Button>
      </PageHeader>

      <div className="flex flex-col gap-4 p-4 md:p-6">
        {data && history.data && (
          <AlertsSummary
            history={history.data}
            config={data}
            firing={firing}
            severity={severity}
            onSeverity={(s) => {
              setSeverity(s)
              setTab("history")
            }}
          />
        )}
        {!data && error ? (
          <p className="text-sm text-destructive">{t(error)}</p>
        ) : !data ? (
          <div className="grid gap-4">
            <div className="grid gap-4 lg:grid-cols-[2fr_3fr]">
              <Skeleton className="h-48 rounded-xl" />
              <Skeleton className="h-48 rounded-xl" />
            </div>
            <Skeleton className="h-96 rounded-xl" />
          </div>
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-4">
            <TabsList>
              <TabsTrigger value="history">
                {t("告警历史")} {history.data && history.data.length > 0 && <Badge variant="secondary">{history.data.length}</Badge>}
              </TabsTrigger>
              <TabsTrigger value="rules">{t("规则")} {data.rules.length > 0 && <Badge variant="secondary">{data.rules.length}</Badge>}</TabsTrigger>
              <TabsTrigger value="channels">{t("通知渠道")} {data.channels.length > 0 && <Badge variant="secondary">{data.channels.length}</Badge>}</TabsTrigger>
            </TabsList>

            <TabsContent value="rules" className="grid gap-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">{t("规则在服务端后台按检查间隔评估，即使没有打开本页面也会运行。")}</p>
                <Button onClick={() => setEditingRule(blankRule(data.channels))}>
                  <PlusIcon /> {t("新建规则")}
                </Button>
              </div>
              {data.rules.length === 0 ? (
                <EmptyCard title={t("还没有告警规则")} text={t("点击「新建规则」，可以从「登录成功」「恶意载荷下载」等模板开始。")} />
              ) : (
                <div className="overflow-hidden rounded-lg border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {ruleHead("enabled", t("启用"), "w-14")}
                        {ruleHead("name", t("规则"))}
                        {ruleHead("severity", t("级别"), "w-24")}
                        {ruleHead("channels", t("通知"), "hidden w-40 lg:table-cell")}
                        {ruleHead("status", t("状态"), "w-56")}
                        <TableHead className="w-24" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rules.rows.map((r) => {
                        const st = data.status[r.id]
                        return (
                          <TableRow key={r.id}>
                            <TableCell>
                              <Switch
                                checked={r.enabled}
                                aria-label={t("启用规则")}
                                onCheckedChange={(v) =>
                                  persist({ ...data, rules: upsert(data.rules, { ...r, enabled: v }) }, t(v ? "规则已启用" : "规则已停用"))
                                }
                              />
                            </TableCell>
                            <TableCell className="max-w-0">
                              <div className="font-medium">{shown(r.name)}</div>
                              <div className="truncate text-xs text-muted-foreground" title={shown(describeRule(r, t))}>
                                {shown(describeRule(r, t))}
                              </div>
                            </TableCell>
                            <TableCell>
                              <SeverityBadge severity={r.severity} />
                            </TableCell>
                            <TableCell className="hidden lg:table-cell">
                              {r.channels.length ? (
                                <span className="text-xs">{r.channels.map(channelName).join(t("、"))}</span>
                              ) : (
                                <span className="text-xs text-muted-foreground">{t("仅记录历史")}</span>
                              )}
                            </TableCell>
                            <TableCell className="text-xs">
                              {st?.lastError ? (
                                <span className="text-destructive" title={shown(st.lastError)}>
                                  {t("评估出错：{error}", { error: clipText(shown(st.lastError), 40) })}
                                </span>
                              ) : !r.enabled ? (
                                <span className="text-muted-foreground">{t("已停用")}</span>
                              ) : (
                                <div className="grid gap-0.5">
                                  <span className={st?.firing ? "font-medium text-destructive" : "text-muted-foreground"}>
                                    {st?.lastEvalAt ? (st.firing ? t("触发中（{n}）", { n: st.firing }) : t("正常")) : t("等待首次评估")}
                                  </span>
                                  <span className="text-muted-foreground">{t("上次通知：{time}", { time: fmt(st?.lastFiredAt) })}</span>
                                </div>
                              )}
                            </TableCell>
                            <TableCell>
                              <div className="flex justify-end gap-1">
                                <Button variant="ghost" size="icon-sm" aria-label={t("编辑")} onClick={() => setEditingRule(structuredClone(r))}>
                                  <PencilIcon />
                                </Button>
                                <Button variant="ghost" size="icon-sm" aria-label={t("删除")} onClick={() => setDeleting({ kind: "rule", id: r.id, name: shown(r.name) })}>
                                  <Trash2Icon />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </TabsContent>

            <TabsContent value="channels" className="grid gap-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">{t("支持通用 Webhook、飞书、钉钉、企业微信、Slack、Discord、Telegram。")}</p>
                <Button onClick={() => setEditingChannel(blankChannel())}>
                  <PlusIcon /> {t("新建渠道")}
                </Button>
              </div>
              {data.channels.length === 0 ? (
                <EmptyCard title={t("还没有通知渠道")} text={t("添加一个 Webhook，规则触发时就会推送消息。")} />
              ) : (
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {data.channels.map((c) => {
                    const used = data.rules.filter((r) => r.channels.includes(c.id)).length
                    return (
                      <Card key={c.id} size="sm" className={c.enabled ? "" : "opacity-60"}>
                        <CardHeader>
                          <CardTitle className="flex items-center justify-between gap-2">
                            <span className="truncate">{shown(c.name)}</span>
                            <Switch
                              checked={c.enabled}
                              aria-label={t("启用渠道")}
                              onCheckedChange={(v) =>
                                persist({ ...data, channels: upsert(data.channels, { ...c, enabled: v }) }, t(v ? "渠道已启用" : "渠道已停用"))
                              }
                            />
                          </CardTitle>
                          <CardDescription>{t(CHANNEL_TYPES.find((x) => x.value === c.type)?.label ?? c.type)}</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-3">
                          <code className="truncate text-xs text-muted-foreground" title={shown(c.url)}>
                            {shown(c.url)}
                          </code>
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-muted-foreground">{t("{n} 条规则使用", { n: used })}</span>
                            <div className="flex gap-1">
                              <Button variant="ghost" size="icon-sm" aria-label={t("删除")} onClick={() => setDeleting({ kind: "channel", id: c.id, name: shown(c.name) })}>
                                <Trash2Icon />
                              </Button>
                              <Button variant="outline" size="sm" onClick={() => setEditingChannel(structuredClone(c))}>
                                <PencilIcon /> {t("编辑")}
                              </Button>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    )
                  })}
                </div>
              )}
            </TabsContent>

            <TabsContent value="history" className="grid gap-3">
              {severity && (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-muted-foreground">{t("级别")}:</span>
                  <SeverityBadge severity={severity} />
                  <Button variant="ghost" size="xs" onClick={() => setSeverity(null)}>
                    <XIcon /> {t("清除全部筛选")}
                  </Button>
                </div>
              )}
              <HistoryTable entries={history.data?.filter((h) => !severity || h.severity === severity) ?? null} t={t} fmt={fmt} />
            </TabsContent>
          </Tabs>
        )}
      </div>

      <RuleDialog initial={editingRule} channels={data?.channels ?? []} onClose={() => setEditingRule(null)} onSave={saveRule} />
      <ChannelDialog initial={editingChannel} onClose={() => setEditingChannel(null)} onSave={saveChannel} />

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("删除「{name}」？", { name: deleting?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(deleting?.kind === "channel" ? "使用该渠道的规则将不再向它推送。" : "规则删除后不再评估，历史记录会保留。")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmDelete}>
              {t("删除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function EmptyCard({ title, text }: { title: string; text: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{text}</CardDescription>
      </CardHeader>
    </Card>
  )
}

/** Alert field -> events-page filter param, for jumping from a fired group to its events. */
const FIELD_PARAM: Record<string, string> = {
  SourceIp: "ip",
  User: "user",
  Password: "password",
  Command: "command",
  RequestURI: "uri",
  HTTPMethod: "method",
  UserAgent: "ua",
  Description: "service",
  Protocol: "protocol",
  Status: "status",
}

const PAGE = 100

/** Severity as a number, so a sort puts critical above warning above info. */
const SEV_RANK: Record<Severity, number> = { critical: 3, warning: 2, info: 1 }

/** A rule's state for sorting, most urgent highest: error, firing, normal, waiting, disabled. */
function ruleStateRank(r: AlertRule, st: RuleStatus | undefined): number {
  if (st?.lastError) return 4
  if (!r.enabled) return 0
  if (!st?.lastEvalAt) return 1
  return st.firing ? 3 : 2
}

const HISTORY_COLUMNS: SortColumns<HistoryEntry> = {
  at: { type: "time", value: (h) => h.at },
  rule: { type: "text", value: (h) => h.ruleName },
  severity: { type: "number", value: (h) => SEV_RANK[h.severity] },
  // What fired: the events counted over all its groups.
  what: { type: "number", value: (h) => h.groups.reduce((s, g) => s + g.count, 0) },
  deliveries: { type: "text", value: (h) => h.deliveries.map((d) => d.channelName).join(", ") },
}
/** The grouping fields whose values can go in an investigation. */
const GROUP_TYPES: Partial<Record<string, ItemType>> = { SourceIp: "ip", Command: "command", RequestURI: "path", UserAgent: "client", Client: "client" }
/** History is stored newest first. */
const HISTORY_DEFAULT: Sort = { key: "at", dir: "desc" }

function HistoryTable({ entries, t, fmt }: { entries: HistoryEntry[] | null; t: T; fmt: (s?: string) => string }) {
  const drill = useDrill()
  const router = useRouter()
  const [shown, setShown] = useState(PAGE)
  // Sorted as a whole; "show more" pages through the sorted list.
  const { rows, sort, onSort } = useSort(entries, HISTORY_COLUMNS, HISTORY_DEFAULT)
  if (!entries) return <Skeleton className="h-64" />
  if (!entries.length) return <EmptyCard title={t("暂无告警记录")} text={t("规则触发后会在这里留下记录（最多保留 500 条）。")} />

  /** Events that made this alert fire: its window, ending at the firing time. */
  const openGroup = (h: HistoryEntry, key: string | null) => {
    if (key !== null && h.groupBy === "SourceIp") return drill.openIp(key)
    const at = Date.parse(h.at)
    const ms = WINDOWS.find((w) => w.value === h.window)?.ms ?? 3600_000
    const params: Record<string, string | number> = { from: at - ms, to: at + 60_000, range: "all" }
    if (key !== null && h.groupBy) params[FIELD_PARAM[h.groupBy] ?? "q"] = key
    router.push(eventsHref(params))
  }

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <SortHeader column="at" sort={sort} onSort={onSort} className="w-36">{t("时间")}</SortHeader>
            <SortHeader column="rule" sort={sort} onSort={onSort} className="w-44">{t("规则")}</SortHeader>
            <SortHeader column="severity" sort={sort} onSort={onSort} className="hidden w-24 sm:table-cell">{t("级别")}</SortHeader>
            <SortHeader column="what" sort={sort} onSort={onSort}>{t("触发内容")}</SortHeader>
            <SortHeader column="deliveries" sort={sort} onSort={onSort} className="hidden w-48 lg:table-cell">{t("推送")}</SortHeader>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.slice(0, shown).map((h) => {
            const win = windowLabel(h.window, t)
            const op = THRESHOLD_OPS.find((o) => o.value === h.thresholdOp)?.label
            const what = h.groupBy
              ? h.groups
                  .slice(0, 5)
                  .map((g) => (g.key || t("(空)")) + " ×" + g.count)
                  .join(t("，")) + (h.groups.length > 5 ? t(" 等 {n} 个", { n: h.groups.length }) : "")
              : t("计数 {n}", { n: h.groups[0]?.count ?? 0 })
            return (
              <TableRow key={h.id}>
                <TableCell className="text-xs tabular-nums text-muted-foreground">{fmt(h.at)}</TableCell>
                <TableCell className="max-w-0 truncate font-medium">
                  <span className="mr-1.5 inline-block size-2 rounded-full sm:hidden" style={{ background: SEV_COLOR[h.severity] }} aria-hidden />
                  {h.ruleName}
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  <SeverityBadge severity={h.severity} />
                </TableCell>
                <TableCell className="max-w-0 text-xs">
                  <div className="flex min-w-0 flex-wrap gap-1" title={what}>
                    {h.groupBy ? (
                      <>
                        {h.groups.slice(0, 5).map((g, i) => {
                          const type = GROUP_TYPES[h.groupBy!]
                          return (
                            <span key={`${g.key}-${i}`} className="inline-flex max-w-full items-center">
                              <button
                                type="button"
                                onClick={() => openGroup(h, g.key)}
                                className="inline-flex min-w-0 items-center gap-1 truncate rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono hover:bg-muted"
                              >
                                <span className="truncate">{g.key || t("(空)")}</span>
                                <span className="text-muted-foreground">×{g.count}</span>
                              </button>
                              {type && g.key && <AddToInvestigation item={valueItem(type, g.key, { time: h.at })} />}
                            </span>
                          )
                        })}
                        {h.groups.length > 5 && <span className="self-center text-muted-foreground">{t(" 等 {n} 个", { n: h.groups.length })}</span>}
                      </>
                    ) : (
                      <button type="button" onClick={() => openGroup(h, null)} className="rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono hover:bg-muted">
                        {what}
                      </button>
                    )}
                  </div>
                  <div className="text-muted-foreground">
                    {h.groupBy
                      ? t("{window}内按{field} {op} {threshold}", { window: win, field: fieldLabel(h.groupBy, t), op: op ?? "", threshold: h.threshold })
                      : t("{window}内 {op} {threshold}", { window: win, op: op ?? "", threshold: h.threshold })}
                  </div>
                </TableCell>
                <TableCell className="hidden text-xs lg:table-cell">
                  {h.deliveries.length === 0 ? (
                    <span className="text-muted-foreground">{t("未配置渠道")}</span>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {h.deliveries.map((d) => (
                        <Badge key={d.channelId} variant={d.ok ? "outline" : "destructive"} title={d.error}>
                          {d.ok ? <CheckIcon /> : <XIcon />} {d.channelName}
                        </Badge>
                      ))}
                    </div>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
      {entries.length > shown && (
        <div className="border-t p-2 text-center">
          <Button variant="ghost" size="sm" onClick={() => setShown((n) => n + PAGE)}>
            {t("显示更多（剩余 {n} 条）", { n: entries.length - shown })}
          </Button>
        </div>
      )}
    </div>
  )
}
