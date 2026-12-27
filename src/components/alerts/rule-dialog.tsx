"use client"

import { useState } from "react"
import { FlaskConicalIcon, PlusIcon, XIcon } from "lucide-react"
import { Field, NumberField, SwitchField, TextField } from "@/components/form-fields"
import { SimpleSelect } from "@/components/simple-select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { MaskedInput } from "@/components/masked-input"
import { Label } from "@/components/ui/label"
import {
  ALERT_FIELDS,
  CONDITION_OPS,
  RULE_PRESETS,
  SEVERITIES,
  THRESHOLD_OPS,
  WINDOWS,
  describeRule,
  type AlertRule,
  type Channel,
  type Evaluation,
} from "@/lib/alerts/types"
import { api } from "@/lib/fetcher"
import { isMasked, shown } from "@/lib/mask"
import type { GideonEvent } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useT } from "@/components/i18n"
import type { T } from "@/lib/i18n"

const opts = <O extends { value: string; label: string }>(a: readonly O[], t: T) =>
  a.map(({ value, label }) => ({ value, label: t(label) }))

export function blankRule(channels: Channel[]): AlertRule {
  return {
    id: "",
    name: "",
    enabled: true,
    severity: "warning",
    conditions: [],
    window: "5m",
    thresholdOp: "gte",
    threshold: 1,
    groupBy: "SourceIp",
    intervalSeconds: 60,
    cooldownMinutes: 30,
    channels: channels.filter((c) => c.enabled).map((c) => c.id),
  }
}

type DryRun = Evaluation & { samples: GideonEvent[] }

export function RuleDialog({
  initial,
  channels,
  onClose,
  onSave,
}: {
  initial: AlertRule | null
  channels: Channel[]
  onClose: () => void
  onSave: (r: AlertRule) => Promise<void>
}) {
  return (
    <Dialog open={!!initial} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        {initial && <RuleForm key={initial.id || "new"} initial={initial} channels={channels} onClose={onClose} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  )
}

function RuleForm({
  initial,
  channels,
  onClose,
  onSave,
}: {
  initial: AlertRule
  channels: Channel[]
  onClose: () => void
  onSave: (r: AlertRule) => Promise<void>
}) {
  const t = useT()
  const FIELD_OPTS = opts(ALERT_FIELDS, t)
  const GROUP_OPTS = [{ value: "none", label: t("不分组（整体计数）") }, ...FIELD_OPTS]
  const [rule, setRule] = useState<AlertRule>(initial)
  const [dry, setDry] = useState<DryRun | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const set = <K extends keyof AlertRule>(k: K, v: AlertRule[K]) => setRule((r) => ({ ...r, [k]: v }))
  const isNew = !initial.id
  const groupedLess = !!rule.groupBy && (rule.thresholdOp === "lt" || rule.thresholdOp === "lte")

  const dryRun = async () => {
    setTesting(true)
    try {
      setDry(await api<DryRun>("/api/alerts/test-rule", { method: "POST", body: JSON.stringify(rule) }))
    } catch (e) {
      setDry({ groups: [], firing: [], samples: [], error: (e as Error).message })
    } finally {
      setTesting(false)
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      await onSave(rule)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t(isNew ? "新建告警规则" : "编辑告警规则")}</DialogTitle>
        <DialogDescription>{shown(describeRule(rule, t))}</DialogDescription>
      </DialogHeader>

      <div className="grid gap-5">
        {isNew && (
          <div className="grid gap-1.5">
            <Label>{t("从模板开始")}</Label>
            <SimpleSelect
              value=""
              placeholder={t("选择常用规则模板…")}
              onChange={(v) => {
                const p = RULE_PRESETS[Number(v)]
                if (p) setRule((r) => ({ ...r, ...structuredClone(p.rule), name: t(p.rule.name) }))
              }}
              options={RULE_PRESETS.map((p, i) => ({ value: String(i), label: t(p.label) }))}
            />
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-[1fr_10rem]">
          <TextField label={t("规则名称")} value={rule.name} onChange={(v) => set("name", v ?? "")} placeholder={t("例如：攻击者登录成功")} />
          <Field label={t("级别")}>
            {() => <SimpleSelect value={rule.severity} onChange={(v) => set("severity", v as AlertRule["severity"])} options={opts(SEVERITIES, t)} />}
          </Field>
        </div>

        <div className="grid gap-2">
          <Label>{t("匹配条件（全部满足）")}</Label>
          {rule.conditions.length === 0 && <p className="text-xs text-muted-foreground">{t("没有条件：统计所有事件")}</p>}
          {rule.conditions.map((c, i) => {
            const update = (patch: Partial<typeof c>) =>
              set("conditions", rule.conditions.map((x, j) => (j === i ? { ...x, ...patch } : x)))
            let reError: string | null = null
            if ((c.op === "regex" || c.op === "not_regex") && !isMasked(c.value)) {
              try {
                new RegExp(c.value)
              } catch (e) {
                reError = (e as Error).message
              }
            }
            return (
              <div key={i} className="grid gap-1">
                <div className="flex gap-2">
                  <SimpleSelect className="w-36 shrink-0" value={c.field} onChange={(v) => update({ field: v as typeof c.field })} options={FIELD_OPTS} />
                  <SimpleSelect className="w-32 shrink-0" value={c.op} onChange={(v) => update({ op: v as typeof c.op })} options={opts(CONDITION_OPS, t)} />
                  {c.op !== "not_empty" && (
                    <MaskedInput
                      className={cn("font-mono text-xs", reError && "border-destructive")}
                      value={c.value}
                      placeholder={c.op.includes("regex") ? "(wget|curl)\\s" : t("值")}
                      onChange={(value) => update({ value })}
                    />
                  )}
                  <Button variant="ghost" size="icon" className="ml-auto" onClick={() => set("conditions", rule.conditions.filter((_, j) => j !== i))} aria-label={t("删除条件")}>
                    <XIcon />
                  </Button>
                </div>
                {reError && <p className="text-xs text-destructive">{t("正则无效：{error}", { error: reError })}</p>}
              </div>
            )
          })}
          <Button
            variant="outline"
            size="sm"
            className="justify-self-start"
            onClick={() => set("conditions", [...rule.conditions, { field: "Protocol", op: "eq", value: "SSH" }])}
          >
            <PlusIcon /> {t("添加条件")}
          </Button>
        </div>

        <div className="grid gap-4 md:grid-cols-4">
          <Field label={t("时间窗口")}>
            {() => <SimpleSelect value={rule.window} onChange={(v) => set("window", v as AlertRule["window"])} options={opts(WINDOWS, t)} />}
          </Field>
          <Field label={t("分组")}>
            {() => (
              <SimpleSelect
                value={rule.groupBy ?? "none"}
                onChange={(v) => set("groupBy", v === "none" ? null : (v as AlertRule["groupBy"]))}
                options={GROUP_OPTS}
              />
            )}
          </Field>
          <Field label={t("阈值条件")} error={groupedLess ? t("分组时只能用 ≥ / >") : null}>
            {() => <SimpleSelect value={rule.thresholdOp} onChange={(v) => set("thresholdOp", v as AlertRule["thresholdOp"])} options={THRESHOLD_OPS.map((o) => ({ value: o.value, label: t("计数 {op}", { op: o.label }) }))} />}
          </Field>
          <NumberField label={t("阈值")} value={rule.threshold} onChange={(v) => set("threshold", v ?? 0)} />
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <NumberField label={t("检查间隔（秒）")} hint={t("最小 15 秒")} value={rule.intervalSeconds} onChange={(v) => set("intervalSeconds", v ?? 60)} />
          <NumberField
            label={t("冷却时间（分钟）")}
            hint={t(rule.groupBy ? "同一分组在冷却期内不重复通知" : "冷却期内不重复通知")}
            value={rule.cooldownMinutes}
            onChange={(v) => set("cooldownMinutes", v ?? 0)}
          />
        </div>

        <div className="grid gap-2">
          <Label>{t("通知渠道")}</Label>
          {channels.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("还没有通知渠道，请先在「通知渠道」中添加 Webhook。触发记录仍会写入告警历史。")}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {channels.map((c) => {
                const on = rule.channels.includes(c.id)
                return (
                  <Button
                    key={c.id}
                    size="sm"
                    variant={on ? "default" : "outline"}
                    onClick={() => set("channels", on ? rule.channels.filter((x) => x !== c.id) : [...rule.channels, c.id])}
                  >
                    {shown(c.name)}
                    {!c.enabled && <span className="text-xs opacity-70">{t("（已停用）")}</span>}
                  </Button>
                )
              })}
            </div>
          )}
        </div>

        <SwitchField label={t("启用规则")} checked={rule.enabled} onChange={(v) => set("enabled", v)} />

        {dry && <DryRunResult rule={rule} dry={dry} t={t} />}
      </div>

      <DialogFooter className="sm:justify-between">
        <Button variant="outline" onClick={dryRun} disabled={testing || groupedLess}>
          <FlaskConicalIcon /> {t(testing ? "运行中…" : "试运行")}
        </Button>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button onClick={save} disabled={saving || groupedLess}>
            {t("保存")}
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}

function DryRunResult({ rule, dry, t }: { rule: AlertRule; dry: DryRun; t: T }) {
  if (dry.error) return <p className="rounded-lg border border-destructive/50 p-3 text-xs text-destructive">{shown(dry.error)}</p>
  const firing = new Set(dry.firing.map((f) => f.key))
  return (
    <div className="grid gap-3 rounded-lg border bg-muted/40 p-3 text-xs">
      <div className="flex items-center gap-2">
        <span className="font-medium">{t("试运行结果")}</span>
        {dry.firing.length ? (
          <Badge variant="destructive">{rule.groupBy ? t("现在会触发 {n} 个分组", { n: dry.firing.length }) : t("现在会触发")}</Badge>
        ) : (
          <Badge variant="outline">{t("现在不会触发")}</Badge>
        )}
      </div>
      {dry.query && <code className="block break-all text-muted-foreground">{shown(dry.query)}</code>}
      <ul className="grid gap-0.5">
        {dry.groups.slice(0, 10).map((g) => (
          <li key={g.key} className="flex justify-between gap-4 font-mono">
            <span className={cn("truncate", firing.has(g.key) && "font-semibold")}>
              {firing.has(g.key) ? "● " : "○ "}
              {rule.groupBy ? g.key || t("(空)") : t("总计")}
            </span>
            <span className="tabular-nums">{g.count}</span>
          </li>
        ))}
        {dry.groups.length === 0 && <li className="text-muted-foreground">{t("窗口内没有匹配的事件")}</li>}
      </ul>
      {dry.samples.length > 0 && (
        <div className="grid gap-0.5">
          <span className="text-muted-foreground">{t("示例事件")}</span>
          {dry.samples.map((e, i) => (
            <code key={i} className="truncate">
              {e.DateTime} {e.Protocol} {e.SourceIp} {e.Command || e.RequestURI || `${e.User} / ${e.Password}`}
            </code>
          ))}
        </div>
      )}
    </div>
  )
}
