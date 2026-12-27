"use client"

import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { SimpleSelect } from "@/components/simple-select"
import {
  LinesField,
  NumberField,
  SwitchField,
  TextAreaField,
  TextField,
} from "@/components/form-fields"
import type { Command } from "@/lib/types"
import { useT } from "@/components/i18n"
import type { T } from "@/lib/i18n"
import { shown } from "@/lib/mask"
import { LLM_PLUGIN, MAZE_PLUGIN } from "@/lib/protocols"
import { cn } from "@/lib/utils"
import { goRegexError, intError, RULE_SEVERITIES, severityError } from "@/lib/validate"

const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
const PLUGINS = [
  { value: "none", label: "静态响应 (handler)" },
  { value: LLM_PLUGIN, label: "LLMHoneypot (大模型生成)" },
  { value: MAZE_PLUGIN, label: "MazeHoneypot (目录迷宫)" },
]
/** The option for a rule with a bait template; not a possible plugin name. */
const BAIT = ":bait"
const SEVERITY_LABELS: Record<(typeof RULE_SEVERITIES)[number], string> = { low: "低", medium: "中", high: "高" }

export function CommandFields({
  cmd,
  onChange,
  protocol,
  withRegex = true,
}: {
  cmd: Command
  onChange: (c: Command) => void
  protocol: string
  withRegex?: boolean
}) {
  const t = useT()
  const set = <K extends keyof Command>(k: K, v: Command[K]) => onChange({ ...cmd, [k]: v })
  const isHttp = protocol === "http"
  const maze = cmd.plugin === MAZE_PLUGIN
  const plugins = PLUGINS.filter((x) => x.value !== MAZE_PLUGIN || isHttp || maze).map((x) => ({ ...x, label: t(x.label) }))
  // A compiled-in plugin the dashboard does not know stays selectable.
  if (cmd.plugin && !plugins.some((x) => x.value === cmd.plugin)) plugins.push({ value: cmd.plugin, label: cmd.plugin })
  // Templates are chosen on the Decoy Content page; here one can only be kept or replaced.
  const bait = cmd.bait ? shown(String(cmd.bait)) : ""
  if (bait) plugins.push({ value: BAIT, label: t("诱饵模板：{name}", { name: bait }) })
  const severities = [
    { value: "none", label: t("未分级") },
    ...RULE_SEVERITIES.map((value) => ({ value: value as string, label: `${t(SEVERITY_LABELS[value])} (${value})` })),
  ]
  const badSeverity = severityError(cmd.severity, t)
  if (cmd.severity && badSeverity) severities.push({ value: cmd.severity, label: cmd.severity })

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-[1fr_16rem]">
        {withRegex ? (
          <TextField
            label={t("匹配正则")}
            yamlKey="regex"
            mono
            value={cmd.regex}
            onChange={(v) => set("regex", v)}
            placeholder={isHttp ? "^/admin(/.*)?$" : "^ls( -la)?$"}
            error={goRegexError(cmd.regex, t)}
            hint={isHttp ? t("匹配请求 URI（含查询串）") : t("匹配攻击者输入的命令")}
          />
        ) : (
          <div />
        )}
        <div className="grid gap-1.5">
          <Label>{t("响应方式")} <code className="text-[11px] font-normal text-muted-foreground">plugin</code></Label>
          <SimpleSelect
            value={bait ? BAIT : cmd.plugin ?? "none"}
            onChange={(v) => v !== BAIT && onChange({ ...cmd, plugin: v === "none" ? undefined : v, bait: undefined })}
            options={plugins}
          />
          {bait && <p className="text-xs text-muted-foreground">{t("使用诱饵模板 {name}。在「诱饵内容」页面更换模板。", { name: bait })}</p>}
          {maze && (
            <p className={cn("text-xs", isHttp ? "text-muted-foreground" : "text-destructive")}>
              {isHttp ? t("自动生成无尽的目录列表；页脚使用上方的服务器版本和主机名") : t("MazeHoneypot 只能用于 HTTP")}
            </p>
          )}
        </div>
      </div>

      {isHttp && (
        <div className="grid gap-4 md:grid-cols-[1fr_10rem]">
          <div className="grid gap-1.5">
            <Label>
              {t("HTTP 方法")} <code className="text-[11px] font-normal text-muted-foreground">methods</code>
            </Label>
            <div className="flex flex-wrap gap-1.5">
              {HTTP_METHODS.map((m) => {
                const on = cmd.methods?.includes(m)
                return (
                  <Button
                    key={m}
                    type="button"
                    size="xs"
                    variant={on ? "default" : "outline"}
                    className="font-mono"
                    onClick={() => {
                      const next = on ? cmd.methods!.filter((x) => x !== m) : [...(cmd.methods ?? []), m]
                      set("methods", next.length ? next : undefined)
                    }}
                  >
                    {m}
                  </Button>
                )
              })}
            </div>
            <p className="text-xs text-muted-foreground">{t("不选表示匹配所有方法")}</p>
          </div>
          <NumberField label={t("状态码")} yamlKey="statusCode" value={cmd.statusCode} onChange={(v) => set("statusCode", v)} placeholder="200" error={intError(cmd.statusCode, t, 100, 599)} />
        </div>
      )}

      {cmd.plugin !== LLM_PLUGIN && !maze && !bait && (
        <TextAreaField
          label={isHttp ? t("响应体") : t("响应内容")}
          yamlKey="handler"
          rows={isHttp ? 6 : 3}
          value={cmd.handler}
          onChange={(v) => set("handler", v)}
          hint={protocol === "tcp" ? t("可用 \\xNN 表示二进制字节（配合 wireEncoding: latin1）") : undefined}
        />
      )}

      {isHttp && (
        <LinesField
          label={t("响应头")}
          yamlKey="headers"
          rows={3}
          value={cmd.headers}
          onChange={(v) => set("headers", v)}
          placeholder={"Content-Type: text/html\nServer: Apache/2.4.53 (Debian)"}
          hint={t("每行一个 Header: value")}
        />
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <TextField label={t("名称")} yamlKey="name" value={cmd.name} onChange={(v) => set("name", v)} hint={t("用于日志中标识该命令")} />
        <div className="grid content-start gap-1.5">
          <Label>{t("严重级别")} <code className="text-[11px] font-normal text-muted-foreground">severity</code></Label>
          <SimpleSelect
            value={cmd.severity ?? "none"}
            onChange={(v) => set("severity", v === "none" ? undefined : v)}
            options={severities}
          />
          <p className={cn("text-xs", badSeverity ? "text-destructive" : "text-muted-foreground")}>
            {badSeverity ?? t("写入命中该规则的每条事件")}
          </p>
        </div>
      </div>

      {protocol === "tcp" && (
        <SwitchField label={t("响应后断开")} yamlKey="closeAfter" checked={cmd.closeAfter} onChange={(v) => set("closeAfter", v || undefined)} />
      )}
    </div>
  )
}

function commandTitle(c: Command, protocol: string, t: T) {
  const parts = []
  if (protocol === "http" && c.methods?.length) parts.push(c.methods.join(","))
  parts.push(shown(String(c.regex || t("(空正则)"))))
  return parts.join(" ")
}

export function CommandsEditor({
  commands,
  onChange,
  protocol,
}: {
  commands: Command[]
  onChange: (c: Command[]) => void
  protocol: string
}) {
  const t = useT()
  const move = (i: number, d: number) => {
    const next = [...commands]
    ;[next[i], next[i + d]] = [next[i + d], next[i]]
    onChange(next)
  }

  return (
    <div className="grid grid-cols-1 gap-3">
      <p className="text-xs text-muted-foreground">
        {t("按顺序自上而下匹配，命中第一条即返回。通配规则（如 {example}）应放在最后。", { example: "^(.+)$" })}
      </p>
      {commands.length > 0 && (
        <Accordion multiple className="rounded-lg border">
          {commands.map((cmd, i) => (
            <AccordionItem key={i} value={String(i)} className="px-3">
              <div className="flex items-center gap-2">
                <span className="w-6 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                <AccordionTrigger className="min-w-0 flex-1 py-2.5 hover:no-underline">
                  <span className="flex min-w-0 items-center gap-2">
                    <code className={cn("truncate text-xs", goRegexError(cmd.regex) && "text-destructive")}>
                      {commandTitle(cmd, protocol, t)}
                    </code>
                    {cmd.plugin && (
                      <Badge variant="secondary" className="shrink-0">{cmd.plugin === LLM_PLUGIN ? "LLM" : cmd.plugin}</Badge>
                    )}
                    {cmd.severity && <Badge variant="outline" className="shrink-0">{cmd.severity}</Badge>}
                    {cmd.statusCode != null && <Badge variant="outline" className="shrink-0">{cmd.statusCode}</Badge>}
                  </span>
                </AccordionTrigger>
                <div className="flex shrink-0 gap-0.5">
                  <Button variant="ghost" size="icon-xs" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("上移")}>
                    <ArrowUpIcon />
                  </Button>
                  <Button variant="ghost" size="icon-xs" disabled={i === commands.length - 1} onClick={() => move(i, 1)} aria-label={t("下移")}>
                    <ArrowDownIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => onChange(commands.filter((_, j) => j !== i))}
                    aria-label={t("删除")}
                  >
                    <Trash2Icon className="text-destructive" />
                  </Button>
                </div>
              </div>
              <AccordionContent className="pb-4">
                <CommandFields
                  cmd={cmd}
                  protocol={protocol}
                  onChange={(c) => onChange(commands.map((x, j) => (j === i ? c : x)))}
                />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}
      <Button
        variant="outline"
        className="justify-self-start"
        onClick={() => onChange([...commands, protocol === "http" ? { regex: "", handler: "", statusCode: 200 } : { regex: "", handler: "" }])}
      >
        <PlusIcon /> {t("添加规则")}
      </Button>
    </div>
  )
}
