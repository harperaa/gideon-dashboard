"use client"

import { useMemo, useState } from "react"
import { FilePlusIcon, InfoIcon, SaveIcon } from "lucide-react"
import { toast } from "sonner"
import { Field, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { AdvancedFields } from "@/components/infrastructure/advanced"
import { BuildCommand } from "@/components/infrastructure/build-command"
import { CanariesEditor } from "@/components/infrastructure/canaries-editor"
import { ModulesEditor, type ErrorAt } from "@/components/infrastructure/modules-editor"
import { SavedContext } from "@/components/masked-input"
import { PageHeader } from "@/components/page-header"
import { PersonaPreview } from "@/components/persona-card"
import { Printable } from "@/components/printable"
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
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useUnsaved } from "@/components/unsaved"
import { request, TimeoutError, useApi } from "@/lib/fetcher"
import { arrange, pointer, type SpecIssue } from "@/lib/infra/schema"
import { checkSpec, portWarnings, SPEC_FILE, specToYaml, type InfraState, type OpenedSpec, type PortWarning, type Spec } from "@/lib/infra/spec"
import { shown } from "@/lib/mask"

const NEW: Spec = { apiVersion: "v1", modules: [] }
/** Options that are not possible names. */
const NONE = ":none"
const CUSTOM = ":custom"

/** Composes the spec of a decoy environment and saves it for `gideon infra build`. */
export default function InfrastructurePage() {
  const t = useT()
  const { data, error, reload } = useApi<InfraState>("/api/infrastructure")
  return (
    <>
      <PageHeader title={t("基础设施构建器")} description={t("把诱饵服务、公司画像、诱饵文件和诱饵令牌组合成一个环境")} />
      <div className="p-4 md:p-6">
        {error && <p className="mb-4 text-sm text-destructive">{t(error)}</p>}
        {data ? <Composer state={data} reload={reload} /> : !error && <Skeleton className="h-96" />}
      </div>
    </>
  )
}

function Composer({ state, reload }: { state: InfraState; reload: () => Promise<void> }) {
  const t = useT()
  const [spec, setSpec] = useState<Spec>(NEW)
  /** The saved file that the spec came from or went to. */
  const [file, setFile] = useState<string | null>(null)
  const [name, setName] = useState<string>()
  const [dirty, setDirty] = useState(false)
  const [comments, setComments] = useState(false)
  const [busy, setBusy] = useState(false)
  /** What waits for a confirmation. */
  const [confirm, setConfirm] = useState<{ overwrite: string } | { open: string | null } | null>(null)
  const [failure, setFailure] = useState<{ error: string; issues: SpecIssue[] } | null>(null)
  // Another spec starts with closed sections.
  const [version, setVersion] = useState(0)
  const [saves, setSaves] = useState(0)

  const { issues, services, yaml, warnings } = useMemo(() => {
    const context = { personas: new Set(state.personas.map((p) => p.id)), templates: new Map(state.templates.map((x) => [x.name, x.file])) }
    const tidy = arrange(spec)
    const checked = checkSpec(tidy, context, t)
    return { ...checked, yaml: specToYaml(tidy), warnings: portWarnings(checked.services, state.listeners) }
  }, [spec, state, t])

  useUnsaved(dirty, t("基础设施构建器"))

  const change = (s: Spec) => {
    setSpec(s)
    setDirty(true)
    setFailure(null)
  }
  const errorAt: ErrorAt = (...at) => {
    const issue = issues.find((i) => i.kind !== "unknown" && pointer(i.at) === pointer(at))
    return issue ? shown(issue.message) : null
  }
  const hasError = (...at: (string | number)[]) => issues.some((i) => pointer(i.at) === pointer(at) || pointer(i.at).startsWith(`${pointer(at)}/`))
  const nameError = name === undefined ? null : SPEC_FILE.test(`${name}.yaml`) ? null : t("只能包含字母、数字和 . _ -，最多 64 个字符，并以字母或数字开头")

  const start = async (from: string | null) => {
    setConfirm(null)
    setFailure(null)
    let next: Spec = NEW
    let hasComments = false
    if (from) {
      setBusy(true)
      const r = await request(`/api/infrastructure/${encodeURIComponent(from)}`).catch((e: Error) => e)
      setBusy(false)
      const body = r instanceof Error ? null : (r.body as (Partial<OpenedSpec> & { error?: string; issues?: SpecIssue[] }) | null)
      if (r instanceof Error || !r.res.ok || !body?.spec) {
        const error = r instanceof TimeoutError ? r.message : (body?.error ?? t("请求失败"))
        setFailure({ error: t("无法打开 {file}：{error}", { file: from, error }), issues: body?.issues ?? [] })
        return
      }
      next = body.spec
      hasComments = !!body.hasComments
    }
    setSpec(next)
    setFile(from)
    setName(from?.replace(/\.yaml$/, ""))
    setComments(hasComments)
    setDirty(false)
    setVersion((v) => v + 1)
    setSaves((n) => n + 1)
  }
  const open = (from: string | null) => (dirty ? setConfirm({ open: from }) : void start(from))

  const save = async (overwrite = false) => {
    const target = `${name}.yaml`
    setConfirm(null)
    setFailure(null)
    setBusy(true)
    try {
      const r = await request("/api/infrastructure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: target, spec: arrange(spec), overwrite }),
      })
      const res = r.res
      const body = (r.body ?? {}) as { error?: string; issues?: SpecIssue[]; warnings?: PortWarning[] }
      if (res.status === 409) return setConfirm({ overwrite: target })
      if (!res.ok) return setFailure({ error: body.error ?? res.statusText, issues: body.issues ?? [] })
      setFile(target)
      setDirty(false)
      setComments(false)
      setSaves((n) => n + 1)
      toast.success(t("已保存到 specs/{file}", { file: target }), {
        description: body.warnings?.length ? t("有 {n} 个端口已被当前的服务使用", { n: body.warnings.length }) : t("复制构建命令并在服务器上运行"),
      })
      void reload()
    } catch (e) {
      setFailure({ error: e instanceof TimeoutError ? e.message : t("请求失败"), issues: [] })
    } finally {
      setBusy(false)
    }
  }

  const persona = spec.persona
  const builtin = state.personas.find((p) => p.id === persona?.name)
  const isCustom = !!persona && !builtin
  const problems = failure ?? (issues.length ? { error: "", issues } : null)

  return (
    <SavedContext value={saves}>
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_28rem]">
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t("已保存的配置")} className="w-full sm:w-80">
            {(id) => (
              <SimpleSelect
                id={id}
                value={file ?? ""}
                placeholder={state.specs.length ? t("打开已保存的配置") : t("specs/ 中还没有配置")}
                options={state.specs.map((s) => ({ value: s.file, label: s.file }))}
                onChange={(f) => f && open(f)}
              />
            )}
          </Field>
          <Button variant="outline" onClick={() => open(null)}><FilePlusIcon /> {t("新建")}</Button>
        </div>
        {comments && (
          <p className="flex items-center gap-2 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
            <InfoIcon className="size-4 shrink-0" /> {t("此文件中的 YAML 注释在保存后不会保留。")}
          </p>
        )}

        <Card>
          <CardHeader>
            <CardTitle>{t("公司画像")}</CardTitle>
            <CardDescription>{t("让环境中的所有服务看起来属于同一家虚构的公司")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <Field label={t("画像")} yamlKey="persona.name" error={isCustom ? null : errorAt("persona", "name")}>
              {(id) => (
                <SimpleSelect
                  id={id}
                  value={builtin ? builtin.id : persona ? CUSTOM : NONE}
                  options={[
                    { value: NONE, label: t("无") },
                    ...state.personas.map((p) => ({ value: p.id, label: `${p.company} · ${p.id}` })),
                    { value: CUSTOM, label: t("自己的画像文件") },
                  ]}
                  onChange={(v) => {
                    // Overrides belong to a persona, so they go with the last one.
                    change({ ...spec, persona: v === NONE ? undefined : v === CUSTOM ? { ...persona, name: "" } : { ...persona, name: v, directory: undefined } })
                  }}
                />
              )}
            </Field>
            {isCustom && (
              <div className="grid gap-4 md:grid-cols-2">
                <TextField label={t("画像名称")} yamlKey="persona.name" mono value={persona.name} onChange={(v) => change({ ...spec, persona: { ...persona, name: v ?? "" } })} placeholder="my-company" error={errorAt("persona", "name")} hint={t("目录中的文件名，不含 .yaml")} />
                <TextField label={t("画像目录")} yamlKey="persona.directory" mono value={persona.directory} onChange={(directory) => change({ ...spec, persona: { ...persona, directory } })} placeholder="./personas" error={errorAt("persona", "directory")} hint={t("相对于运行 gideon 的目录；仪表盘不会读取它")} />
              </div>
            )}
            {builtin && <div className="grid gap-2 rounded-lg border p-3"><PersonaPreview persona={builtin} /></div>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("模块")}</CardTitle>
            <CardDescription>{t("环境中的诱饵服务，最多 100 个条目、200 个服务")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ModulesEditor key={version} spec={spec} onChange={change} services={services} warnings={warnings} templates={state.templates} errorAt={errorAt} hasError={hasError} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("诱饵令牌")}</CardTitle>
            <CardDescription>{t("只是引用：配置中从不包含诱饵令牌的值。请另外创建同一 ID 和类型的诱饵令牌，在此之前文件中显示的是无效的假值。")}</CardDescription>
          </CardHeader>
          <CardContent>
            <CanariesEditor spec={spec} onChange={change} errorAt={errorAt} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("端口计划和高级设置")}</CardTitle>
          </CardHeader>
          <CardContent>
            <AdvancedFields spec={spec} onChange={change} issues={issues} errorAt={errorAt} />
          </CardContent>
        </Card>
      </fieldset>

      <div className="grid min-w-0 gap-4 xl:sticky xl:top-20 xl:max-h-[calc(100vh-6rem)] xl:overflow-y-auto">
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t("保存配置")}</CardTitle>
            <CardDescription>{t("保存到 gideon 目录中的 specs/。不会改动当前的服务和 gideon.yaml。")}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <TextField label={t("文件名")} mono value={name} onChange={setName} placeholder="my-environment" error={nameError} hint={name && !nameError ? `specs/${name}.yaml` : undefined} />
            <Button disabled={busy || !name || !!nameError || issues.length > 0 || (!dirty && file === `${name}.yaml`)} onClick={() => void save()}>
              <SaveIcon /> {t("保存")}
            </Button>
            {problems && (
              <div role="status" className="grid gap-1 text-xs text-destructive">
                <p>{problems.error ? <Printable text={shown(t(problems.error))} /> : t("保存前需要解决 {n} 处问题：", { n: problems.issues.length })}</p>
                <ul className="grid max-h-40 gap-1 overflow-y-auto">
                  {problems.issues.slice(0, 30).map((i, k) => (
                    <li key={k} className="break-words"><Printable text={shown(`${pointer(i.at)}: ${i.message}`)} /></li>
                  ))}
                </ul>
              </div>
            )}
            {warnings.length > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {t("有 {n} 个端口已被当前的服务使用", { n: warnings.length })}: {[...new Set(warnings.map((w) => `${w.port} (${shown(w.other)})`))].slice(0, 8).join(", ")}
              </p>
            )}
          </CardContent>
        </Card>
        <BuildCommand key={file} file={file} unsaved={dirty} />
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t("YAML 预览")}</CardTitle>
          </CardHeader>
          <CardContent>
            <pre data-testid="spec-preview" className="max-h-96 overflow-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed"><Printable text={shown(yaml)} multiline /></pre>
          </CardContent>
        </Card>
      </div>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm && "overwrite" in confirm ? t("覆盖 {file}？", { file: `specs/${confirm.overwrite}` }) : t("放弃未保存的更改？")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm && "overwrite" in confirm ? t("文件的现有内容（包括注释）会被替换。") : t("当前的配置还没有保存。")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => confirm && ("overwrite" in confirm ? void save(true) : void start(confirm.open))}>
              {confirm && "overwrite" in confirm ? t("覆盖") : t("放弃更改")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
    </SavedContext>
  )
}
