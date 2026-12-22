"use client"

import type { EditorProps } from "@/components/decoys/content-panel"
import { TextAreaField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { byteLength, CONTENT_LIMITS, handlerError, usesHandler, type ResponseEdit } from "@/lib/decoys/content"
import type { Command } from "@/lib/types"

/** Changed handlers by rule: its position, or "fallback". */
export type ResponseDraft = Record<string, ResponseEdit>

export const responseUpdate = (draft: ResponseDraft) => ({ responses: Object.values(draft) })
export const responseInvalid = (draft: ResponseDraft) => Object.values(draft).some((e) => handlerError(e.handler))

/** The response bodies of an HTTP service. Matching, status and headers are edited in the service editor. */
export function HttpResponsesEditor({ config, draft, onDraft }: EditorProps<ResponseDraft>) {
  const t = useT()
  const rules: { rule: ResponseEdit["rule"]; command: Command }[] = (config.commands ?? []).map((command, rule) => ({ rule, command }))
  if (config.fallbackCommand) rules.push({ rule: "fallback", command: config.fallbackCommand })

  const change = ({ rule, command }: (typeof rules)[number], handler: string | undefined) => {
    const was = draft?.[rule] ? draft[rule].was : command.handler
    const next = { ...draft }
    if ((handler ?? "") === (was ?? "")) delete next[rule]
    else next[rule] = { rule, regex: draft?.[rule] ? draft[rule].regex : command.regex, was, handler }
    onDraft(Object.keys(next).length ? next : undefined)
  }

  if (!rules.length) return <p className="text-sm text-muted-foreground">{t("此服务没有响应规则")}</p>
  return (
    <Accordion multiple className="rounded-lg border">
      {rules.map((r) => {
        const { rule, command: c } = r
        const edit = draft?.[rule]
        const handler = edit ? edit.handler : c.handler
        return (
          <AccordionItem key={rule} value={String(rule)} className="px-3">
            <AccordionTrigger className="min-w-0 gap-2 hover:no-underline">
              <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                {rule === "fallback" ? t("兜底响应") : <code className="min-w-0 break-all"><Printable text={c.regex} /></code>}
                {c.methods?.map((m) => <Badge key={m} variant="outline">{m}</Badge>)}
                {c.statusCode != null && <Badge variant="outline">{c.statusCode}</Badge>}
                {c.plugin && <Badge variant="secondary">{c.plugin}</Badge>}
                {edit && <Badge>{t("已修改")}</Badge>}
              </span>
            </AccordionTrigger>
            <AccordionContent className="pb-4">
              {usesHandler(c) ? (
                <TextAreaField
                  label={t("响应体")}
                  yamlKey="handler"
                  rows={12}
                  value={handler}
                  onChange={(v) => change(r, v)}
                  error={handlerError(handler, t)}
                  hint={t("{n} / {max} 字节", { n: byteLength(handler), max: CONTENT_LIMITS.handlerBytes })}
                />
              ) : (
                <p className="text-xs text-muted-foreground">{t("响应由插件 {plugin} 生成", { plugin: c.plugin ?? "" })}</p>
              )}
            </AccordionContent>
          </AccordionItem>
        )
      })}
    </Accordion>
  )
}
