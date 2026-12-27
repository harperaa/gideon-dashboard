"use client"

import { BaitSelect } from "@/components/decoys/bait-select"
import type { EditorProps } from "@/components/decoys/content-panel"
import { TextAreaField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { byteLength, CONTENT_LIMITS, handlerError, usesHandler, type ResponseEdit } from "@/lib/decoys/content"
import { shown } from "@/lib/mask"
import type { Command } from "@/lib/types"

/** Changed responses by rule: its position, or "fallback". */
export type ResponseDraft = Record<string, ResponseEdit>

export const responseUpdate = (draft: ResponseDraft) => ({ responses: Object.values(draft) })
export const responseInvalid = (draft: ResponseDraft) => Object.values(draft).some((e) => handlerError(e.handler))

/** The response bodies of an HTTP service. Matching, status and headers are edited in the service editor. */
export function HttpResponsesEditor({ config, draft, onDraft }: EditorProps<ResponseDraft>) {
  const t = useT()
  const rules: { rule: ResponseEdit["rule"]; command: Command }[] = (config.commands ?? []).map((command, rule) => ({ rule, command }))
  if (config.fallbackCommand) rules.push({ rule: "fallback", command: config.fallbackCommand })

  const loaded = ({ rule, command: c }: (typeof rules)[number]) => draft?.[rule] ?? { regex: c.regex, was: c.handler, wasBait: c.bait }
  const change = (r: (typeof rules)[number], { handler, bait }: Pick<ResponseEdit, "handler" | "bait">) => {
    const { regex, was, wasBait } = loaded(r)
    const next = { ...draft }
    if ((handler ?? "") === (was ?? "") && (bait ?? "") === (wasBait ?? "")) delete next[r.rule]
    else next[r.rule] = { rule: r.rule, regex, was, wasBait, handler, bait }
    onDraft(Object.keys(next).length ? next : undefined)
  }

  if (!rules.length) return <p className="text-sm text-muted-foreground">{t("此服务没有响应规则")}</p>
  return (
    <Accordion multiple className="rounded-lg border">
      {rules.map((r) => {
        const { rule, command: c } = r
        const edit = draft?.[rule]
        const { handler, bait } = edit ?? c
        return (
          <AccordionItem key={rule} value={String(rule)} className="px-3">
            <AccordionTrigger className="min-w-0 gap-2 hover:no-underline">
              <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                {rule === "fallback" ? t("兜底响应") : <code className="min-w-0 break-all"><Printable text={shown(c.regex ?? "")} /></code>}
                {c.methods?.map((m) => <Badge key={m} variant="outline">{m}</Badge>)}
                {c.statusCode != null && <Badge variant="outline">{c.statusCode}</Badge>}
                {c.plugin && <Badge variant="secondary">{c.plugin}</Badge>}
                {bait && <Badge variant="secondary">{t("诱饵模板")}: <Printable text={shown(String(bait))} /></Badge>}
                {edit && <Badge>{t("已修改")}</Badge>}
              </span>
            </AccordionTrigger>
            <AccordionContent className="grid gap-4 pb-4">
              {!c.plugin && (
                // A template replaces the body; without one, the body the rule had comes back.
                <BaitSelect value={bait} onChange={(v) => change(r, v ? { bait: v } : { handler: loaded(r).was })} />
              )}
              {bait ? null : usesHandler(c) ? (
                <TextAreaField
                  label={t("响应体")}
                  yamlKey="handler"
                  rows={12}
                  value={handler}
                  onChange={(v) => change(r, { handler: v })}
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
