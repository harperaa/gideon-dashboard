"use client"

import { XIcon } from "lucide-react"
import YAML from "yaml"
import { LinesField, NumberField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import type { ErrorAt } from "@/components/infrastructure/modules-editor"
import { Printable } from "@/components/printable"
import { Button } from "@/components/ui/button"
import { isObj, pointer, type SpecIssue } from "@/lib/infra/schema"
import type { Spec } from "@/lib/infra/spec"
import { shown } from "@/lib/mask"

/** The spec without the value at a place. */
export function without(spec: Spec, at: SpecIssue["at"]): Spec {
  const out = structuredClone(spec)
  let node: unknown = out
  for (const key of at.slice(0, -1)) node = (node as Record<string | number, unknown>)?.[key]
  if (isObj(node)) delete node[at[at.length - 1]]
  return out
}

/** The port plan, and what a saved spec has that the composer has no form for: kept and shown, not editable. */
export function AdvancedFields({ spec, onChange, issues, errorAt }: { spec: Spec; onChange: (s: Spec) => void; issues: SpecIssue[]; errorAt: ErrorAt }) {
  const t = useT()
  const setPorts = (change: Spec["ports"]) => onChange({ ...spec, ports: { ...spec.ports, ...change } })
  const unknown = issues.filter((i) => i.kind === "unknown")
  const reservedError = errorAt("ports", "reserved") ?? issues.find((i) => i.at[0] === "ports" && i.at[1] === "reserved")?.message ?? null
  const kept: { at: string[]; value: unknown; note: string }[] = [
    { at: ["ports", "services"], value: spec.ports?.services, note: t("按模块名称指定的端口") },
    { at: ["bait"], value: spec.bait, note: t("单独列出的诱饵文件") },
    { at: ["persona", "overrides"], value: spec.persona?.overrides, note: t("替换画像中的单个值") },
  ].filter((k) => k.value !== undefined)

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        <NumberField label={t("起始端口")} yamlKey="ports.basePort" value={spec.ports?.basePort} onChange={(basePort) => setPorts({ basePort })} error={errorAt("ports", "basePort")} hint={t("没有设置端口的服务从这里开始依次使用端口；留空则使用各模块的常用端口")} />
        <LinesField
          label={t("保留端口")}
          yamlKey="ports.reserved"
          rows={3}
          value={spec.ports?.reserved?.map(String)}
          // Text that is not a number stays, so that it can be corrected.
          onChange={(lines) => setPorts({ reserved: lines?.map((l) => (/^\d+$/.test(l.trim()) ? Number(l) : l)) as number[] | undefined })}
          error={reservedError}
          hint={t("每行一个。任何诱饵都不会使用这些端口；2112 到 2117 始终保留")}
        />
      </div>
      {kept.map(({ at, value, note }) => (
        <ReadOnly key={at.join(".")} path={at.join(".")} note={note} onRemove={() => onChange(without(spec, at))}>
          <pre className="max-h-60 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap">
            <Printable text={shown(YAML.stringify(value, { aliasDuplicateObjects: false }).trimEnd())} multiline />
          </pre>
          {issues.filter((i) => i.kind !== "unknown" && pointer(i.at).startsWith(`${pointer(at)}/`)).map((i, j) => (
            <p key={j} className="text-xs text-destructive"><Printable text={shown(`${pointer(i.at)}: ${i.message}`)} /></p>
          ))}
        </ReadOnly>
      ))}
      {unknown.map((i) => (
        <ReadOnly key={pointer(i.at)} path={pointer(i.at)} note={t("gideon 不支持此字段，带有它的配置无法保存。这里不显示它的值，因为可能是密钥。")} onRemove={() => onChange(without(spec, i.at))} />
      ))}
    </div>
  )
}

function ReadOnly({ path, note, onRemove, children }: { path: string; note: string; onRemove: () => void; children?: React.ReactNode }) {
  const t = useT()
  return (
    <div className="grid gap-2 rounded-lg border border-dashed p-3">
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-1">
          <code className="text-xs break-all"><Printable text={shown(path)} /></code>
          <p className="text-xs text-muted-foreground">{note}</p>
        </div>
        <Button variant="ghost" size="sm" aria-label={t("移除 {path}", { path: shown(path) })} onClick={onRemove}><XIcon /> {t("移除")}</Button>
      </div>
      {children}
    </div>
  )
}
