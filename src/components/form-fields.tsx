"use client"

import { useId } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { zh, type T } from "@/lib/i18n"
import type { SecretStatus } from "@/lib/types"
import { cn } from "@/lib/utils"

export function Field({
  label,
  yamlKey,
  hint,
  error,
  className,
  children,
}: {
  label: string
  yamlKey?: string
  hint?: React.ReactNode
  error?: string | null
  className?: string
  children: (id: string) => React.ReactNode
}) {
  const id = useId()
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label htmlFor={id} className="flex items-baseline gap-2">
        {label}
        {yamlKey && <code className="text-[11px] font-normal text-muted-foreground">{yamlKey}</code>}
      </Label>
      {children(id)}
      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : (
        hint && <p className="text-xs text-muted-foreground">{hint}</p>
      )}
    </div>
  )
}

export function TextField(props: {
  label: string
  yamlKey?: string
  hint?: React.ReactNode
  error?: string | null
  value: string | undefined
  onChange: (v: string | undefined) => void
  placeholder?: string
  type?: string
  mono?: boolean
  className?: string
}) {
  return (
    <Field {...props}>
      {(id) => (
        <Input
          id={id}
          type={props.type}
          value={props.value ?? ""}
          placeholder={props.placeholder}
          onChange={(e) => props.onChange(e.target.value === "" ? undefined : e.target.value)}
          className={cn(props.mono && "font-mono text-xs")}
          aria-invalid={!!props.error}
        />
      )}
    </Field>
  )
}

export function NumberField(props: {
  label: string
  yamlKey?: string
  hint?: React.ReactNode
  error?: string | null
  value: number | undefined
  onChange: (v: number | undefined) => void
  placeholder?: string
  className?: string
}) {
  return (
    <Field {...props}>
      {(id) => (
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          aria-invalid={!!props.error}
          value={props.value ?? ""}
          placeholder={props.placeholder}
          onChange={(e) => props.onChange(e.target.value === "" ? undefined : Number(e.target.value))}
        />
      )}
    </Field>
  )
}

export function TextAreaField(props: {
  label: string
  yamlKey?: string
  hint?: React.ReactNode
  error?: string | null
  value: string | undefined
  onChange: (v: string | undefined) => void
  placeholder?: string
  rows?: number
  className?: string
  disabled?: boolean
}) {
  return (
    <Field {...props}>
      {(id) => (
        <Textarea
          id={id}
          disabled={props.disabled}
          rows={props.rows ?? 4}
          aria-invalid={!!props.error}
          value={props.value ?? ""}
          placeholder={props.placeholder}
          onChange={(e) => props.onChange(e.target.value === "" ? undefined : e.target.value)}
          className="field-sizing-fixed font-mono text-xs"
        />
      )}
    </Field>
  )
}

/** Edits a string[] as one entry per line. */
export function LinesField(props: {
  label: string
  yamlKey?: string
  hint?: React.ReactNode
  error?: string | null
  value: string[] | undefined
  onChange: (v: string[] | undefined) => void
  placeholder?: string
  rows?: number
  className?: string
}) {
  return (
    <TextAreaField
      {...props}
      value={props.value?.join("\n")}
      onChange={(v) => {
        const lines = (v ?? "").split("\n")
        props.onChange(lines.length === 1 && lines[0] === "" ? undefined : lines)
      }}
    />
  )
}

export function SwitchField({
  label,
  yamlKey,
  hint,
  checked,
  onChange,
}: {
  label: string
  yamlKey?: string
  hint?: string
  checked: boolean | undefined
  onChange: (v: boolean) => void
}) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
      <div className="grid gap-1">
        <Label htmlFor={id} className="flex items-baseline gap-2">
          {label}
          {yamlKey && <code className="text-[11px] font-normal text-muted-foreground">{yamlKey}</code>}
        </Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={!!checked} onCheckedChange={onChange} />
    </div>
  )
}

/**
 * Read-only line for a secret: where it is set, never its value. "server" is for one
 * the dashboard can't look up.
 */
export function SecretField({ label, yamlKey, status }: { label: string; yamlKey: string; status: SecretStatus | "server" | undefined }) {
  const t = useT()
  let text = t("未设置")
  if (status === "server") text = t("在服务器上配置")
  else if (status?.set) {
    text = status.source === "env" ? t("通过环境变量 {var} 设置", { var: `\${${status.var}}` }) : t("已在配置文件中设置（隐藏）")
  }
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline gap-2 text-sm font-medium">
        {label}
        <code className="text-[11px] font-normal text-muted-foreground">{yamlKey}</code>
      </div>
      <p className="text-sm">{text}</p>
      <p className="text-xs text-muted-foreground">{t("此处不可编辑，请在服务器的环境变量文件中设置")}</p>
    </div>
  )
}

/** Client-side regex sanity check. Go RE2 differs slightly from JS, so this only warns. */
export function regexError(src: string | undefined, t: T = zh): string | null {
  if (!src) return null
  try {
    new RegExp(src)
    return null
  } catch (e) {
    return t("正则可能无效：{msg}", { msg: (e as Error).message })
  }
}
