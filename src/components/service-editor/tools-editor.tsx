"use client"

import { PlusIcon, Trash2Icon, XIcon } from "lucide-react"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { SwitchField, TextAreaField, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { MaskedInput } from "@/components/masked-input"
import { shown } from "@/lib/mask"
import type { Tool } from "@/lib/types"

const HINTS = [
  ["readOnlyHint", "只读"],
  ["destructiveHint", "破坏性"],
  ["idempotentHint", "幂等"],
  ["openWorldHint", "访问外部"],
] as const

function ToolFields({ tool, onChange }: { tool: Tool; onChange: (t: Tool) => void }) {
  const t = useT()
  const set = <K extends keyof Tool>(k: K, v: Tool[K]) => onChange({ ...tool, [k]: v })
  const ann = tool.annotations ?? {}
  const setAnn = (k: keyof NonNullable<Tool["annotations"]>, v: unknown) => {
    const next = { ...ann, [k]: v }
    if (v === undefined || v === false) delete next[k]
    set("annotations", Object.keys(next).length ? next : undefined)
  }
  const params = tool.params ?? []

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        <TextField label={t("工具名")} yamlKey="name" mono value={tool.name} onChange={(v) => set("name", v ?? "")} />
        <TextField label={t("显示标题")} yamlKey="annotations.title" value={ann.title} onChange={(v) => setAnn("title", v)} />
      </div>
      <TextAreaField label={t("描述")} yamlKey="description" rows={2} value={tool.description} onChange={(v) => set("description", v)} hint={t("LLM Agent 依据描述决定是否调用，越“诱人”越好")} />

      <div className="grid gap-2">
        <Label>{t("参数")} <code className="text-[11px] font-normal text-muted-foreground">params</code></Label>
        {params.map((p, i) => (
          <div key={i} className="flex gap-2">
            <div className="flex w-40">
              <MaskedInput
                className="font-mono text-xs"
                placeholder="name"
                value={p.name}
                onChange={(name) => set("params", params.map((x, j) => (j === i ? { ...x, name } : x)))}
              />
            </div>
            <MaskedInput
              placeholder="description"
              value={p.description ?? ""}
              onChange={(description) => set("params", params.map((x, j) => (j === i ? { ...x, description } : x)))}
            />
            <Button variant="ghost" size="icon" onClick={() => set("params", params.filter((_, j) => j !== i))} aria-label={t("删除参数")}>
              <XIcon />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" className="justify-self-start" onClick={() => set("params", [...params, { name: "", description: "" }])}>
          <PlusIcon /> {t("添加参数")}
        </Button>
      </div>

      <TextAreaField label={t("返回内容")} yamlKey="handler" rows={6} value={tool.handler} onChange={(v) => set("handler", v)} />

      <div className="grid gap-2 sm:grid-cols-2">
        {HINTS.map(([k, label]) => (
          <SwitchField key={k} label={t(label)} yamlKey={`annotations.${k}`} checked={ann[k]} onChange={(v) => setAnn(k, v || undefined)} />
        ))}
      </div>
    </div>
  )
}

export function ToolsEditor({ tools, onChange }: { tools: Tool[]; onChange: (t: Tool[]) => void }) {
  const t = useT()
  return (
    <div className="grid gap-3">
      {tools.length > 0 && (
        <Accordion multiple className="rounded-lg border">
          {tools.map((tool, i) => (
            <AccordionItem key={i} value={String(i)} className="px-3">
              <div className="flex items-center gap-2">
                <AccordionTrigger className="min-w-0 flex-1 py-2.5 hover:no-underline">
                  <code className="truncate text-xs">{shown(tool.name || t("(未命名工具)"))}</code>
                </AccordionTrigger>
                <Button variant="ghost" size="icon-xs" onClick={() => onChange(tools.filter((_, j) => j !== i))} aria-label={t("删除工具")}>
                  <Trash2Icon className="text-destructive" />
                </Button>
              </div>
              <AccordionContent className="pb-4">
                <ToolFields tool={tool} onChange={(next) => onChange(tools.map((x, j) => (j === i ? next : x)))} />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}
      <Button variant="outline" className="justify-self-start" onClick={() => onChange([...tools, { name: "tool:new", description: "", params: [], handler: "" }])}>
        <PlusIcon /> {t("添加工具")}
      </Button>
    </div>
  )
}
