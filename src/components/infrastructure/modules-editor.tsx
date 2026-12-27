"use client"

import { useState } from "react"
import { AlertTriangleIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { Field, NumberField, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { ProtocolBadge } from "@/components/protocol-badge"
import { SimpleSelect } from "@/components/simple-select"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { INFRA_MODULES } from "@/lib/infra/modules"
import { entryName, type BaitFile, type InfraState, type ModuleEntry, type PlannedService, type PortWarning, type Spec } from "@/lib/infra/spec"
import { shown } from "@/lib/mask"
import { cn } from "@/lib/utils"

/** The message about the value at a place of the spec. */
export type ErrorAt = (...at: (string | number)[]) => string | null

const MODULE_OPTIONS = [...INFRA_MODULES.values()].map((m) => ({
  value: m.name,
  label: `${m.name} · ${m.protocol.toUpperCase()} ${m.port} · ${m.description}`,
}))

/** Replaces an entry. When its name changes, whatever refers to it follows. */
export function replaceEntry(spec: Spec, i: number, next: ModuleEntry): Spec {
  const modules = spec.modules ?? []
  const [from, to] = [entryName(modules[i]), entryName(next)]
  const out: Spec = { ...spec, modules: modules.map((m, j) => (j === i ? next : m)) }
  // With two entries of that name, it is not clear which one was meant.
  if (from === to || !to || modules.some((m, j) => j !== i && [from, to].includes(entryName(m)))) return out
  const follow = <X extends { service?: string }>(list: X[] | undefined) => list?.map((x) => (x.service === from ? { ...x, service: to } : x))
  if (spec.bait) out.bait = follow(spec.bait)
  if (spec.canaries) out.canaries = follow(spec.canaries)
  const ports = spec.ports?.services
  if (ports && Object.hasOwn(ports, from)) {
    out.ports = { ...spec.ports, services: Object.fromEntries(Object.entries(ports).map(([k, v]) => [k === from ? to : k, v])) }
  }
  return out
}

export function ModulesEditor({
  spec,
  onChange,
  services,
  warnings,
  templates,
  errorAt,
  hasError,
}: {
  spec: Spec
  onChange: (s: Spec) => void
  services: PlannedService[]
  warnings: PortWarning[]
  templates: InfraState["templates"]
  errorAt: ErrorAt
  hasError: (...at: (string | number)[]) => boolean
}) {
  const t = useT()
  const [open, setOpen] = useState<string[]>([])
  const modules = spec.modules ?? []

  return (
    <div className="grid gap-3">
      {errorAt("modules") && <p role="alert" className="text-xs text-destructive">{errorAt("modules")}</p>}
      {modules.length > 0 && (
        <Accordion multiple value={open} onValueChange={(v) => setOpen(v as string[])} className="rounded-lg border">
          {modules.map((m, i) => {
            const info = INFRA_MODULES.get(m.module ?? "")
            const own = services.filter((s) => s.entry === i)
            const clashes = warnings.filter((w) => w.entry === i)
            const label = shown(entryName(m)) || t("未选择模块")
            return (
              <AccordionItem key={i} value={String(i)} className="px-3">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <AccordionTrigger className="min-w-0 gap-2 py-2.5 hover:no-underline">
                      <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                        <code className={cn("min-w-0 break-all", hasError("modules", i) && "text-destructive")}><Printable text={label} /></code>
                        {info && <ProtocolBadge protocol={info.protocol} />}
                        {own.length > 0 && (
                          <span className="font-normal text-muted-foreground tabular-nums">
                            :{own[0].port}{own.length > 1 && `–${own[own.length - 1].port}`}
                          </span>
                        )}
                        {(m.count ?? 1) > 1 && <Badge variant="outline">×{m.count}</Badge>}
                        {!!m.bait?.length && <Badge variant="secondary">{t("{n} 个诱饵文件", { n: m.bait.length })}</Badge>}
                        {clashes.length > 0 && <AlertTriangleIcon className="size-3.5 text-amber-600 dark:text-amber-400" aria-label={t("端口已在使用")} />}
                      </span>
                    </AccordionTrigger>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("删除 {path}", { path: label })}
                    onClick={() => {
                      // Entries are keyed by position: those after this one move up.
                      setOpen(open.filter((v) => Number(v) !== i).map((v) => (Number(v) > i ? String(Number(v) - 1) : v)))
                      onChange({ ...spec, modules: modules.filter((_, j) => j !== i) })
                    }}
                  >
                    <Trash2Icon className="text-destructive" />
                  </Button>
                </div>
                <AccordionContent className="pb-4">
                  <ModuleFields
                    entry={m}
                    onChange={(next) => onChange(replaceEntry(spec, i, next))}
                    templates={templates}
                    warnings={clashes}
                    errorAt={(...at) => errorAt("modules", i, ...at)}
                  />
                </AccordionContent>
              </AccordionItem>
            )
          })}
        </Accordion>
      )}
      <Button
        variant="outline"
        className="justify-self-start"
        disabled={modules.length >= 100}
        onClick={() => {
          onChange({ ...spec, modules: [...modules, {}] })
          setOpen([...open, String(modules.length)])
        }}
      >
        <PlusIcon /> {t("添加模块")}
      </Button>
    </div>
  )
}

function ModuleFields({
  entry,
  onChange,
  templates,
  warnings,
  errorAt,
}: {
  entry: ModuleEntry
  onChange: (m: ModuleEntry) => void
  templates: InfraState["templates"]
  warnings: PortWarning[]
  errorAt: ErrorAt
}) {
  const t = useT()
  const set = (change: Partial<ModuleEntry>) => onChange({ ...entry, ...change })
  const info = INFRA_MODULES.get(entry.module ?? "")
  const options = info || !entry.module ? MODULE_OPTIONS : [...MODULE_OPTIONS, { value: entry.module, label: shown(entry.module) }]
  const bait = entry.bait ?? []
  const setBait = (next: BaitFile[]) => set({ bait: next.length ? next : undefined })
  return (
    <div className="grid gap-4">
      <Field label={t("模块类型")} yamlKey="module" error={errorAt("module")}>
        {(id) => <SimpleSelect id={id} value={entry.module ?? ""} placeholder={t("选择模块")} options={options} onChange={(name) => set({ module: name })} />}
      </Field>
      <div className="grid gap-4 md:grid-cols-3">
        <NameField key={entry.name} value={entry.name} placeholder={entry.module} onCommit={(name) => set({ name })} error={errorAt("name")} />
        <NumberField label={t("数量")} yamlKey="count" value={entry.count} onChange={(count) => set({ count })} placeholder="1" error={errorAt("count")} hint={t("1 到 20 个相同的服务，端口连续")} />
        <NumberField label={t("端口")} yamlKey="port" value={entry.port} onChange={(port) => set({ port })} placeholder={info && String(info.port)} error={errorAt("port")} hint={t("第一个服务的端口；留空则使用端口计划或模块的常用端口")} />
      </div>
      {warnings.length > 0 && (
        <ul className="grid gap-1 text-xs text-amber-700 dark:text-amber-400">
          {warnings.slice(0, 5).map((w, i) => <li key={i}>{t("{service}：端口 {port} 当前由 {other} 使用。只有在同一台主机上同时运行时才会冲突。", { service: shown(w.service), port: w.port, other: shown(w.other) })}</li>)}
        </ul>
      )}
      {(info?.banner || entry.banner !== undefined) && (
        <TextField
          label={t("版本信息")}
          yamlKey="banner"
          mono
          value={entry.banner}
          onChange={(banner) => set({ banner })}
          error={errorAt("banner")}
          hint={info?.banner === "persona" ? t("客户端看到的软件版本；此模块只有在选择公司画像后才会显示") : t("客户端看到的软件版本；留空则使用公司画像或模块自己的版本")}
        />
      )}
      {(info?.bait || bait.length > 0) && (
        <fieldset className="grid gap-3">
          <legend className="mb-2 text-sm font-medium">{t("诱饵文件")} <code className="text-[11px] font-normal text-muted-foreground">bait</code></legend>
          {errorAt("bait") && <p className="text-xs text-destructive">{errorAt("bait")}</p>}
          {bait.map((b, j) => {
            const usual = templates.find((x) => x.name === b.template)?.file
            const change = (x: BaitFile) => setBait(bait.map((y, k) => (k === j ? { ...y, ...x } : y)))
            return (
              <div key={j} className="grid items-start gap-3 rounded-lg border p-3 md:grid-cols-[1fr_1fr_auto]">
                <Field label={t("诱饵模板")} yamlKey="template" error={errorAt("bait", j, "template") ?? errorAt("bait", j)}>
                  {(id) => (
                    <SimpleSelect
                      id={id}
                      value={b.template ?? ""}
                      placeholder={t("选择模板")}
                      onChange={(template) => change({ template })}
                      options={[
                        ...templates.map((x) => ({ value: x.name, label: `${x.name} · ${x.description}` })),
                        ...(b.template && !usual ? [{ value: b.template, label: shown(b.template) }] : []),
                      ]}
                    />
                  )}
                </Field>
                <TextField label={t("路径")} yamlKey="path" mono value={b.path} onChange={(path) => change({ path })} placeholder={usual && `/${usual}`} error={errorAt("bait", j, "path")} />
                <Button variant="ghost" size="icon-sm" className="md:mt-6" aria-label={t("删除诱饵文件 {n}", { n: j + 1 })} onClick={() => setBait(bait.filter((_, k) => k !== j))}>
                  <Trash2Icon className="text-destructive" />
                </Button>
              </div>
            )
          })}
          <Button variant="outline" size="sm" className="justify-self-start" disabled={bait.length >= 100} onClick={() => setBait([...bait, {}])}>
            <PlusIcon /> {t("添加诱饵文件")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("gideon 只接受内置模板。自己的模板需要在构建之后放入生成的 bait 目录。")}</p>
        </fieldset>
      )}
    </div>
  )
}

/** Applied when leaving the field: other parts of the spec follow the name, and must not follow half of one. */
function NameField({ value, placeholder, onCommit, error }: { value: string | undefined; placeholder?: string; onCommit: (v: string | undefined) => void; error: string | null }) {
  const t = useT()
  const [text, setText] = useState(value)
  return (
    <div onBlur={() => text !== value && onCommit(text)}>
      <TextField label={t("名称")} yamlKey="name" mono value={text} onChange={setText} placeholder={placeholder} error={error} hint={t("也是生成的服务文件名；同一模块使用多次时必填")} />
    </div>
  )
}
