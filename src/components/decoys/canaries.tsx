"use client"

import { useState } from "react"
import Link from "next/link"
import { BanIcon, KeyRoundIcon, ListIcon, LoaderCircleIcon, PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { CopyButton } from "@/components/artifacts"
import { useLocale, useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { Printable } from "@/components/printable"
import { SimpleSelect } from "@/components/simple-select"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  CANARY_ACTIONS,
  CANARY_ERRORS,
  CANARY_TYPE_LABELS,
  CANARY_TYPES,
  CANARY_WHERE,
  canaryLabel,
  isCanaryText,
  isCanaryUsername,
  MAX_LABEL,
  MAX_PLACE,
  MAX_PLACEMENTS,
  readMinted,
  type Canary,
  type CanaryHit,
  type CanaryType,
  type MintedCanary,
  type MintRequest,
  type Placement,
} from "@/lib/canary"
import { api, useApi } from "@/lib/fetcher"
import { eventsHref } from "@/lib/filters"
import { dateTime } from "@/lib/format"
import { linkForm } from "@/lib/mask-ref"
import { canaryItem, valueItem } from "@/lib/notebook/items"
import { threadHref } from "@/lib/threads/types"

/** Formats a time gideon sent, which may be missing. */
function useWhen() {
  const dt = dateTime(useLocale())
  return (iso: string | null) => (iso && !Number.isNaN(Date.parse(iso)) ? dt.format(new Date(iso)) : "–")
}

/** The canaries of gideon's registry: create, revoke, and see where each one was used. */
export function Canaries({ ready }: { ready: boolean }) {
  const t = useT()
  const when = useWhen()
  const { data, error, loading, reload } = useApi<{ canaries: Canary[] }>(ready ? "/api/canaries" : null)
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<Canary | null>(null)
  const [shown, setShown] = useState<Canary | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const canaries = data?.canaries

  async function revoke() {
    if (!revoking) return
    const { id } = revoking
    setRevoking(null)
    setFailed(null)
    try {
      await api(`/api/canaries/${encodeURIComponent(linkForm(id))}`, { method: "DELETE" })
    } catch (e) {
      setFailed((e as Error).message)
    }
    void reload()
  }

  if (!ready) return <p className="text-sm text-destructive">{t("诱饵令牌配置有误，请检查服务端的 GIDEON_CANARY_URL 和 GIDEON_CANARY_TOKEN")}</p>
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="max-w-prose text-xs text-muted-foreground">
          {t("诱饵令牌是放进诱饵中的虚假密钥。有人使用它时，gideon 会记录一个事件，说明是谁、在哪里使用的。")}
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void reload()}>{t("刷新")}</Button>
          <Button size="sm" onClick={() => setCreating(true)}><PlusIcon /> {t("新建诱饵令牌")}</Button>
        </div>
      </div>
      {(failed ?? error) && <p role="alert" className="text-sm text-destructive">{t((failed ?? error)!)}</p>}
      {canaries?.length === 0 && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{t("还没有诱饵令牌")}</p>}
      {!!canaries?.length && (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("名称")}</TableHead>
                <TableHead>{t("类型")}</TableHead>
                <TableHead>{t("放置位置")}</TableHead>
                <TableHead>{t("创建时间")}</TableHead>
                <TableHead>{t("撤销时间")}</TableHead>
                <TableHead className="text-right">{t("使用次数")}</TableHead>
                <TableHead>{t("最近使用")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {canaries.map((c) => (
                <TableRow key={c.id} className={c.revokedAt ? "text-muted-foreground" : undefined}>
                  <TableCell className="max-w-64">
                    <div className="truncate font-medium"><Printable text={c.label} /></div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {c.id} <AddToInvestigation item={canaryItem(c, c.lastHitAt ? { time: c.lastHitAt } : undefined)} />
                    </div>
                  </TableCell>
                  <TableCell><Printable text={canaryLabel(CANARY_TYPE_LABELS, c.type, t)} /></TableCell>
                  <TableCell className="max-w-72"><Placements placements={c.placements} /></TableCell>
                  <TableCell className="text-xs tabular-nums">{when(c.createdAt)}</TableCell>
                  <TableCell className="text-xs tabular-nums">{when(c.revokedAt)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c.hitCount > 0 ? <Badge variant="destructive">{c.hitCount}</Badge> : 0}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">{when(c.lastHitAt)}</TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setShown(c)}><ListIcon /> {t("使用记录")}</Button>
                      <Button size="sm" variant="ghost" disabled={!!c.revokedAt} onClick={() => setRevoking(c)}><BanIcon /> {t("撤销")}</Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {creating && <CreateDialog onClose={() => setCreating(false)} onCreated={() => void reload()} />}

      <AlertDialog open={!!revoking} onOpenChange={(o) => !o && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("撤销此诱饵令牌？")}</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="font-medium break-all text-foreground"><Printable text={revoking?.label} /></span>
              {" "}
              {t("撤销无法恢复，名称也不能再次使用。之后的使用仍会被记录，并标为已撤销。")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={revoke}>{t("撤销")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Sheet open={!!shown} onOpenChange={(o) => !o && setShown(null)}>
        <SheetContent className="w-full gap-0 data-[side=right]:sm:max-w-xl">
          <SheetHeader className="border-b pr-12">
            <SheetTitle>{t("使用记录")}</SheetTitle>
            <SheetDescription className="truncate"><Printable text={shown?.label} /></SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">{shown && <Hits key={shown.id} canary={shown} />}</div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

function Placements({ placements }: { placements: Placement[] }) {
  if (!placements.length) return <>–</>
  return (
    <ul className="space-y-0.5 text-xs">
      {placements.map((p, i) => (
        <li key={i} className="truncate">
          <Printable text={p.service} />: <span className="font-mono"><Printable text={p.location} /></span>
        </li>
      ))}
    </ul>
  )
}

function Hits({ canary }: { canary: Canary }) {
  const t = useT()
  const when = useWhen()
  const { data, error } = useApi<{ hits: CanaryHit[] }>(`/api/canaries/${encodeURIComponent(linkForm(canary.id))}/hits`)
  return (
    <div className="space-y-3 p-4">
      <p className="text-xs text-muted-foreground">{t("最近 100 次，最新的在前。gideon 重启后这里会清空，事件日志中仍可查到。")}</p>
      {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
      {!data && !error && <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" aria-label={t("加载中…")} />}
      {data?.hits.length === 0 && <p className="text-sm text-muted-foreground">{t("没有使用记录")}</p>}
      <ol className="space-y-2">
        {data?.hits.map((h, i) => (
          <li key={i} data-slot="canary-hit" className="space-y-1 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="tabular-nums text-muted-foreground">{when(h.at)}</span>
              <Badge variant="outline"><Printable text={canaryLabel(CANARY_WHERE, h.where, t)} /></Badge>
              {h.action && <Badge variant="outline"><Printable text={canaryLabel(CANARY_ACTIONS, h.action, t)} /></Badge>}
              {h.first && <Badge variant="destructive">{t("首次使用")}</Badge>}
              {h.revoked && <Badge variant="secondary">{t("已撤销")}</Badge>}
            </div>
            <div className="font-mono break-all">
              <Link href={eventsHref({ ip: h.ip, range: "all" })} className="hover:underline"><Printable text={h.ip} /></Link>
              {h.port && <>:<Printable text={h.port} /></>}
              <AddToInvestigation item={valueItem("ip", h.ip, { service: h.service, ...(h.at ? { time: h.at } : {}) })} className="ml-1" />
              {h.ip && <Link href={threadHref(h.ip)} className="ml-3 font-sans font-medium hover:underline">{t("打开攻击者线索")}</Link>}
            </div>
            <div className="break-all text-muted-foreground">
              <Printable text={[h.protocol, h.service].filter(Boolean).join(" · ")} />
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}

/**
 * The form, then the new canary's value. The value is only ever in this component's
 * state, so it is gone once the dialog closes; only the button closes it by then.
 */
function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const t = useT()
  const [minted, setMinted] = useState<MintedCanary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [type, setType] = useState<CanaryType>("credential")
  const [label, setLabel] = useState("")
  const [username, setUsername] = useState("")
  const [placements, setPlacements] = useState<Placement[]>([])

  const place = (i: number, change: Partial<Placement>) => setPlacements((all) => all.map((p, n) => (n === i ? { ...p, ...change } : p)))
  const badLabel = label !== "" && !isCanaryText(label.trim(), MAX_LABEL)
  const badName = type === "credential" && username !== "" && !isCanaryUsername(username)
  const placed = placements.every((p) => isCanaryText(p.service.trim(), MAX_PLACE) && isCanaryText(p.location.trim(), MAX_PLACE))
  const canSend = !busy && label.trim() !== "" && !badLabel && !badName && placed

  async function create() {
    if (!canSend) return
    setBusy(true)
    setError(null)
    const body: MintRequest = { type, label: label.trim(), ...(type === "credential" && username ? { username } : {}), placements }
    try {
      const made = readMinted(await api<unknown>("/api/canaries", { method: "POST", body: JSON.stringify(body), timeoutMs: 60_000 /* the value is in this answer only */ }))
      if (made) setMinted(made)
      else setError(CANARY_ERRORS.misconfigured)
      onCreated()
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && !minted && onClose()} disablePointerDismissal>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" showCloseButton={!busy && !minted}>
        {minted ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("诱饵令牌已创建")}</DialogTitle>
              <DialogDescription>{t("现在复制它的值，并放入诱饵中。")}</DialogDescription>
            </DialogHeader>
            <p className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs">
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              {t("值只显示这一次。关闭后无法再次查看，只能新建一个。")}
            </p>
            <dl data-slot="canary-value" className="min-w-0 space-y-2">
              {minted.username !== undefined && <Secret name={t("用户名")} value={minted.username} />}
              {minted.password !== undefined && <Secret name={t("密码")} value={minted.password} />}
              {minted.value !== undefined && <Secret name={t("值")} value={minted.value} />}
            </dl>
            <DialogFooter>
              <Button type="button" onClick={() => { setMinted(null); onClose() }}>{t("我已复制")}</Button>
            </DialogFooter>
          </>
        ) : (
          <form className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); void create() }}>
            <DialogHeader>
              <DialogTitle>{t("新建诱饵令牌")}</DialogTitle>
              <DialogDescription>{t("gideon 会生成一个虚假的值，只显示一次。")}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor="canary-type">{t("类型")}</Label>
              <SimpleSelect id="canary-type" value={type} onChange={(v) => setType(v as CanaryType)} options={Object.entries(CANARY_TYPES).map(([value, text]) => ({ value, label: t(text) }))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="canary-label">{t("名称")}</Label>
              <Input id="canary-label" autoComplete="off" maxLength={MAX_LABEL} value={label} aria-invalid={badLabel} onChange={(e) => setLabel(e.target.value)} />
              <p className="text-xs text-muted-foreground">{t("ID 由名称生成。名称不能重复使用，撤销后也不行。")}</p>
            </div>
            {type === "credential" && (
              <div className="grid gap-1.5">
                <Label htmlFor="canary-username">{t("用户名（可选）")}</Label>
                <Input id="canary-username" autoComplete="off" maxLength={64} value={username} aria-invalid={badName} onChange={(e) => setUsername(e.target.value)} />
                <p className={`text-xs ${badName ? "text-destructive" : "text-muted-foreground"}`}>{t("字母、数字和 . _ @ -，以字母或数字开头。留空则由 gideon 生成。")}</p>
              </div>
            )}
            <fieldset className="grid min-w-0 gap-2">
              <legend className="mb-1.5 text-sm font-medium">{t("放置位置")}</legend>
              <p className="text-xs text-muted-foreground">{t("只是备注，说明你把它放在哪里。gideon 不会替你写入诱饵。")}</p>
              {placements.map((p, i) => (
                <div key={i} className="flex gap-2">
                  <Input aria-label={t("服务")} placeholder={t("服务")} maxLength={MAX_PLACE} value={p.service} onChange={(e) => place(i, { service: e.target.value })} />
                  <Input aria-label={t("位置")} placeholder="/backup/.env" maxLength={MAX_PLACE} value={p.location} onChange={(e) => place(i, { location: e.target.value })} />
                  <Button type="button" size="icon" variant="ghost" aria-label={t("删除")} onClick={() => setPlacements((all) => all.filter((_, n) => n !== i))}><XIcon /></Button>
                </div>
              ))}
              {placements.length < MAX_PLACEMENTS && (
                <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={() => setPlacements((all) => [...all, { service: "", location: "" }])}>
                  <PlusIcon /> {t("添加位置")}
                </Button>
              )}
            </fieldset>
            {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t("取消")}</Button>
              <Button type="submit" disabled={!canSend} aria-busy={busy}>
                {busy ? <LoaderCircleIcon className="animate-spin" /> : <KeyRoundIcon />} {t("创建")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Secret({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2">
      <div className="min-w-0 flex-1">
        <dt className="text-[11px] text-muted-foreground">{name}</dt>
        <dd className="font-mono text-sm break-all select-all"><Printable text={value} /></dd>
      </div>
      <CopyButton value={value} name={name} />
    </div>
  )
}
