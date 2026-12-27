"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CircleIcon,
  KeyRoundIcon,
  PencilIcon,
  PlugZapIcon,
  PlusIcon,
  SaveIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react"
import { toast } from "sonner"
import { Field, NumberField, SwitchField, TextField } from "@/components/form-fields"
import { PageHeader } from "@/components/page-header"
import { RestartButton } from "@/components/restart-button"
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
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table"
import { useT } from "@/components/i18n"
import { useUnsaved } from "@/components/unsaved"
import { SortHeader, useSort } from "@/components/sortable"
import type { SortColumns } from "@/lib/sort"
import { api, useApi } from "@/lib/fetcher"
import {
  DEFAULT_ENDPOINTS,
  type LlmGlobal,
  type LlmProfileInput,
  type LlmProfileView,
  type LlmProvider,
  type LlmResponse,
} from "@/lib/llm"
import { shown } from "@/lib/mask"
import { cn } from "cn"

/** The server itself waits up to 30 s for the model. */
const TEST_TIMEOUT_MS = 60_000

type TestResult = { ok: boolean; latencyMs: number; reply?: string; model?: string; error?: string }
type Mutation = LlmResponse & { applied: string[]; keyChanged: boolean }

export default function LlmPage() {
  const { data, error, setData } = useApi<LlmResponse>("/api/llm")
  const t = useT()
  return (
    <>
      <PageHeader title={t("LLM 模型")} description={t("统一配置所有 LLM 蜜罐服务使用的大模型")}>
        <RestartButton />
      </PageHeader>
      {data ? <LlmView data={data} onChange={setData} /> : error ? <p className="p-6 text-sm text-destructive">{t(error)}</p> : <Skeleton className="m-6 h-96" />}
    </>
  )
}

function LlmView({ data, onChange }: { data: LlmResponse; onChange: (d: LlmResponse) => void }) {
  const t = useT()
  const [editing, setEditing] = useState<LlmProfileView | "new" | null>(null)
  const [deleting, setDeleting] = useState<LlmProfileView | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({})
  const active = data.profiles.find((p) => p.id === data.activeProfile)
  const following = data.services.filter((s) => !data.global.excluded.includes(s.file))
  const envManaged = following.filter((s) => s.envManaged.host || s.envManaged.model)

  const announce = (r: Mutation, done: string) => {
    toast.success(done, {
      description: r.keyChanged || r.applied.length ? t("已更新 {n} 个服务配置。点击「应用并重启」让 gideon 加载新配置", { n: r.applied.length }) : undefined,
    })
    onChange(r)
  }

  const activate = async (p: LlmProfileView) => {
    setBusy(p.id)
    try {
      const r = await api<Mutation>(`/api/llm/profiles/${encodeURIComponent(p.id)}/activate`, { method: "POST", body: "{}" })
      announce(r, t("已切换到「{name}」", { name: shown(p.name) }))
    } catch (e) {
      toast.error(t("切换失败"), { description: t((e as Error).message) })
    } finally {
      setBusy(null)
    }
  }

  const remove = async () => {
    const p = deleting
    if (!p) return
    setDeleting(null)
    try {
      const r = await api<Mutation>(`/api/llm/profiles/${encodeURIComponent(p.id)}`, { method: "DELETE", body: "{}" })
      announce(r, t("已删除「{name}」", { name: shown(p.name) }))
    } catch (e) {
      toast.error(t("删除失败"), { description: t((e as Error).message) })
    }
  }

  const test = async (p: LlmProfileView) => {
    setTests((x) => ({ ...x, [p.id]: "running" }))
    try {
      const r = await api<TestResult>("/api/llm/test", { method: "POST", body: JSON.stringify({ profileId: p.id }), timeoutMs: TEST_TIMEOUT_MS })
      setTests((x) => ({ ...x, [p.id]: r }))
    } catch (e) {
      setTests((x) => ({ ...x, [p.id]: { ok: false, latencyMs: 0, error: t((e as Error).message) } }))
    }
  }

  return (
    <div className="grid max-w-5xl gap-4 p-4 md:p-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("提供方配置")}</CardTitle>
          <CardDescription>
            {t("保存多套模型接口，同一时间只启用一套。切换后，跟随全局的服务会改用所选配置；其他配置及其 Key 都会保留。")}
          </CardDescription>
          <CardAction>
            <Button size="sm" onClick={() => setEditing("new")}>
              <PlusIcon /> {t("新增配置")}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="grid gap-2">
          {!data.stored && (
            <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
              {t("尚未保存：编辑或启用一个配置后才会写入服务配置。")}
            </p>
          )}
          {data.keyStore === "yaml" && (
            <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
              {t("未配置 GIDEON_ENV_FILE：API Key 仅用于测试连接，不会保存，也不会写入服务配置")}
            </p>
          )}
          {data.profiles.map((p) => (
            <ProfileRow
              key={p.id}
              profile={p}
              active={p.id === data.activeProfile}
              busy={busy === p.id}
              test={tests[p.id]}
              keyStore={data.keyStore}
              onActivate={() => activate(p)}
              onEdit={() => setEditing(p)}
              onDelete={() => setDeleting(p)}
              onTest={() => test(p)}
            />
          ))}
        </CardContent>
      </Card>

      {envManaged.length > 0 && (
        <div className="flex gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
          <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="space-y-1.5">
            <p className="font-medium">{t("部分服务的接口地址或模型由环境变量管理，切换配置不会改变它们")}</p>
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {envManaged.map((s) => (
                <li key={s.file}>
                  <Link href={`/services/${s.file}`} className="font-mono hover:underline">
                    {s.file}
                  </Link>
                  {s.envManaged.host && (
                    <>
                      {" · "}host <code>{shown(s.host ?? "")}</code>
                    </>
                  )}
                  {s.envManaged.model && (
                    <>
                      {" · "}llmModel <code>{shown(s.model ?? "")}</code>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              {t("在 gideon 的环境中修改这些变量，或在服务配置里改成固定值，切换才会生效。")}
            </p>
          </div>
        </div>
      )}

      <GlobalSettings key={JSON.stringify(data.global)} data={data} activeName={shown(active?.name ?? "")} onSaved={onChange} />

      <ProfileDialog
        key={editing === "new" ? "new" : (editing?.id ?? "closed")}
        editing={editing}
        keyStore={data.keyStore}
        onClose={() => setEditing(null)}
        onSaved={(r, name, isNew) => {
          setEditing(null)
          announce(r, t(isNew ? "已新增「{name}」" : "已保存「{name}」", { name: shown(name) }))
        }}
      />

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("删除配置「{name}」？", { name: shown(deleting?.name ?? "") })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("配置会被删除；如果没有其他配置使用同一变量，gideon .env 中的 {name} 也会被移除。", { name: deleting?.keyVar ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              {t("删除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function ProfileRow({
  profile: p,
  active,
  busy,
  test,
  keyStore,
  onActivate,
  onEdit,
  onDelete,
  onTest,
}: {
  profile: LlmProfileView
  active: boolean
  busy: boolean
  test?: TestResult | "running"
  keyStore: LlmResponse["keyStore"]
  onActivate: () => void
  onEdit: () => void
  onDelete: () => void
  onTest: () => void
}) {
  const t = useT()
  return (
    <div
      className={cn(
        "rounded-lg border px-3 py-3 transition-colors",
        active ? "border-primary/40 bg-primary/[0.04] ring-1 ring-primary/20" : "hover:bg-muted/40",
      )}
    >
      <div className="flex flex-wrap items-start gap-3">
        <button
          type="button"
          onClick={active ? undefined : onActivate}
          disabled={active || busy}
          className="mt-0.5 text-muted-foreground enabled:hover:text-foreground disabled:cursor-default"
          aria-label={active ? t("正在使用") : t("启用此配置")}
          title={active ? t("正在使用") : t("启用此配置")}
        >
          {active ? <CheckCircle2Icon className="size-5 text-primary" /> : <CircleIcon className="size-5" />}
        </button>
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{shown(p.name)}</span>
            {active && <Badge>{t("正在使用")}</Badge>}
            <code className="text-xs text-muted-foreground">
              {p.provider === "ollama" ? "Ollama" : t("OpenAI 兼容")} · {shown(p.model)}
            </code>
          </div>
          <div className="truncate font-mono text-xs text-muted-foreground" title={shown(p.host || DEFAULT_ENDPOINTS[p.provider])}>
            {shown(p.host) || t("默认地址：{url}", { url: DEFAULT_ENDPOINTS[p.provider] })}
          </div>
          {keyStore === "env" && p.provider === "openai" && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <KeyRoundIcon className="size-3.5 text-muted-foreground" />
              {p.keySet ? (
                <span className="text-muted-foreground">{t("Key：•••• 已设置")}</span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400">{t("未设置 Key")}</span>
              )}
              <code className="text-[11px] text-muted-foreground">{p.keyVar}</code>
            </div>
          )}
        </div>
        <div className="ml-8 flex flex-wrap items-center gap-1 sm:ml-0">
          {!active && (
            <Button size="sm" onClick={onActivate} disabled={busy}>
              {busy ? t("切换中…") : t("启用此配置")}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={onTest} disabled={test === "running"}>
            <PlugZapIcon /> {test === "running" ? t("测试中…") : t("测试连接")}
          </Button>
          <Button size="icon-sm" variant="ghost" onClick={onEdit} aria-label={t("编辑")} title={t("编辑")}>
            <PencilIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={onDelete}
            disabled={active}
            aria-label={t("删除")}
            title={active ? t("不能删除正在使用的配置") : t("删除")}
          >
            <Trash2Icon />
          </Button>
        </div>
      </div>
      {test && test !== "running" && <TestLine result={test} />}
    </div>
  )
}

function TestLine({ result }: { result: TestResult }) {
  const t = useT()
  return result.ok ? (
    <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
      <CheckCircle2Icon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
      <span>{t("连接成功")}</span>
      <span className="text-muted-foreground">{t("{ms} ms · {model} · 回复：", { ms: result.latencyMs, model: result.model ?? "" })}</span>
      <code>{result.reply}</code>
    </p>
  ) : (
    <p className="mt-2 flex items-start gap-1.5 text-xs text-destructive">
      <XCircleIcon className="mt-px size-3.5 shrink-0" />
      <span className="break-all">{result.error}</span>
    </p>
  )
}

function ProfileDialog({
  editing,
  keyStore,
  onClose,
  onSaved,
}: {
  editing: LlmProfileView | "new" | null
  keyStore: LlmResponse["keyStore"]
  onClose: () => void
  onSaved: (r: Mutation, name: string, isNew: boolean) => void
}) {
  const t = useT()
  const isNew = editing === "new"
  const cur = editing && editing !== "new" ? editing : null
  const [f, setF] = useState<LlmProfileInput>({
    name: cur?.name ?? "",
    provider: cur?.provider ?? "openai",
    model: cur?.model ?? "",
    host: cur?.host ?? "",
    apiKey: "",
  })
  const [saving, setSaving] = useState(false)
  const [test, setTest] = useState<TestResult | "running" | null>(null)
  const set = <K extends keyof LlmProfileInput>(k: K, v: LlmProfileInput[K]) => setF((x) => ({ ...x, [k]: v }))

  const save = async () => {
    setSaving(true)
    try {
      const r = await api<Mutation>(isNew ? "/api/llm/profiles" : `/api/llm/profiles/${encodeURIComponent(cur?.id ?? "")}`, {
        method: isNew ? "POST" : "PUT",
        body: JSON.stringify({ ...f, apiKey: f.apiKey || null }),
      })
      onSaved(r, f.name.trim(), isNew)
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
    } finally {
      setSaving(false)
    }
  }

  const runTest = async () => {
    setTest("running")
    try {
      setTest(
        await api<TestResult>("/api/llm/test", {
          timeoutMs: TEST_TIMEOUT_MS,
          method: "POST",
          body: JSON.stringify({ profileId: cur?.id, settings: { provider: f.provider, model: f.model, host: f.host }, apiKey: f.apiKey || null }),
        }),
      )
    } catch (e) {
      setTest({ ok: false, latencyMs: 0, error: t((e as Error).message) })
    }
  }

  const endpointChanged = !!cur && (cur.host !== f.host.trim() || cur.provider !== f.provider)
  return (
    <Dialog open={!!editing} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t(isNew ? "新增配置" : "编辑配置")}</DialogTitle>
          <DialogDescription>{t("名称仅用于在此页面区分配置。")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <TextField label={t("名称")} value={f.name} onChange={(v) => set("name", v ?? "")} placeholder="Provider A" />
          <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
            <Field label={t("协议")} yamlKey="llmProvider">
              {() => (
                <SimpleSelect
                  value={f.provider}
                  onChange={(v) => set("provider", v as LlmProvider)}
                  options={[
                    { value: "openai", label: t("OpenAI 兼容") },
                    { value: "ollama", label: "Ollama" },
                  ]}
                />
              )}
            </Field>
            <TextField label={t("模型")} yamlKey="llmModel" mono value={f.model} onChange={(v) => set("model", v ?? "")} placeholder="example-model" />
          </div>
          <TextField
            label={t("接口地址")}
            yamlKey="host"
            mono
            value={f.host}
            onChange={(v) => set("host", v ?? "")}
            placeholder={t("留空使用默认：{url}", { url: DEFAULT_ENDPOINTS[f.provider] })}
            hint={f.provider === "ollama" ? t("注意：地址是从 gideon 容器内访问的，localhost 指容器自身") : t("完整的 chat/completions 地址")}
          />
          {f.provider === "openai" && (
            <TextField
              label="API Key"
              type="password"
              mono
              value={f.apiKey ?? ""}
              onChange={(v) => set("apiKey", v ?? "")}
              placeholder={cur?.keySet ? t("•••• 已设置（留空保持不变）") : t("粘贴 API Key")}
              hint={
                keyStore === "env"
                  ? cur
                    ? t("保存在 gideon 的 .env（{name}），不写入服务配置文件", { name: cur.keyVar })
                    : t("保存在 gideon 的 .env（此配置专用的变量），不写入服务配置文件")
                  : t("未配置 GIDEON_ENV_FILE：API Key 仅用于测试连接，不会保存，也不会写入服务配置")
              }
            />
          )}
          {endpointChanged && !f.apiKey && cur?.keySet && (
            <p className="text-xs text-muted-foreground">{t("接口地址已修改：测试时不会发送已保存的 Key，如需测试请重新输入。")}</p>
          )}
          <div>
            <Button variant="outline" size="sm" onClick={runTest} disabled={test === "running" || !f.model.trim()}>
              <PlugZapIcon /> {test === "running" ? t("测试中…") : t("测试连接")}
            </Button>
            {test && test !== "running" && <TestLine result={test} />}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button onClick={save} disabled={saving || !f.name.trim() || !f.model.trim()}>
            <SaveIcon /> {t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function GlobalSettings({ data, activeName, onSaved }: { data: LlmResponse; activeName: string; onSaved: (d: LlmResponse) => void }) {
  const t = useT()
  const [g, setG] = useState<LlmGlobal>(data.global)
  const [dirty, setDirty] = useState(false)
  useUnsaved(dirty, t("LLM 模型"))
  const [saving, setSaving] = useState(false)
  const set = <K extends keyof LlmGlobal>(k: K, v: LlmGlobal[K]) => {
    setG((x) => ({ ...x, [k]: v }))
    setDirty(true)
  }
  const following = data.services.filter((x) => !g.excluded.includes(x.file))
  const serviceColumns = useMemo<SortColumns<LlmResponse["services"][number]>>(
    () => ({
      follows: { type: "number", value: (s) => (g.excluded.includes(s.file) ? 0 : 1) },
      service: { type: "text", value: (s) => s.file },
      config: { type: "text", value: (s) => [s.provider, s.model].filter(Boolean).join(" · ") },
    }),
    [g.excluded],
  )
  const services = useSort(data.services, serviceColumns)
  const serviceHead = (column: string, label: string, className?: string) => (
    <SortHeader column={column} sort={services.sort} onSort={services.onSort} className={className}>
      {label}
    </SortHeader>
  )

  const save = async () => {
    setSaving(true)
    try {
      const r = await api<Mutation>("/api/llm", { method: "PUT", body: JSON.stringify({ global: g }) })
      toast.success(t("已保存，更新了 {n} 个服务配置", { n: r.applied.length }), {
        description: r.applied.length ? t("点击「应用并重启」让 gideon 加载新配置") : undefined,
      })
      setDirty(false)
      onSaved(r)
    } catch (e) {
      toast.error(t("保存失败"), { description: t((e as Error).message) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t("限流")}</CardTitle>
          <CardDescription>{t("限制每个攻击来源触发 LLM 的频率，控制费用。对所有配置生效。")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <SwitchField label={t("启用限流")} yamlKey="rateLimitEnabled" checked={g.rateLimitEnabled} onChange={(v) => set("rateLimitEnabled", v)} />
          {g.rateLimitEnabled && (
            <div className="grid gap-4 md:grid-cols-2">
              <NumberField label={t("请求数")} yamlKey="rateLimitRequests" value={g.rateLimitRequests} onChange={(v) => set("rateLimitRequests", v ?? 10)} />
              <NumberField label={t("窗口（秒）")} yamlKey="rateLimitWindowSeconds" value={g.rateLimitWindowSeconds} onChange={(v) => set("rateLimitWindowSeconds", v ?? 60)} />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("应用到服务")}</CardTitle>
          <CardDescription>
            {t("跟随全局的 {n} 个服务使用当前启用的配置「{name}」（保留各自的提示词和文件注释）；关闭开关的服务保持独立配置。", {
              n: following.length,
              name: activeName,
            })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.services.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("还没有服务使用 LLM。")}{" "}
              <Link href="/services" className="underline">
                {t("在蜜罐服务中把规则的响应方式设为 LLMHoneypot。")}
              </Link>
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    {serviceHead("follows", t("跟随全局"), "w-28")}
                    {serviceHead("service", t("服务"))}
                    {serviceHead("config", t("当前配置"))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {services.rows.map((svc) => {
                    const follows = !g.excluded.includes(svc.file)
                    return (
                      <TableRow key={svc.file}>
                        <TableCell>
                          <Switch
                            checked={follows}
                            aria-label={t("跟随全局")}
                            onCheckedChange={(v) => set("excluded", v ? g.excluded.filter((f) => f !== svc.file) : [...g.excluded, svc.file])}
                          />
                        </TableCell>
                        <TableCell>
                          <Link href={`/services/${svc.file}`} className="font-mono text-xs hover:underline">
                            {svc.file}
                          </Link>
                          <div className="text-xs text-muted-foreground">
                            {shown(svc.description ?? "")}
                            {!svc.enabled && t("（已停用）")}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">
                          <code>
                            {svc.provider ?? "—"} · {shown(svc.model ?? "—")}
                          </code>
                          {svc.host && <div className="max-w-xs truncate text-muted-foreground">{shown(svc.host)}</div>}
                          <div className="mt-1 flex flex-wrap gap-1">
                            {(svc.envManaged.host || svc.envManaged.model) && (
                              <Badge variant="outline" className="border-amber-500/50 text-amber-700 dark:text-amber-300">
                                <AlertTriangleIcon /> {t("由环境变量管理")}
                              </Badge>
                            )}
                            {svc.inlineKey && data.keyStore === "env" && follows && (
                              <Badge variant="outline">{t("文件内 Key 将被移除（由 .env 统一提供）")}</Badge>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          <div className="mt-4 flex justify-end">
            <Button onClick={save} disabled={!dirty || saving}>
              <SaveIcon /> {t("保存并应用")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </>
  )
}
