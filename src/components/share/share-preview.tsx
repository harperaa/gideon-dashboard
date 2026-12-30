"use client"

import { useState } from "react"
import Link from "next/link"
import { DownloadIcon, SendIcon } from "lucide-react"
import { toast } from "sonner"
import { Field, SwitchField } from "@/components/form-fields"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { SimpleSelect } from "@/components/simple-select"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/fetcher"
import { OPENCTI_PROBLEMS, OPENCTI_RESULTS, SHARING_BLOCKS } from "@/lib/opencti"
import { OTX_PROBLEMS } from "@/lib/otx"
import {
  INDICATOR_TYPES, IP_DAYS, LEFT_OUT, MAX_OPENCTI_SHARE, MIN_AGE_HOURS, NAME_LENGTH, OPENCTI_STOPS, PUBLIC_TLPS, SHARE_TEXT, TLPS,
  type LeftOut, type OpenctiOffer, type OpenctiShared, type ShareChoice, type SharePreview, type ShareResult, type ShareRow, type ShareService, type Tlp,
} from "@/lib/share"
import { threadHref } from "@/lib/threads/types"

/** A request to OTX can take 30 s, and the one for its IDs as long again. For OpenCTI there are several for each item, for a minute and until the last one is done. */
export const SHARE_TIMEOUT_MS = 240_000
export const postShare = <T,>(body: object) => api<T>("/api/share", { method: "POST", body: JSON.stringify(body), timeoutMs: SHARE_TIMEOUT_MS })

function download(name: string, content: object) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: "application/json" }))
  Object.assign(document.createElement("a"), { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const keyOf = (r: ShareRow) => `${r.type} ${r.value}`

type Services = Record<ShareService, boolean>
/** Whether anything in the preview can be shared to this one now. */
const isOpen = (service: ShareService, { key, opencti, rows }: SharePreview) => (service === "otx" ? key === "set" : opencti.state === "ready") && rows.some((r) => r.to.includes(service))
/** Those of the chosen services that can be shared to now. */
const usable = (services: Services, preview: SharePreview): Services => ({ otx: services.otx && isOpen("otx", preview), opencti: services.opencti && isOpen("opencti", preview) })

/** What came of OpenCTI, in words. */
function useOpenctiText() {
  const t = useT()
  return ({ existed, failed, unknown, left, undated, stopped }: OpenctiShared) =>
    [
      existed && t("{n} 项已存在，未作更改", { n: existed }),
      failed && t("{n} 项未被接受", { n: failed }),
      unknown && t("{n} 项结果不明", { n: unknown }),
      undated && t("{n} 项的到期日期与设定的不同", { n: undated }),
      left && t("{n} 项未尝试", { n: left }),
      stopped && t(OPENCTI_STOPS[stopped]),
    ].filter(Boolean).join(" · ")
}

/** What could be shared, exactly as it would be sent. Nothing is chosen before the owner does. */
export function SharePanel({ onShared }: { onShared: () => void }) {
  const t = useT()
  const openctiText = useOpenctiText()
  const [preview, setPreview] = useState<SharePreview | null>(null)
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set())
  const [choice, setChoice] = useState<ShareChoice>({ name: SHARE_TEXT.name, tlp: "amber", public: false })
  const [services, setServices] = useState<Services>({ otx: true, opencti: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** A preview counts once, so there is a new one after each use. What was chosen stays chosen. */
  const load = async (keep?: Set<string>) => {
    const p = await postShare<SharePreview>({ action: "preview" })
    setPreview(p)
    setChosen(new Set(p.rows.flatMap((r, i) => (keep?.has(keyOf(r)) ? [i] : []))))
  }
  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const kept = () => new Set(preview?.rows.filter((_, i) => chosen.has(i)).map(keyOf))
  const confirm = <T,>(to: "otx" | "opencti" | "both" | "stix", selected: number[]) => postShare<T>({ action: "confirm", token: preview!.token, selected, choice, to })

  const refresh = () => run(() => load(kept()))
  const share = () => run(async () => {
    const on = usable(services, preview!)
    const rows = [...chosen].filter((i) => preview!.rows[i].to.some((s) => on[s]))
    try {
      const { result, error: otxError, opencti, openctiError } = await confirm<ShareResult>(on.otx && on.opencti ? "both" : on.otx ? "otx" : "opencti", rows)
      if (result === "shared") toast.success(t("已共享到 OTX"))
      if (result === "unknown") toast.warning(t("OTX 没有给出明确的回答"), { description: t("请在「已共享的内容」中查找此脉冲。不会自动重试。") })
      if (otxError) toast.error("OTX", { description: t(otxError) })
      if (openctiError) toast.error("OpenCTI", { description: t(openctiError) })
      if (opencti) {
        const isAll = opencti.shared === rows.filter((i) => preview!.rows[i].to.includes("opencti")).length && !opencti.stopped && !opencti.undated
        const tell = isAll ? toast.success : toast.warning
        tell(t("已共享 {n} 项到 OpenCTI", { n: opencti.shared }), { description: openctiText(opencti) || undefined, duration: isAll ? undefined : 20_000 })
      }
      // Only what one of them doesn't have yet is offered again, and what was chosen for that stays chosen.
      await load(otxError || openctiError || opencti?.left ? kept() : undefined)
    } finally {
      onShared() // also after a timeout, when it may have been shared
    }
  })
  const save = () => run(async () => {
    const { bundle } = await confirm<{ bundle: object }>("stix", [...chosen])
    download(`indicators-${new Date().toISOString().slice(0, 10)}.json`, bundle)
    await load(kept())
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("共享到 OTX 或 OpenCTI")}</CardTitle>
        <CardDescription>
          {t("只有在此处点击后才会共享，从不自动进行。只会发送执行过命令或投放过文件的公网 IP 地址，以及这些文件的 SHA-256；不包含命令、凭据、URL 或会话内容。")}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div>
          <Button variant={preview ? "outline" : "default"} disabled={busy} onClick={refresh}>{t(preview ? "重新预览" : "生成预览")}</Button>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
        {preview && <Offer preview={preview} chosen={chosen} onChoose={setChosen} choice={choice} onChoice={setChoice} services={services} onServices={setServices} busy={busy} onShare={share} onSave={save} />}
      </CardContent>
    </Card>
  )
}

function LeftOutList({ preview: { left, more, lookups, checkedBy } }: { preview: SharePreview }) {
  const t = useT()
  const reasons = (Object.keys(LEFT_OUT) as LeftOut[]).filter((k) => left[k])
  if (!reasons.length && !more && !lookups) return null
  return (
    <div className="grid gap-1 text-xs text-muted-foreground">
      {reasons.length > 0 && (
        <>
          <p>{t("未列出 {n} 项：", { n: reasons.reduce((sum, k) => sum + left[k]!, 0) })}</p>
          <ul className="list-disc space-y-0.5 pl-5">{reasons.map((k) => <li key={k}>{t(LEFT_OUT[k])}: <span className="tabular-nums">{left[k]}</span></li>)}</ul>
        </>
      )}
      {more > 0 && <p>{t("还有 {n} 项可在下次共享。", { n: more })}</p>}
      {lookups > 0 && <p role="status">{t(checkedBy === "otx" ? "正在 OTX 查询 {n} 项；稍后重新预览即可看到结果。" : "正在 OpenCTI 查询 {n} 项；稍后重新预览即可看到结果。", { n: lookups })}</p>}
    </div>
  )
}

/** Where to, once there is an OpenCTI server. That is never chosen beforehand. */
function Destinations({ preview, services, onServices }: { preview: SharePreview; services: Services; onServices: (next: Services) => void }) {
  const t = useT()
  const { opencti } = preview
  if (opencti.state === "none") return null
  const on = usable(services, preview)
  const box = (service: ShareService, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" className="block size-4 accent-primary" disabled={!isOpen(service, preview)} checked={on[service]} onChange={(e) => onServices({ ...services, [service]: e.target.checked })} />
      {label}
    </label>
  )
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-medium">{t("共享到")}</legend>
      <div className="flex flex-wrap gap-4">
        {box("otx", "OTX")}
        {box("opencti", "OpenCTI")}
      </div>
      {opencti.state === "blocked" && <Blocked offer={opencti} />}
      {opencti.state === "ready" && !opencti.canDelete && (
        <p role="status" className="text-xs text-destructive">{t("此令牌不能删除：共享到 OpenCTI 的内容之后无法从这里移除，会一直标记为等待移除。")}</p>
      )}
    </fieldset>
  )
}

function Blocked({ offer: { problems, blocks, paused, damaged } }: { offer: Extract<OpenctiOffer, { state: "blocked" }> }) {
  const t = useT()
  const why = [
    ...problems.map((p) => OPENCTI_PROBLEMS[p]), ...(paused ? [OPENCTI_RESULTS[paused]] : []), ...blocks.map((b) => SHARING_BLOCKS[b]),
    ...(damaged ? ["OpenCTI 的共享记录文件已损坏。修复之前无法共享到 OpenCTI，也无法从那里移除任何内容。"] : []),
  ]
  return (
    <div role="status" className="grid gap-1 text-xs">
      <p>{t("目前无法共享到 OpenCTI：")}</p>
      <ul className="list-disc space-y-1 pl-5">{why.map((text) => <li key={text}>{t(text)}</li>)}</ul>
      <p><Link href="/settings" className="underline underline-offset-4">{t("核心配置")}</Link></p>
    </div>
  )
}

function Offer({ preview, chosen, onChoose, choice, onChoice, services, onServices, busy, onShare, onSave }: {
  preview: SharePreview; chosen: ReadonlySet<number>; onChoose: (next: ReadonlySet<number>) => void; choice: ShareChoice; onChoice: (next: ShareChoice) => void
  services: Services; onServices: (next: Services) => void; busy: boolean; onShare: () => void; onSave: () => void
}) {
  const t = useT()
  const { rows, checkedBy } = preview
  const hasOpencti = preview.opencti.state !== "none"
  if (preview.problems.length) {
    const texts: Record<string, string> = checkedBy === "otx" ? OTX_PROBLEMS : OPENCTI_PROBLEMS
    return (
      <div role="status" className="grid gap-1 text-sm">
        <p className="text-destructive">{t(hasOpencti ? "不会发送任何内容，原因：" : "不会向 OTX 发送任何内容，原因：")}</p>
        <ul className="list-disc space-y-1 pl-5 text-xs">{preview.problems.map((p) => <li key={p}>{t(texts[p])}</li>)}</ul>
      </div>
    )
  }
  const on = usable(services, preview)
  const count = (service: ShareService) => (on[service] ? [...chosen].filter((i) => rows[i].to.includes(service)).length : 0)
  const n = { otx: count("otx"), opencti: count("opencti") }
  const isTooMany = n.opencti > MAX_OPENCTI_SHARE
  const canShare = (n.otx > 0 || n.opencti > 0) && (!on.otx || n.otx > 0) && (!on.opencti || n.opencti > 0) && !isTooMany
  const shareLabel = on.otx && on.opencti ? (choice.public ? "公开共享 {n} 项到 OTX，并共享 {m} 项到 OpenCTI" : "共享 {n} 项到 OTX、{m} 项到 OpenCTI")
    : on.opencti ? "共享 {m} 项到 OpenCTI" : !on.otx ? "共享" : choice.public ? "公开共享 {n} 项到 OTX" : "共享 {n} 项到 OTX"
  if (preview.noLog) return <p role="status" className="text-sm">{t("共享需要 gideon 的日志文件：演示数据和 Loki 中的事件不会共享。")}</p>
  const toggle = (i: number) => {
    const next = new Set(chosen)
    if (!next.delete(i)) next.add(i)
    onChoose(next)
  }
  return (
    <>
      {preview.key !== "set" && (
        <p role="status" className="text-sm">
          {t(preview.key === "refused" ? "OTX 拒绝了此 Key，查询已暂停。请测试或替换 Key。"
            : checkedBy === "opencti" ? "未设置 OTX Key，因此没有核对 OTX 的误报标记和白名单。每一项只在过去 24 小时内向 OpenCTI 查询过。下载文件需要 OTX Key。"
            : "未设置 OTX Key：共享和下载都需要它，因为每一项都要先在 OTX 核对。")}{" "}
          <Link href="/settings" className="underline underline-offset-4">{t("核心配置")}</Link>
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-sm">{t("目前没有可共享的内容。")}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={chosen.size === rows.length} onClick={() => onChoose(new Set(rows.keys()))}>{t("全选")}</Button>
            <Button size="sm" variant="outline" disabled={!chosen.size} onClick={() => onChoose(new Set())}>{t("全不选")}</Button>
            <span className="text-sm tabular-nums" aria-live="polite">{t("已选 {n}/{all}", { n: chosen.size, all: rows.length })}</span>
          </div>
          <div className="max-h-[45vh] overflow-auto rounded border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-card text-muted-foreground">
                <tr className="[&>th]:px-2 [&>th]:py-1 [&>th]:text-left [&>th]:font-normal">
                  <th />
                  <th>{t("类型")}</th>
                  <th>{t("值")}</th>
                  <th>{t("有效期至")}</th>
                  {hasOpencti && <th>{t("可共享到")}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={keyOf(row)} className="border-t [&>td]:px-2 [&>td]:py-1">
                    <td><input type="checkbox" className="block size-4 accent-primary" checked={chosen.has(i)} onChange={() => toggle(i)} aria-label={t("选择 {name}", { name: row.value })} /></td>
                    <td className="whitespace-nowrap">{t(INDICATOR_TYPES[row.type])}</td>
                    <td className="font-mono text-xs break-all">
                      {row.type === "ip"
                        ? <Link href={threadHref(row.value)} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline"><Printable text={row.value} /></Link>
                        : <Printable text={row.value} />}
                    </td>
                    <td className="whitespace-nowrap tabular-nums">{row.until ?? "–"}</td>
                    {hasOpencti && <td className="text-xs">{row.to.map((s) => (s === "otx" ? "OTX" : "OpenCTI")).join(", ")}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <LeftOutList preview={preview} />
      {(rows.length > 0 || preview.opencti.state === "blocked") && <Destinations preview={preview} services={services} onServices={onServices} />}
      {rows.length > 0 && checkedBy === "otx" && <Terms choice={choice} onChoice={onChoice} />}
      {rows.length > 0 && on.opencti && <OpenctiTerms />}
      {isTooMany && <p role="alert" className="text-sm text-destructive">{t("每次最多可共享 {n} 项到 OpenCTI。", { n: MAX_OPENCTI_SHARE })}</p>}
      {rows.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !canShare} onClick={onShare} className="h-auto min-h-8 py-1 whitespace-normal">
            <SendIcon /> {t(shareLabel, { n: n.otx, m: n.opencti })}
          </Button>
          <Button variant="outline" disabled={busy || !chosen.size || checkedBy !== "otx"} onClick={onSave}><DownloadIcon /> {t("下载 STIX 2.1 文件")}</Button>
        </div>
      )}
    </>
  )
}

/** What OpenCTI gets. Nothing of it can be chosen. */
function OpenctiTerms() {
  const t = useT()
  return (
    <div className="grid gap-1 rounded border p-3 text-xs">
      <p className="font-medium">{t("发送到 OpenCTI 的内容")}</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>{t("每一项成为一个 STIX 指标，名称就是该值本身，始终标记为 TLP:AMBER。不会创建其他对象，脉冲名称也不会发送。")}</li>
        <li>{t("IP 地址在 {n} 天后到期。哈希值的有效期由服务器决定。", { n: IP_DAYS })}</li>
        <li>{t("服务器上已有且此令牌的用户能看到的指标会跳过，不作更改。")}</li>
        <li>{t("服务器可能会把这些内容转给它自己的扩充服务，例如公开的查询服务。")}</li>
      </ul>
      <p className="text-muted-foreground">{t("随所选内容一起发送的固定文字（英文）：")}</p>
      <p>{t(INDICATOR_TYPES.ip)}: {SHARE_TEXT.ip}</p>
      <p>{t(INDICATOR_TYPES.sha256)}: {SHARE_TEXT.sha256}</p>
    </div>
  )
}

/** The rest of what is sent: the name, the fixed texts, and who may see it. */
function Terms({ choice, onChoice }: { choice: ShareChoice; onChoice: (next: ShareChoice) => void }) {
  const t = useT()
  const allowed = choice.public ? PUBLIC_TLPS : TLPS
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 md:grid-cols-2">
        <Field label={t("脉冲名称")} hint={t("OTX 上的人可以看到。请不要写入与自己或传感器有关的内容。")}>
          {(id) => <Input id={id} value={choice.name} maxLength={NAME_LENGTH.max} autoComplete="off" onChange={(e) => onChoice({ ...choice, name: e.target.value })} />}
        </Field>
        <Field label={t("TLP 标记")} hint={t("说明收到的人可以把内容转给谁。")}>
          {(id) => <SimpleSelect id={id} value={choice.tlp} onChange={(tlp) => onChoice({ ...choice, tlp: tlp as Tlp })} options={allowed.map((v) => ({ value: v, label: `TLP:${v.toUpperCase()}` }))} />}
        </Field>
      </div>
      <SwitchField
        label={t("公开共享")}
        hint={t("默认不公开。公开的脉冲只能使用 TLP:WHITE 或 TLP:GREEN。")}
        checked={choice.public}
        onChange={(open) => onChoice({ ...choice, public: open, tlp: open === PUBLIC_TLPS.includes(choice.tlp) ? choice.tlp : open ? "green" : "amber" })}
      />
      {choice.public && <p role="alert" className="text-sm text-destructive">{t("公开后，任何人都可以立即复制这些内容；之后移除也可能无法收回。")}</p>}
      <div className="grid gap-1 rounded border p-3 text-xs">
        <p className="text-muted-foreground">{t("随所选内容一起发送的固定文字（英文）：")}</p>
        <p>{SHARE_TEXT.description}</p>
        <p>{t(INDICATOR_TYPES.ip)}: {SHARE_TEXT.ip}</p>
        <p>{t(INDICATOR_TYPES.sha256)}: {SHARE_TEXT.sha256}</p>
        <p className="text-muted-foreground">{t("首次证据至少在 {n} 小时之前。日期只精确到天。", { n: MIN_AGE_HOURS })}</p>
      </div>
    </div>
  )
}
