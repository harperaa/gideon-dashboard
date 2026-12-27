"use client"

import { createContext, use } from "react"
import { Field } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { SimpleSelect } from "@/components/simple-select"
import type { BaitState } from "@/lib/bait/types"
import { shown } from "@/lib/mask"

/** The templates the editors offer; null until they are loaded. */
export const BaitContext = createContext<BaitState | null>(null)

/** Not a possible template name. */
const OWN = ":own"

/** Chooses between own content (undefined) and a bait template. */
export function BaitSelect({
  value,
  onChange,
  error,
}: {
  value: string | undefined
  onChange: (name: string | undefined) => void
  error?: string | null
}) {
  const t = useT()
  const bait = use(BaitContext)
  const options = [
    { value: OWN, label: t("自定义内容") },
    ...(bait?.templates ?? []).map(({ name, description }) => ({ value: name, label: `${name} · ${description}` })),
    ...(bait?.operator ?? []).map((name) => ({ value: name, label: t("{name} · 自己的模板", { name: shown(name) }) })),
  ]
  const current = value ? String(value) : OWN
  // A template the dashboard cannot see stays selected.
  if (!options.some((o) => o.value === current)) options.push({ value: current, label: shown(current) })
  return (
    <Field
      label={t("诱饵模板")}
      yamlKey="bait"
      error={error}
      hint={value ? t("gideon 启动时用模板生成内容；其中的密钥都是合成的") : t("可以让 gideon 用模板生成内容，代替自己填写")}
    >
      {(id) => <SimpleSelect id={id} value={current} options={options} onChange={(v) => onChange(v === OWN ? undefined : v)} />}
    </Field>
  )
}
