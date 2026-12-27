"use client"

import { AlertTriangleIcon, InfoIcon, RefreshCwIcon, ShieldCheckIcon } from "lucide-react"
import { useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { Printable } from "@/components/printable"
import { ProtocolBadge } from "@/components/protocol-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BindKind, ExposureResponse, Listener, TokenState } from "@/lib/exposure"
import { useApi } from "@/lib/fetcher"
import { shown } from "@/lib/mask"
import { cn } from "cn"

const BIND_LABELS: Record<BindKind, string> = {
  all: "所有网络接口",
  loopback: "仅本机",
  specific: "指定地址",
  socket: "Unix 套接字",
  unknown: "无法识别",
}
const TOKEN_LABELS: Record<TokenState, string> = { set: "已设置", unset: "未设置", unknown: "未知" }

function useName() {
  const t = useT()
  return (l: Listener) => (l.builtin ? t(l.name) : shown(l.name) || l.source)
}

/** What is wrong with a control-plane listener, as full sentences. */
function useProblems() {
  const t = useT()
  return (l: Listener) =>
    l.problems.map((p) => {
      if (p === "noToken") return t("已启用但未设置访问令牌")
      if (p === "unreadable") return t("无法识别监听地址，不能确认只监听本机")
      return l.token ? t("监听地址不是本机：应为 127.0.0.1 并设置访问令牌") : t("监听地址不是本机：应为 127.0.0.1")
    })
}

function Findings({ l }: { l: Listener }) {
  const t = useT()
  const problems = useProblems()(l)
  if (!problems.length && !l.collisions.length && !l.overrides.length && !l.error) return <span className="text-muted-foreground">—</span>
  return (
    <ul className="grid gap-1 text-xs">
      {problems.map((p) => (
        <li key={p} className="font-medium text-destructive">
          {p}
        </li>
      ))}
      {l.collisions.map((c) => (
        <li key={`${c.port} ${c.name}`} className="text-destructive">
          {t("端口 {port} 与 {name} 冲突", { port: c.port, name: shown(c.name) })}
        </li>
      ))}
      {l.error && <li className="text-destructive">{t("文件无法解析，gideon 不会启动它")}</li>}
      {l.overrides.length > 0 && (
        <li className="text-amber-700 dark:text-amber-400">{t("环境变量会覆盖此配置：{names}", { names: l.overrides.join(", ") })}</li>
      )}
    </ul>
  )
}

function ListenerTable({ rows, operator }: { rows: Listener[]; operator: boolean }) {
  const t = useT()
  const nameOf = useName()
  if (!rows.length) return <p className="text-sm text-muted-foreground">{t("没有配置监听")}</p>
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("名称")}</TableHead>
          <TableHead>{t("协议")}</TableHead>
          <TableHead>{t("端口")}</TableHead>
          <TableHead>{t("绑定地址")}</TableHead>
          <TableHead>{t("状态")}</TableHead>
          {operator && <TableHead>{t("访问令牌")}</TableHead>}
          <TableHead>{t("检查结果")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((l) => (
          <TableRow key={l.id} data-listener={l.id} className={cn("align-top", !l.enabled && "opacity-60", l.problems.length > 0 && "bg-destructive/5")}>
            <TableCell className="max-w-72 whitespace-normal">
              <div className="font-medium break-words">
                <Printable text={nameOf(l)} />
              </div>
              <code className="text-xs text-muted-foreground">{l.source}</code>
            </TableCell>
            <TableCell>{l.protocol ? <ProtocolBadge protocol={l.protocol} /> : "—"}</TableCell>
            <TableCell className="font-mono text-xs">
              {l.bind.port ?? "—"}
              {l.passivePorts && <div className="text-muted-foreground">{t("被动 {ports}", { ports: shown(l.passivePorts) })}</div>}
            </TableCell>
            <TableCell className="max-w-56 min-w-36 whitespace-normal">
              <div className="font-mono text-xs break-all">
                <Printable text={shown(l.address) || "—"} />
              </div>
              <span className="text-xs text-muted-foreground">{t(BIND_LABELS[l.bind.kind])}</span>
            </TableCell>
            <TableCell>
              <Badge variant={l.enabled ? "secondary" : "outline"}>{l.enabled ? t("已启用") : t("已停用")}</Badge>
            </TableCell>
            {operator && <TableCell className="text-xs">{l.token ? t(TOKEN_LABELS[l.token]) : t("不支持")}</TableCell>}
            <TableCell className="min-w-56 whitespace-normal">
              <Findings l={l} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** The result of the checks, before anything else on the page. */
function Summary({ listeners }: { listeners: Listener[] }) {
  const t = useT()
  const nameOf = useName()
  const problemsOf = useProblems()
  const bad = listeners.filter((l) => l.problems.length)
  const collisions = listeners.some((l) => l.collisions.length)
  const unsure = listeners.some((l) => l.plane === "operator" && (l.overrides.length || (l.enabled && l.token === "unknown")))
  if (bad.length) {
    return (
      <div role="alert" className="grid gap-2 rounded-xl border border-destructive/50 bg-destructive/10 p-4 text-sm">
        <p className="flex items-center gap-2 font-semibold text-destructive">
          <AlertTriangleIcon className="size-4 shrink-0" /> {t("控制面配置有误：{n} 个监听", { n: bad.length })}
        </p>
        <ul className="grid list-disc gap-1 pl-6">
          {bad.map((l) => (
            <li key={l.id}>
              <span className="font-medium">
                <Printable text={nameOf(l)} />
              </span>{" "}
              <code className="text-xs">
                <Printable text={shown(l.address)} />
              </code>
              {" – "}
              {problemsOf(l).join(" · ")}
            </li>
          ))}
        </ul>
      </div>
    )
  }
  const [Icon, text] = collisions
    ? [AlertTriangleIcon, t("有端口冲突，见下表")]
    : unsure
      ? [InfoIcon, t("配置文件中未发现问题，但部分设置无法确认，见下表")]
      : [ShieldCheckIcon, t("已启用的控制面监听都只在本机，未发现问题")]
  return (
    <p role="status" className="flex items-center gap-2 rounded-xl border p-4 text-sm">
      <Icon className="size-4 shrink-0" /> {text}
    </p>
  )
}

export default function ExposurePage() {
  const t = useT()
  const { data, error, loading, reload } = useApi<ExposureResponse>("/api/exposure")
  const listeners = data?.listeners ?? []
  return (
    <>
      <PageHeader title={t("暴露面")} description={t("gideon 配置的全部监听，只读")}>
        <Button variant="outline" size="icon-sm" onClick={reload} disabled={loading} aria-label={t("刷新")}>
          <RefreshCwIcon className={cn(loading && "animate-spin")} />
        </Button>
      </PageHeader>
      <div className="grid gap-4 p-4 md:p-6">
        {error && <p className="text-sm text-destructive">{t(error)}</p>}
        {!data && !error && <Skeleton className="h-64" />}
        {data && (
          <>
            <Summary listeners={listeners} />
            {data.publicLabel && (
              <p className="text-sm">
                <span className="text-muted-foreground">{t("公开入口")}</span>{" "}
                <span className="font-medium break-words">
                  <Printable text={shown(data.publicLabel)} />
                </span>
              </p>
            )}
            <Card>
              <CardHeader>
                <CardTitle>{t("操作员 / 控制面")}</CardTitle>
                <CardDescription>{t("供操作员使用，不应被攻击者访问。应只监听 127.0.0.1，并设置访问令牌")}</CardDescription>
              </CardHeader>
              <CardContent>
                <ListenerTable operator rows={listeners.filter((l) => l.plane === "operator")} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>{t("面向攻击者")}</CardTitle>
                <CardDescription>{t("诱饵服务，本来就是给攻击者访问的")}</CardDescription>
              </CardHeader>
              <CardContent>
                <ListenerTable operator={false} rows={listeners.filter((l) => l.plane === "decoy")} />
              </CardContent>
            </Card>
            <p className="text-xs text-muted-foreground">
              {t("只根据配置文件得出，不会探测或连接任何端口。防火墙、容器端口映射，以及直接传给 gideon 进程的环境变量不在其中。改动在 gideon 重启后生效。")}
            </p>
          </>
        )}
      </div>
    </>
  )
}
