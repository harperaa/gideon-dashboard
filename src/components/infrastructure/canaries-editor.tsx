"use client"

import { PlusIcon, Trash2Icon } from "lucide-react"
import { Field, TextField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import type { ErrorAt } from "@/components/infrastructure/modules-editor"
import { SimpleSelect } from "@/components/simple-select"
import { Button } from "@/components/ui/button"
import { CANARY_TYPES, type Canary } from "@/lib/canary"
import { useApi } from "@/lib/fetcher"
import { INFRA_MODULES } from "@/lib/infra/modules"
import { entryName, labelId, type CanaryRef, type Spec } from "@/lib/infra/spec"
import { isMasked, shown } from "@/lib/mask"

/** References to canaries by ID or label. There is no field for a value on purpose. */
export function CanariesEditor({ spec, onChange, errorAt }: { spec: Spec; onChange: (s: Spec) => void; errorAt: ErrorAt }) {
  const t = useT()
  const { data: status } = useApi<{ ready: boolean }>("/api/canaries/status")
  const { data, error } = useApi<{ canaries: Canary[] }>(status?.ready ? "/api/canaries" : null)
  const registered = data?.canaries ?? []
  // A revoked canary no longer belongs in new bait.
  const usable = registered.filter((c) => !c.revokedAt)
  const canaries = spec.canaries ?? []
  const setAll = (next: CanaryRef[]) => onChange({ ...spec, canaries: next.length ? next : undefined })
  const holders = [...new Set((spec.modules ?? []).filter((m) => INFRA_MODULES.get(m.module ?? "")?.bait).map(entryName))]

  return (
    <div className="grid gap-3">
      {errorAt("canaries") && <p role="alert" className="text-xs text-destructive">{errorAt("canaries")}</p>}
      {error && <p className="text-xs text-muted-foreground">{t("无法读取已有的诱饵令牌，请直接输入 ID：{error}", { error: t(error) })}</p>}
      {canaries.map((c, i) => {
        const set = (change: CanaryRef) => setAll(canaries.map((x, j) => (j === i ? { ...x, ...change } : x)))
        const at: ErrorAt = (...rest) => errorAt("canaries", i, ...rest)
        // An empty text stays set, so that the choice between the two does not jump back.
        const byLabel = c.label !== undefined && c.id === undefined
        const services = c.service && !holders.includes(c.service) ? [...holders, c.service] : holders
        // The ID made from a masked label is not known here.
        const id = !byLabel ? c.id : isMasked(c.label) ? undefined : labelId(c.label!)
        const known = registered.find((x) => x.id === id)
        const note = known?.revokedAt
          ? t("此诱饵令牌已撤销")
          : known && c.type && known.type !== c.type
            ? t("已有此 ID 的诱饵令牌，但类型是 {type}", { type: known.type })
            : undefined
        return (
          <div key={i} className="grid gap-3 rounded-lg border p-3">
            <div className="grid items-start gap-3 md:grid-cols-[10rem_1fr_auto]">
              <Field label={t("引用方式")} error={at()}>
                {(field) => (
                  <SimpleSelect
                    id={field}
                    value={byLabel ? "label" : "id"}
                    options={[{ value: "id", label: "ID" }, { value: "label", label: t("标签") }]}
                    onChange={(v) => {
                      const text = c.id ?? c.label ?? ""
                      set(v === "label" ? { id: undefined, label: text } : { id: isMasked(text) ? "" : labelId(text), label: undefined })
                    }}
                  />
                )}
              </Field>
              {byLabel ? (
                <TextField label={t("标签")} yamlKey="label" value={c.label} onChange={(v) => set({ label: v ?? "" })} placeholder="App database" error={at("label")} hint={note ?? (c.label && !isMasked(c.label) ? t("ID：{id}", { id: id || "—" }) : undefined)} />
              ) : (
                <div className="grid gap-3">
                  {usable.length > 0 && (
                    <Field label={t("已有的诱饵令牌")}>
                      {(field) => (
                        <SimpleSelect
                          id={field}
                          value={usable.some((x) => x.id === c.id) ? c.id! : ""}
                          placeholder={t("选择，或在下面输入 ID")}
                          options={usable.map((x) => ({ value: x.id, label: `${x.id} · ${x.type}` }))}
                          onChange={(v) => set({ id: v, type: usable.find((x) => x.id === v)?.type })}
                        />
                      )}
                    </Field>
                  )}
                  <TextField label="ID" yamlKey="id" mono value={c.id} onChange={(v) => set({ id: v ?? "" })} placeholder="app-database" error={at("id")} hint={note} />
                </div>
              )}
              <Button variant="ghost" size="icon-sm" className="md:mt-6" aria-label={t("删除诱饵令牌引用 {n}", { n: i + 1 })} onClick={() => setAll(canaries.filter((_, j) => j !== i))}>
                <Trash2Icon className="text-destructive" />
              </Button>
            </div>
            <div className="grid items-start gap-3 md:grid-cols-3">
              <Field label={t("类型")} yamlKey="type" error={at("type")}>
                {(field) => (
                  <SimpleSelect
                    id={field}
                    value={c.type ?? ""}
                    placeholder={t("选择类型")}
                    options={[
                      ...Object.entries(CANARY_TYPES).map(([value, label]) => ({ value, label: `${t(label)} (${value})` })),
                      ...(c.type && !Object.hasOwn(CANARY_TYPES, c.type) ? [{ value: c.type, label: shown(c.type) }] : []),
                    ]}
                    onChange={(type) => set({ type })}
                  />
                )}
              </Field>
              <Field label={t("放置在")} yamlKey="service" error={at("service")} hint={holders.length ? undefined : t("需要先添加 HTTP 或 FTP 模块")}>
                {(field) => <SimpleSelect id={field} value={c.service ?? ""} placeholder={t("选择模块")} options={services.map((value) => ({ value, label: shown(value) }))} onChange={(service) => set({ service })} />}
              </Field>
              <TextField label={t("路径")} yamlKey="path" mono value={c.path} onChange={(path) => set({ path })} placeholder="/it/access.txt" error={at("path")} />
            </div>
          </div>
        )
      })}
      <Button variant="outline" className="justify-self-start" disabled={canaries.length >= 100} onClick={() => setAll([...canaries, { id: "", type: "credential" }])}>
        <PlusIcon /> {t("添加诱饵令牌引用")}
      </Button>
    </div>
  )
}
