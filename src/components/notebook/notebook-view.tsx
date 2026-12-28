"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { PlusIcon, StarIcon, XIcon } from "lucide-react"
import { useT } from "@/components/i18n"
import { PageHeader } from "@/components/page-header"
import { Printable } from "@/components/printable"
import { RangeTabs } from "@/components/range-tabs"
import { useSearchQuery } from "@/components/search"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { useApi } from "@/lib/fetcher"
import { textAt } from "@/lib/notebook/marks"
import { isTag, itemLabel, MAX_TAG, MAX_TAGS, type Bookmark } from "@/lib/notebook/types"
import { cn } from "cn"
import { AddToInvestigation } from "./add-to-investigation"
import { CommentThread, useWhen } from "./comments"
import { CommentQuote, Marking } from "./marking"
import { useNotebook, type NotebookApi } from "./provider"
import { ConfirmDelete, ExportLinks, InvestigationDialog, ItemText, SnapshotLine, StatusBadge, useLoss } from "./shared"

const FILTERS = [{ value: "open", label: "进行中" }, { value: "closed", label: "已关闭" }, { value: "all", label: "全部" }]

/** The IR notebook: the investigations, and the operator's bookmarks. */
export function NotebookView() {
  const t = useT()
  const notebook = useNotebook()
  if (!notebook) return null
  return (
    <>
      <PageHeader title={t("事件响应笔记")} description={t("把发现的线索整理成调查，添加评论、笔记和分析员的回答")} />
      <div className="space-y-8 p-4 md:p-6">
        {notebook.error && !notebook.index && <p role="alert" className="text-sm text-destructive">{t("加载失败：{error}", { error: notebook.error })}</p>}
        {notebook.index?.damaged.map((name) => (
          <p key={name} role="alert" className="rounded-lg border border-destructive/40 px-3 py-2 text-sm break-words">
            {t("笔记本文件曾经损坏，已另存为 {name}。其中的笔记可能需要手动恢复", { name })}
          </p>
        ))}
        {notebook.index?.damagedMarks?.map((name) => (
          <p key={name} role="alert" className="rounded-lg border border-destructive/40 px-3 py-2 text-sm break-words">
            {t("高亮文件或它所属的笔记本文件曾经损坏，高亮文件已另存为 {name}。评论不受影响", { name })}
          </p>
        ))}
        {notebook.index ? (
          <>
            <Investigations notebook={notebook} />
            <Marking change={async (op) => !!(await notebook.change(op))}><Bookmarks notebook={notebook} /></Marking>
          </>
        ) : (
          !notebook.error && <Skeleton className="h-64" />
        )}
      </div>
    </>
  )
}

function Investigations({ notebook }: { notebook: NotebookApi }) {
  const t = useT()
  const when = useWhen()
  const router = useRouter()
  const q = useSearchQuery()
  const [filter, setFilter] = useState("open")
  const [creating, setCreating] = useState(false)
  // Notes and items are searched on the server: the index doesn't have their text.
  const { data: found } = useApi<{ matches: string[] }>(q ? `/api/notebook?${new URLSearchParams({ q })}` : null)
  const shown = notebook.index!.investigations.filter((i) => (filter === "all" || i.status === filter) && (!q || found?.matches.includes(i.id)))
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{t("调查")}</h2>
        <RangeTabs value={filter} onChange={setFilter} options={FILTERS} />
        <div className="ml-auto flex flex-wrap gap-2">
          <ExportLinks />
          <Button size="sm" onClick={() => setCreating(true)}><PlusIcon /> {t("新建调查")}</Button>
        </div>
      </div>
      {shown.length === 0 && (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {q ? t("没有匹配搜索的调查") : t("没有调查。点击任意 IP、会话、文件或命令旁的 + 来创建")}
        </p>
      )}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((i) => (
          <li key={i.id}>
            <Link href={`/notebook/${encodeURIComponent(i.id)}`} className="block h-full space-y-2 rounded-xl border bg-card p-4 hover:bg-muted/40">
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 font-medium break-words"><Printable text={i.title} /></span>
                <StatusBadge status={i.status} />
              </span>
              {i.summary && <span className="line-clamp-2 text-sm break-words text-muted-foreground"><Printable text={i.summary} /></span>}
              <span className="block text-xs text-muted-foreground tabular-nums">
                {t("{n} 个项目", { n: i.items })} · {t("{n} 条笔记", { n: i.entries })} · {t("更新于 {time}", { time: when(i.updatedAt) })}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {creating && (
        <InvestigationDialog
          onClose={() => setCreating(false)}
          onSave={async (v) => {
            const done = await notebook.change({ op: "create", ...v })
            if (done?.id) router.push(`/notebook/${done.id}`)
            return !!done
          }}
        />
      )}
    </section>
  )
}

const searchText = (b: Bookmark) => [itemLabel(b.type, b.value, b.snapshot), b.value, ...Object.values(b.snapshot), ...b.tags, ...b.comments.map((c) => c.body)].join("\n").toLowerCase()

function Bookmarks({ notebook }: { notebook: NotebookApi }) {
  const t = useT()
  const q = useSearchQuery().toLowerCase()
  const [tag, setTag] = useState<string | null>(null)
  const { bookmarks } = notebook.index!
  const tags = useMemo(() => [...new Set(bookmarks.flatMap((b) => b.tags))].sort(), [bookmarks])
  const active = tag !== null && tags.includes(tag) ? tag : null // its last use may be gone
  const shown = bookmarks.filter((b) => (!active || b.tags.includes(active)) && (!q || searchText(b).includes(q)))
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">{t("书签")}</h2>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("按标签筛选")}>
          {tags.map((x) => (
            <button
              key={x}
              type="button"
              aria-pressed={active === x}
              onClick={() => setTag(active === x ? null : x)}
              className={cn("rounded-full border px-2.5 py-0.5 text-xs hover:bg-muted", active === x && "border-primary bg-primary text-primary-foreground hover:bg-primary/80")}
            >
              {x}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 && (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {bookmarks.length ? t("没有匹配的书签") : t("没有书签。点击会话或事件旁的星标来添加")}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="divide-y rounded-xl border bg-card">
          {shown.map((b) => <BookmarkRow key={b.key} bookmark={b} notebook={notebook} />)}
        </ul>
      )}
    </section>
  )
}

function BookmarkRow({ bookmark: b, notebook: { change } }: { bookmark: Bookmark; notebook: NotebookApi }) {
  const t = useT()
  const loss = useLoss()
  const [deleting, setDeleting] = useState(false)
  const remove = (force: boolean) => void change({ op: "unbookmark", key: b.key, force })
  return (
    <li className="space-y-1.5 px-4 py-3">
      <div className="flex items-start gap-1">
        <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={t("移除书签")} title={t("移除书签")} onClick={() => (b.comments.length || b.marks?.length ? setDeleting(true) : remove(false))}>
          <StarIcon className="fill-amber-400 text-amber-500" />
        </Button>
        <span className="min-w-0 flex-1"><ItemText item={b} /></span>
        <AddToInvestigation item={b} />
      </div>
      <SnapshotLine item={b} />
      <Tags bookmark={b} onChange={async (tags) => !!(await change({ op: "tag", key: b.key, tags }))} />
      <CommentThread
        comments={b.comments}
        quoteOf={(comment) => <CommentQuote comment={comment} marks={b.marks} textOf={(spot) => textAt({ item: b }, spot)} />}
        onAdd={async (body) => !!(await change({ op: "addComment", key: b.key, body }))}
        onEdit={async (comment, body) => !!(await change({ op: "editComment", key: b.key, comment, body }))}
        onDelete={(comment) => void change({ op: "deleteComment", key: b.key, comment })}
      />
      {deleting && (
        <ConfirmDelete title={t("移除书签")} text={loss(b.comments.length ? "此书签的评论也会被删除，无法恢复。" : null, b)} onClose={() => setDeleting(false)} onConfirm={() => (setDeleting(false), remove(true))} />
      )}
    </li>
  )
}

function Tags({ bookmark: { tags }, onChange }: { bookmark: Bookmark; onChange: (tags: string[]) => Promise<boolean> }) {
  const t = useT()
  const [text, setText] = useState("")
  const tag = text.trim()
  const bad = !!tag && !isTag(tag)
  return (
    <div className="flex flex-wrap items-center gap-1">
      {tags.map((x) => (
        <span key={x} className="inline-flex items-center gap-0.5 rounded-full border bg-muted/40 pr-0.5 pl-2 text-xs">
          {x}
          <button type="button" className="rounded-full p-0.5 hover:bg-muted" aria-label={t("移除标签 {tag}", { tag: x })} onClick={() => void onChange(tags.filter((y) => y !== x))}>
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      {tags.length < MAX_TAGS && (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (tag && !bad && (tags.includes(tag) || (await onChange([...tags, tag])))) setText("")
          }}
        >
          <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_TAG} aria-label={t("添加标签")} aria-invalid={bad} placeholder={t("添加标签")} title={bad ? t("标签以字母或数字开头，不含空格") : undefined} className="h-6 w-28 text-xs" />
        </form>
      )}
    </div>
  )
}
