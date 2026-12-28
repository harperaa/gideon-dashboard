"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ArrowLeftIcon, PencilIcon, SendIcon, Trash2Icon, XIcon } from "lucide-react"
import { CopyButton } from "@/components/artifacts"
import { CodeBlock } from "@/components/drill/parts"
import { useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { Printable } from "@/components/printable"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ASK_ERRORS, byteLength, MAX_QUESTION_BYTES, type AskFailure } from "@/lib/analyst"
import { request, TimeoutError, useApi } from "@/lib/fetcher"
import { clipText } from "@/lib/mask-ref"
import { answerError, timelineOf } from "@/lib/notebook/export"
import { indicatorsOf, indicatorText } from "@/lib/notebook/indicators"
import { textAt } from "@/lib/notebook/marks"
import { ASK_UNSUPPORTED, askTarget, ITEM_TYPES, itemLabel, MAX_ASK_ITEMS, type Answer, type Entry, type Investigation, type Item, type ItemType, type NotebookOp } from "@/lib/notebook/types"
import { CommentThread, Note, NoteForm, useWhen } from "./comments"
import { CommentQuote, MarkedText, Marking } from "./marking"
import { useNotebook } from "./provider"
import { ConfirmDelete, ExportLinks, InvestigationDialog, ItemLink, ItemText, SnapshotLine, StatusBadge, useLoss } from "./shared"

function Card({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** One investigation: its items with comments, their timeline, notes, analyst answers and indicators. */
export function InvestigationView({ id }: { id: string }) {
  const t = useT()
  const when = useWhen()
  const loss = useLoss()
  const router = useRouter()
  const notebook = useNotebook()
  const { data: inv, error, reload } = useApi<Investigation>(`/api/notebook/investigations/${encodeURIComponent(id)}`)
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())

  // The "+" in a drawer can change it too.
  const updated = notebook?.index?.investigations.find((i) => i.id === id)?.updatedAt
  const stale = !!inv && !!updated && updated > inv.updatedAt
  useEffect(() => {
    if (stale) void reload()
  }, [stale, reload])

  if (!notebook) return null
  const change = async (op: NotebookOp) => {
    const done = await notebook.change(op)
    await reload() // after a refusal too: another tab may have changed it
    return !!done
  }
  if (!inv) {
    return (
      <>
        <PageHeader title={t("调查")} />
        <div className="space-y-3 p-4 md:p-6">
          {error ? <p role="alert" className="text-sm text-destructive">{t("加载失败：{error}", { error })}</p> : <Skeleton className="h-64" />}
          <Button size="sm" variant="outline" nativeButton={false} render={<Link href="/notebook" />}><ArrowLeftIcon /> {t("全部调查")}</Button>
        </div>
      </>
    )
  }

  const locked = inv.status === "closed"
  const items = inv.items.filter((i) => selected.has(i.key))
  const select = (key: string, on: boolean) => {
    const next = new Set(selected)
    if (on) next.add(key)
    else next.delete(key)
    setSelected(next)
  }
  return (
    <Marking investigation={id} locked={locked} change={change}>
      <PageHeader title={inv.title} description={t("创建于 {created}，更新于 {updated}", { created: when(inv.createdAt), updated: when(inv.updatedAt) })}>
        <StatusBadge status={inv.status} />
      </PageHeader>
      <div className="space-y-4 p-4 md:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" nativeButton={false} render={<Link href="/notebook" />}><ArrowLeftIcon /> {t("全部调查")}</Button>
          <span className="flex-1" />
          <Button size="sm" variant="outline" onClick={() => setDialog("edit")}><PencilIcon /> {t("编辑")}</Button>
          <Button size="sm" variant="outline" onClick={() => void change({ op: "update", investigation: id, status: locked ? "open" : "closed" })}>{t(locked ? "重新打开" : "关闭调查")}</Button>
          <Button size="sm" variant="destructive" onClick={() => setDialog("delete")}><Trash2Icon /> {t("删除")}</Button>
        </div>
        {inv.summary && <p className="max-w-prose text-sm break-words whitespace-pre-wrap"><MarkedText multiline source={{ record: {}, spot: { field: "summary" }, text: inv.summary }} marks={inv.marks} /></p>}
        {!locked && <p className="text-xs text-muted-foreground">{t("选中文字即可高亮或评论")}</p>}
        {locked && <p className="text-sm text-muted-foreground">{t("此调查已关闭。重新打开后才能修改其内容")}</p>}

        <div className="grid items-start gap-4 xl:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <Items inv={inv} locked={locked} selected={selected} onSelect={select} change={change} />
            <Timeline items={inv.items} />
          </div>
          <div className="min-w-0 space-y-4">
            <Notes inv={inv} locked={locked} items={items} onUsed={() => setSelected(new Set())} change={change} />
            {!locked && <Ask id={id} items={items} onSaved={reload} />}
            <IndicatorList inv={inv} />
          </div>
        </div>
      </div>
      {dialog === "edit" && <InvestigationDialog initial={inv} onClose={() => setDialog(null)} onSave={(v) => change({ op: "update", investigation: id, ...v })} />}
      {dialog === "delete" && (
        <ConfirmDelete
          title={t("删除此调查？")}
          text={loss("其中的项目、评论、笔记和回答都会被删除，无法恢复。", inv, ...inv.items, ...inv.entries)}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            setDialog(null)
            if (await notebook.change({ op: "delete", investigation: id })) router.push("/notebook")
          }}
        />
      )}
    </Marking>
  )
}

type Change = (op: NotebookOp) => Promise<boolean>

function Items({ inv, locked, selected, onSelect, change }: { inv: Investigation; locked: boolean; selected: ReadonlySet<string>; onSelect: (key: string, on: boolean) => void; change: Change }) {
  const t = useT()
  const loss = useLoss()
  const [removing, setRemoving] = useState<Item | null>(null)
  const investigation = inv.id
  const remove = (key: string) => {
    onSelect(key, false)
    void change({ op: "removeItem", investigation, key })
  }
  const groups = (Object.keys(ITEM_TYPES) as ItemType[]).map((type) => ({ type, items: inv.items.filter((i) => i.type === type) })).filter((g) => g.items.length)
  return (
    <Card title={t("调查项目")}>
      {!groups.length && <p className="text-sm text-muted-foreground">{t("还没有项目。点击任意 IP、会话、文件或命令旁的 + 来添加")}</p>}
      {groups.length > 0 && !locked && <p className="text-xs text-muted-foreground">{t("勾选项目，以便在笔记中引用或向分析员提问")}</p>}
      {groups.map((g) => (
        <div key={g.type} className="space-y-1">
          <h3 className="text-xs font-semibold text-muted-foreground">{t(ITEM_TYPES[g.type])} ({g.items.length})</h3>
          <ul className="divide-y">
            {g.items.map((i) => {
              const label = clipText(itemLabel(i.type, i.value, i.snapshot), 80)
              return (
                <li key={i.key} className="flex gap-2 py-2">
                  {!locked && <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={selected.has(i.key)} onChange={(e) => onSelect(i.key, e.target.checked)} aria-label={t("选择 {name}", { name: label })} />}
                  <div className="min-w-0 flex-1 space-y-1">
                    <ItemText item={i} />
                    <SnapshotLine item={i} />
                    <CommentThread
                      comments={i.comments}
                      locked={locked}
                      quoteOf={(comment) => <CommentQuote comment={comment} marks={i.marks} textOf={(spot) => textAt({ item: i }, spot)} />}
                      onAdd={(body) => change({ op: "addComment", investigation, key: i.key, body })}
                      onEdit={(comment, body) => change({ op: "editComment", investigation, key: i.key, comment, body })}
                      onDelete={(comment) => void change({ op: "deleteComment", investigation, key: i.key, comment })}
                    />
                  </div>
                  {!locked && (
                    <Button type="button" variant="ghost" size="icon-xs" aria-label={t("从调查中移除 {name}", { name: label })} title={t("从调查中移除")} onClick={() => (i.comments.length || i.marks?.length ? setRemoving(i) : remove(i.key))}>
                      <XIcon />
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      {removing && (
        <ConfirmDelete title={t("从调查中移除")} text={loss(removing.comments.length ? "此项目的评论也会被删除，无法恢复。" : null, removing)} onClose={() => setRemoving(null)} onConfirm={() => (setRemoving(null), remove(removing.key))} />
      )}
    </Card>
  )
}

function Timeline({ items }: { items: Item[] }) {
  const t = useT()
  const when = useWhen()
  const ordered = timelineOf(items)
  if (!ordered.length) return null
  return (
    <Card title={t("时间线")}>
      <ol className="space-y-2 border-l pl-4">
        {ordered.map((i) => (
          <li key={i.key} className="relative">
            <span className="absolute top-1.5 -left-[20px] size-2 rounded-full bg-chart-1" aria-hidden />
            <div className="text-[11px] text-muted-foreground tabular-nums">{when(i.snapshot.time)} · {t(ITEM_TYPES[i.type])}</div>
            <ItemLink item={i} />
          </li>
        ))}
      </ol>
    </Card>
  )
}

function Refs({ keys, items }: { keys: string[]; items: Item[] }) {
  const t = useT()
  const found = keys.map((k) => items.find((i) => i.key === k)).filter((i) => i !== undefined)
  if (!found.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted-foreground">{t("引用的项目")}:</span>
      {found.map((i) => <span key={i.key} className="max-w-full rounded-md border bg-muted/40 px-1.5 py-0.5"><ItemLink item={i} /></span>)}
    </div>
  )
}

function Notes({ inv, locked, items, onUsed, change }: { inv: Investigation; locked: boolean; items: Item[]; onUsed: () => void; change: Change }) {
  const t = useT()
  const loss = useLoss()
  const [deleting, setDeleting] = useState<Entry | null>(null)
  const investigation = inv.id
  // A note can be a comment on a part of the summary, or of a question or an answer.
  const quoteOf = (note: string) => {
    const on = (r: { marks?: Investigation["marks"] }) => r.marks?.some((m) => m.comment === note)
    if (on(inv)) return <CommentQuote comment={note} marks={inv.marks} textOf={(spot) => textAt({ inv }, spot)} />
    const entry = inv.entries.find(on)
    return entry && <CommentQuote comment={note} marks={entry.marks} textOf={(spot) => textAt({ entry }, spot)} />
  }
  return (
    <Card title={t("笔记")}>
      {!inv.entries.length && <p className="text-sm text-muted-foreground">{t("还没有笔记")}</p>}
      <ol className="space-y-3">
        {inv.entries.map((e) => (
          <li key={e.id} className="space-y-2 rounded-lg border p-3">
            {e.answers ? (
              <Run entry={e} items={inv.items} locked={locked} onDelete={() => setDeleting(e)} />
            ) : (
              <>
                <Note note={e} locked={locked} quote={quoteOf(e.id)} onEdit={(body) => change({ op: "editEntry", investigation, entry: e.id, body, refs: e.refs })} onDelete={() => setDeleting(e)} />
                <Refs keys={e.refs} items={inv.items} />
              </>
            )}
          </li>
        ))}
      </ol>
      {!locked && (
        <>
          <Refs keys={items.map((i) => i.key)} items={items} />
          <NoteForm
            label={t("写笔记")}
            action={t("添加笔记")}
            onSave={async (body) => {
              const ok = await change({ op: "addEntry", investigation, body, refs: items.map((i) => i.key) })
              if (ok) onUsed()
              return ok
            }}
          />
        </>
      )}
      {deleting && (
        <ConfirmDelete
          title={t("删除此笔记？")}
          text={loss("无法恢复。", deleting)}
          onClose={() => setDeleting(null)}
          onConfirm={() => {
            void change({ op: "deleteEntry", investigation, entry: deleting.id })
            setDeleting(null)
          }}
        />
      )}
    </Card>
  )
}

/** A question to the analyst with its answers: escaped text, no Markdown and no links, as they come from a model that read attacker input. */
function Run({ entry, items, locked, onDelete }: { entry: Entry; items: Item[]; locked: boolean; onDelete: () => void }) {
  const t = useT()
  const when = useWhen()
  return (
    <>
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
        <span>{when(entry.at)}</span>
        <Badge variant="secondary">{t("模型输出，可能有误")}</Badge>
        {!locked && <Button type="button" variant="ghost" size="icon-xs" className="ml-auto" aria-label={t("删除")} title={t("删除")} onClick={onDelete}><Trash2Icon /></Button>}
      </div>
      <p className="text-sm font-medium break-words whitespace-pre-wrap"><MarkedText multiline source={{ record: { entry: entry.id }, spot: { field: "question" }, text: entry.body, refs: entry.refs }} marks={entry.marks} /></p>
      {/* By position: after a purge several answers can have the same key. */}
      {entry.answers!.map((a, n) => <AnswerView key={n} answer={a} item={items.find((i) => i.key === a.key)} entry={entry} n={n} />)}
    </>
  )
}

/** `entry` and `n`: where it is saved. An answer that isn't has no text. */
function AnswerView({ answer: a, item, entry, n }: { answer: Answer; item?: Item; entry?: Entry; n?: number }) {
  const t = useT()
  return (
    <div data-slot="answer" className="space-y-1 border-l-2 pl-3">
      {item ? <ItemLink item={item} /> : <span className="font-mono text-xs break-all text-muted-foreground"><Printable text={a.key} /></span>}
      {a.answer ? (
        <>
          <p className="text-sm break-words whitespace-pre-wrap"><MarkedText multiline techniques passive={!entry} source={{ record: { entry: entry?.id }, spot: { field: "answer", n }, text: a.answer, refs: item ? [item.key] : [] }} marks={entry?.marks} /></p>
          {a.clipped && <p className="text-xs text-muted-foreground">{t("回答过长，仅显示开头部分")}</p>}
          <p className="font-mono text-[11px] text-muted-foreground"><Printable text={[a.provider, a.model].filter(Boolean).join(" / ")} /></p>
        </>
      ) : (
        <p className="text-sm text-destructive">{t(answerError(a.error ?? ""))}</p>
      )}
    </div>
  )
}

/** Asks the operator's question once per selected item gideon has an ID for. The server sends that ID and never the item's text. */
function Ask({ id, items, onSaved }: { id: string; items: Item[]; onSaved: () => Promise<void> }) {
  const t = useT()
  const { data } = useApi<{ enabled: boolean; ready: boolean }>("/api/analyst/ask")
  const [question, setQuestion] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [failed, setFailed] = useState<Answer[]>([])
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  if (!data?.enabled) return null

  const targets = items.map((item) => ({ item, target: askTarget(item) }))
  const askable = targets.filter((x) => !("unsupported" in x.target)).map((x) => x.item)
  const text = question.trim()
  const tooLong = byteLength(text) > MAX_QUESTION_BYTES
  const tooMany = askable.length > MAX_ASK_ITEMS
  const canSend = data.ready && !busy && !!text && !tooLong && askable.length > 0 && !tooMany

  async function send() {
    if (!canSend) return
    const ac = new AbortController()
    pending.current = ac
    setBusy(true)
    setError(null)
    setFailed([])
    try {
      const { res, body } = await request(`/api/notebook/investigations/${encodeURIComponent(id)}/ask`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: ac.signal,
        body: JSON.stringify({ question: text, items: askable.map((i) => i.key) }),
        timeoutMs: 40_000 * MAX_ASK_ITEMS, // the server waits up to 30 s for each
      })
      if (res.ok) {
        const { answers, saved } = body as { answers: Answer[]; saved: boolean }
        if (saved) {
          setQuestion("")
          await onSaved()
        } else setFailed(answers)
      } else {
        const f = body as Partial<AskFailure> | null
        const later = f?.retryAfter ? " " + t("（{n} 秒后可重试）", { n: f.retryAfter }) : ""
        setError((f?.error ?? t(ASK_ERRORS.unreachable)) + later)
      }
    } catch (e) {
      if (ac.signal.aborted) return
      setError(e instanceof TimeoutError ? e.message : t(ASK_ERRORS.unreachable))
    }
    setBusy(false)
  }

  return (
    <Card title={t("询问分析员")}>
      <p className="text-xs text-muted-foreground">{t("对每个选中的会话、事件或文件各问一次，最多 {n} 个，每个都计入提问次数限制。只发送你的问题和该项的 ID", { n: MAX_ASK_ITEMS })}</p>
      {targets.length > 0 && (
        <ul className="space-y-1">
          {targets.map(({ item, target }) => (
            <li key={item.key} className="text-xs">
              <span className="font-mono break-all"><Printable text={itemLabel(item.type, item.value, item.snapshot)} /></span>
              {"unsupported" in target && <span className="block text-muted-foreground">{t(ASK_UNSUPPORTED[target.unsupported])}</span>}
            </li>
          ))}
        </ul>
      )}
      <Textarea value={question} disabled={!data.ready || busy} onChange={(e) => setQuestion(e.target.value)} aria-label={t("问题")} aria-invalid={tooLong} placeholder={t("例如：攻击者想做什么？")} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {failed.map((a) => <div key={a.key} role="alert"><AnswerView answer={a} item={items.find((i) => i.key === a.key)} /></div>)}
      <div className="flex items-center justify-between gap-3">
        <p className={`text-xs ${!data.ready || tooLong || tooMany ? "text-destructive" : "text-muted-foreground"}`}>
          {!data.ready
            ? t("分析员配置有误，请检查服务端的 GIDEON_ANALYST_URL 和 GIDEON_ANALYST_TOKEN")
            : tooLong
              ? t(ASK_ERRORS.too_large)
              : tooMany
                ? t("一次最多询问 {n} 个项目", { n: MAX_ASK_ITEMS })
                : askable.length
                  ? t("回答会保存到笔记中，并标记为模型输出")
                  : t("请先选择会话、事件或文件")}
        </p>
        <Button type="button" size="sm" disabled={!canSend} onClick={() => void send()}><SendIcon /> {busy ? t("回答中…") : t("提问")}</Button>
      </div>
    </Card>
  )
}

function IndicatorList({ inv }: { inv: Investigation }) {
  const t = useT()
  const [raw, setRaw] = useState(false)
  const text = indicatorText(indicatorsOf(inv.items, raw))
  return (
    <Card title={t("指标与导出")} action={<ExportLinks investigation={inv.id} raw={raw} />}>
      <label className="flex items-center gap-2 text-sm">
        <Switch size="sm" checked={raw} onCheckedChange={setRaw} />
        {t("使用原始地址")}
      </label>
      <p className="text-xs text-muted-foreground">{raw ? t("地址为原始形式，请小心处理。") : t("地址已做无害化处理。")}</p>
      {text ? (
        <div className="flex items-start gap-1">
          <CodeBlock className="min-w-0 flex-1"><Printable text={text} multiline /></CodeBlock>
          <CopyButton value={text} name={t("指标列表")} />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("没有可列出的指标")}</p>
      )}
    </Card>
  )
}
