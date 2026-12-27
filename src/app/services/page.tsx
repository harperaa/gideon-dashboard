"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AlertTriangleIcon, LayersIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"
import { DecoyPackDialog } from "@/components/decoy-pack-dialog"
import { PageHeader } from "@/components/page-header"
import { PersonaCard } from "@/components/persona-card"
import { RestartButton } from "@/components/restart-button"
import { ProtocolBadge } from "@/components/protocol-badge"
import { SimpleSelect } from "@/components/simple-select"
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
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Sparkline } from "@/components/overview/kpi-cards"
import { useLocale, useT } from "@/components/i18n"
import { api, useApi } from "@/lib/fetcher"
import { useSearchQuery, withSearch } from "@/components/search"
import { eventsHref } from "@/lib/filters"
import { relTime } from "@/lib/format"
import { isMasked, shown } from "@/lib/mask"
import { protocolColor, serviceKind, serviceUsesLlm } from "@/lib/protocols"
import { TEMPLATES } from "@/lib/templates"
import type { ServiceFile, Stats } from "@/lib/types"
import { cn } from "cn"

interface ListResponse {
  dir: string
  services: ServiceFile[]
}

export default function ServicesPage() {
  const { data, error, reload } = useApi<ListResponse>("/api/config/services")
  // Live traffic per service (matched by description) for the last 24 h.
  const q = useSearchQuery()
  const { data: stats } = useApi<Stats>(withSearch("/api/stats?range=24h", q), 30_000)
  const activity = new Map((stats?.extra?.serviceActivity ?? []).map((a) => [a.key, a]))
  const [creating, setCreating] = useState(false)
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const t = useT()
  const locale = useLocale()

  const toggle = async (file: string, enabled: boolean) => {
    try {
      await api(`/api/config/services/${file}`, { method: "PATCH", body: JSON.stringify({ enabled }) })
      toast.success(t(enabled ? "{file} 已启用" : "{file} 已停用", { file }), { description: t("点击「应用并重启」使其生效") })
      reload()
    } catch (e) {
      toast.error(t((e as Error).message))
    }
  }

  const remove = async () => {
    if (!deleting) return
    try {
      await api(`/api/config/services/${deleting}`, { method: "DELETE" })
      toast.success(t("已删除 {file}", { file: deleting }))
      setDeleting(null)
      reload()
    } catch (e) {
      toast.error(t((e as Error).message))
    }
  }

  // Two enabled services on the same port will make gideon fail to bind.
  const portCount = new Map<string, number>()
  for (const s of data?.services ?? []) {
    if (s.enabled && s.config?.address) {
      const port = s.config.address.split(":").pop()!
      portCount.set(port, (portCount.get(port) ?? 0) + 1)
    }
  }

  return (
    <>
      <PageHeader title={t("蜜罐服务")} description={data ? shown(data.dir) : error ? undefined : t("加载中…")}>
        <RestartButton />
        <Button variant="outline" disabled={!data} onClick={() => setAdding(true)}>
          <LayersIcon /> {t("添加诱饵")}
        </Button>
        <Button onClick={() => setCreating(true)}>
          <PlusIcon /> {t("新建服务")}
        </Button>
      </PageHeader>

      <div className="px-4 pt-4 md:px-6 md:pt-6">
        <PersonaCard services={data?.services ?? []} />
      </div>

      <div className="grid gap-4 p-4 md:grid-cols-2 md:p-6 xl:grid-cols-3">
        {!data && error && <p className="text-sm text-destructive">{t(error)}</p>}
        {!data && !error && [0, 1, 2].map((i) => <Skeleton key={i} className="h-44" />)}
        {data?.services.length === 0 && (
          <Card className="md:col-span-2 xl:col-span-3">
            <CardHeader>
              <CardTitle>{t("还没有服务配置")}</CardTitle>
              <CardDescription>
                {t("目录 {dir} 中没有 YAML 文件。设置 GIDEON_SERVICES_DIR 指向已有配置，或新建一个服务。", { dir: shown(data.dir) })}
              </CardDescription>
            </CardHeader>
          </Card>
        )}
        {data?.services.map((s) => {
          const port = s.config?.address?.split(":").pop()
          const conflict = s.enabled && port && (portCount.get(port) ?? 0) > 1
          const rules = s.config?.protocol === "mcp" ? s.config?.tools?.length ?? 0 : s.config?.commands?.length ?? 0
          const llm = serviceUsesLlm(s.config)
          const kind = serviceKind(s.config)
          const act = s.config?.description ? activity.get(s.config.description) : undefined
          const color = protocolColor(kind)
          return (
            <Card key={s.file} className={cn("relative transition-shadow hover:ring-foreground/20", !s.enabled && "opacity-60")}>
              <span className="absolute inset-x-0 top-0 h-0.5" style={{ background: color }} aria-hidden />
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  {s.config ? <ProtocolBadge protocol={kind} /> : <Badge variant="destructive">{t("解析失败")}</Badge>}
                  <span className="font-mono text-base">{shown(s.config?.address ?? "")}</span>
                </CardTitle>
                <CardDescription className="truncate">{shown(s.config?.description || "—")}</CardDescription>
                <CardAction>
                  <Switch checked={s.enabled} onCheckedChange={(v) => toggle(s.file, v)} aria-label={t("启用服务")} />
                </CardAction>
              </CardHeader>
              {/* Events are found by the description itself, which a mask does not tell. */}
              {s.config?.description && !isMasked(s.config.description) && (
                <CardContent>
                  <Link
                    href={eventsHref({ service: s.config.description, range: "24h" })}
                    className="group block rounded-lg border bg-muted/30 px-3 py-2 transition-colors hover:bg-muted/60"
                  >
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span>
                        <span className="text-lg font-semibold tabular-nums">{(act?.count ?? 0).toLocaleString(locale)}</span>{" "}
                        <span className="text-muted-foreground">{t("事件 · 24 小时")}</span>
                      </span>
                      <span className="text-muted-foreground tabular-nums">
                        {t("{n} 个 IP", { n: (act?.ips ?? 0).toLocaleString(locale) })}
                        {act && ` · ${relTime(act.lastSeen, locale)}`}
                      </span>
                    </div>
                    {act ? (
                      <Sparkline values={act.spark} color={color} className="mt-1 h-7" />
                    ) : (
                      <p className="mt-1 text-xs text-muted-foreground">{t("最近 24 小时没有流量")}</p>
                    )}
                  </Link>
                </CardContent>
              )}
              <CardContent className="flex flex-wrap gap-1.5 text-xs">
                <Badge variant="outline">{t(s.config?.protocol === "mcp" ? "{n} 个工具" : "{n} 条规则", { n: rules })}</Badge>
                {llm && <Badge variant="secondary">LLM · {shown(s.config?.plugin?.llmModel ?? t("未配置模型"))}</Badge>}
                {s.config?.tlsCertPath && <Badge variant="secondary">TLS</Badge>}
                {conflict && (
                  <Badge variant="destructive"><AlertTriangleIcon /> {t("端口 {port} 冲突", { port })}</Badge>
                )}
                {s.error && <p className="w-full text-destructive">{t(s.error)}</p>}
              </CardContent>
              <CardFooter className="mt-auto justify-between">
                <code className="truncate text-xs text-muted-foreground">{s.file}</code>
                <div className="flex gap-1">
                  <Button variant="ghost" size="icon-sm" onClick={() => setDeleting(s.file)} aria-label={t("删除")}>
                    <Trash2Icon />
                  </Button>
                  <Button variant="outline" size="sm" nativeButton={false} render={<Link href={`/services/${s.file}`} />}>
                    <PencilIcon /> {t("编辑")}
                  </Button>
                </div>
              </CardFooter>
            </Card>
          )
        })}
      </div>

      <CreateDialog open={creating} onOpenChange={setCreating} />
      <DecoyPackDialog open={adding} services={data?.services ?? []} onDone={reload} onClose={() => setAdding(false)} />

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("删除 {file}？", { file: deleting ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("配置文件将被永久删除。如只想暂停服务，可以使用开关停用。")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>{t("删除")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function CreateDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter()
  const [tpl, setTpl] = useState("ssh-llm")
  const [file, setFile] = useState(TEMPLATES["ssh-llm"].file)
  const [busy, setBusy] = useState(false)
  const t = useT()
  const valid = /^[A-Za-z0-9][A-Za-z0-9._-]*\.yaml$/.test(file)

  const create = async () => {
    setBusy(true)
    try {
      await api("/api/config/services", { method: "POST", body: JSON.stringify({ file, config: TEMPLATES[tpl].config }) })
      onOpenChange(false)
      router.push(`/services/${file}`)
    } catch (e) {
      toast.error(t((e as Error).message))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("新建蜜罐服务")}</DialogTitle>
          <DialogDescription>{t("从模板开始，创建后进入可视化编辑器。")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label>{t("模板")}</Label>
            <SimpleSelect
              value={tpl}
              onChange={(v) => {
                setTpl(v)
                setFile(TEMPLATES[v].file)
              }}
              options={Object.entries(TEMPLATES).map(([value, tpl]) => ({ value, label: t(tpl.label) }))}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="new-file">{t("文件名")}</Label>
            <Input id="new-file" className="font-mono" value={file} onChange={(e) => setFile(e.target.value)} aria-invalid={!valid} />
            {!valid && <p className="text-xs text-destructive">{t("仅允许字母、数字、. _ -，并以 .yaml 结尾")}</p>}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("取消")}</Button>
          <Button disabled={!valid || busy} onClick={create}>{t("创建")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
