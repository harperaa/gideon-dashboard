"use client"

import { Field, LinesField, NumberField, SecretField, SwitchField, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { SimpleSelect } from "@/components/simple-select"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { getSetting, type CoreField, type CoreProblem, type CoreSection, type EnvOnlyKey } from "@/lib/core-fields"
import { isSecretStatus } from "@/lib/secrets"
import type { SecretStatus } from "@/lib/types"

interface FormProps {
  core: unknown
  problems: CoreProblem[]
  /** Which env-only secrets gideon's env file defines; null when unknown. */
  envKeys: Record<EnvOnlyKey, boolean> | null
  onChange: (path: string, value: unknown) => void
}

/** One feature of gideon.yaml. While it is off, only its switch and secrets are shown. */
export function CoreSectionCard({ section, ...form }: FormProps & { section: CoreSection }) {
  const t = useT()
  const [main, ...rest] = section.fields
  const enabled = main.kind === "switch" && getSetting(form.core, main.path) === true
  const shown = enabled ? rest : rest.filter((f) => f.kind === "secret" || f.kind === "env")
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(section.title)}</CardTitle>
        <CardDescription>{t(section.description)}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2">
        {[main, ...shown].map((f) => (
          <div key={f.kind === "env" ? f.variable : f.path} className={f.kind === "switch" || f.kind === "lines" ? "md:col-span-2" : undefined}>
            <CoreFieldInput field={f} {...form} />
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function CoreFieldInput({ field, core, problems, envKeys, onChange }: FormProps & { field: CoreField }) {
  const t = useT()
  const label = t(field.label)
  if (field.kind === "env") {
    const { variable } = field
    const status: SecretStatus = envKeys?.[variable] ? { set: true, source: "env", var: variable } : { set: false }
    return <SecretField label={label} yamlKey={variable} status={envKeys ? status : "server"} />
  }

  const { path } = field
  const value = getSetting(core, path)
  // Also an ordinary setting that was hidden, such as a URL with credentials.
  if (field.kind === "secret" || isSecretStatus(value)) {
    return <SecretField label={label} yamlKey={path} status={isSecretStatus(value) ? value : undefined} />
  }

  const problem = problems.find((p) => p.path === path)
  const props = {
    label,
    yamlKey: path,
    hint: field.hint && t(field.hint),
    placeholder: field.placeholder,
    error: problem && t(problem.message, problem.vars),
    onChange: (v: unknown) => onChange(path, v),
  }
  const text = typeof value === "string" || typeof value === "number" ? String(value) : undefined
  switch (field.kind) {
    case "switch":
      return <SwitchField label={label} yamlKey={path} hint={props.hint} checked={value === true} onChange={props.onChange} />
    case "number":
      return <NumberField {...props} value={value as number | undefined} />
    case "lines":
      return <LinesField {...props} value={Array.isArray(value) ? value.map(String) : undefined} />
    case "select":
      return (
        <Field {...props}>
          {(id) => (
            <SimpleSelect
              id={id}
              value={text || field.options[0].value}
              onChange={props.onChange}
              options={field.options.map((o) => ({ ...o, label: t(o.label) }))}
            />
          )}
        </Field>
      )
    default:
      return <TextField {...props} mono value={text} />
  }
}
