// The notebook as Markdown or JSON. Nothing in it may act as markup where the export is opened:
// values and notes go into code, everything else is escaped, and hidden characters are shown.
import type { T } from "@/lib/i18n"
import { ASK_ERRORS } from "@/lib/analyst"
import { printable, printableParts } from "@/lib/printable"
import { defangText, defangValue, indicatorsOf, type Indicators } from "./indicators"
import { COLOR_LABELS, MARK_COLORS, TEXT_GONE, textAt, type MarkField, type TextMark } from "./marks"
import { ASK_UNSUPPORTED, ITEM_TYPES, itemKey, itemLabel, type Bookmark, type Comment, type Entry, type Investigation, type Item, type ItemType } from "./types"

export interface ExportOptions {
  /** Real addresses instead of defanged ones. */
  raw: boolean
  /** ISO 8601. */
  now: string
}

/** Items that have a time, oldest first. */
export const timelineOf = <I extends Pick<Item, "snapshot">>(items: readonly I[]): I[] =>
  items.filter((i) => i.snapshot.time).sort((a, b) => Date.parse(a.snapshot.time!) - Date.parse(b.snapshot.time!))

/** Why an item of an analyst run has no answer, as an i18n key. */
export const answerError = (code: string): string =>
  Object.hasOwn(ASK_ERRORS, code) ? ASK_ERRORS[code as keyof typeof ASK_ERRORS] : Object.hasOwn(ASK_UNSUPPORTED, code) ? ASK_UNSUPPORTED[code as keyof typeof ASK_UNSUPPORTED] : ASK_ERRORS.model_failed

// ---- Highlights ----

/** A highlight or the text a comment is about, as the export has it: a part of the text beside it. */
interface Quote {
  field: MarkField
  /** Of an answer: its position. */
  n?: number
  /** Of a highlight. */
  color?: (typeof MARK_COLORS)[number]
  /** ID of the comment or note. */
  comment?: string
  /** Null when the text is no longer the one the comment was on. */
  text: string | null
}

/**
 * The part of a defanged text that comes from `from` to `to` of the text before. Defanging puts
 * brackets around some separators, which it changes nothing else about the length of. A part is
 * never defanged by itself: half an address doesn't look like one.
 */
export function defangedPart(text: string, defanged: string, from: number, to: number): string | null {
  let start = -1
  let end = -1
  let at = 0
  for (let i = 0; i < text.length; ) {
    const sign = text.startsWith("://", i) && defanged.startsWith("[://]", at) ? "://" : text[i]
    const inBrackets = /^[.:@]/.test(sign) && defanged.startsWith(`[${sign}]`, at)
    const next = at + sign.length + (inBrackets ? 2 : 0)
    if (i < to && i + sign.length > from) {
      if (start < 0) start = at
      end = next
    }
    i += sign.length
    at = next
  }
  return at === defanged.length && start >= 0 ? defanged.slice(start, end) : null
}

/** What is marked in a record, with its texts as they are and as they are exported. */
function quotesOf(marks: TextMark[] | undefined, source: Parameters<typeof textAt>[0], shown: Parameters<typeof textAt>[0]): Quote[] {
  return (marks ?? []).flatMap((m) => {
    const [text = "", out = ""] = [textAt(source, m), textAt(shown, m)]
    const part = m.gone ? null : text === out ? out.slice(m.from, m.to) : defangedPart(text, out, m.from, m.to)
    if (part === null && !m.comment) return []
    return [{ field: m.field, ...(m.n === undefined ? {} : { n: m.n }), ...(m.color === undefined ? {} : { color: MARK_COLORS[m.color] }), ...(m.comment ? { comment: m.comment } : {}), text: part }]
  })
}

type Quoted<R> = Omit<R, "marks"> & { quotes: Quote[] }
/** The same without the positions, which are only of use in the browser. */
type ExportItem<I extends Item = Item> = Quoted<I>
type ExportEntry = Quoted<Entry>
type ExportInvestigation = Omit<Quoted<Investigation>, "items" | "entries"> & { items: ExportItem[]; entries: ExportEntry[] }

const withQuotes = <R extends { marks?: TextMark[] }>({ marks, ...rest }: R, quotes: (m?: TextMark[]) => Quote[]) => ({ ...rest, quotes: quotes(marks) })
const exportItem = <I extends Item>(i: I, raw: boolean): ExportItem<I> => {
  const shown = raw ? i : defangItem(i)
  return withQuotes(shown, (m) => quotesOf(m, { item: i }, { item: shown }))
}
function exportInvestigation(source: Investigation, raw: boolean): ExportInvestigation {
  const inv = raw ? source : defangInvestigation(source)
  return {
    ...withQuotes(inv, (m) => quotesOf(m, { inv: source }, { inv })),
    items: source.items.map((i) => exportItem(i, raw)),
    entries: inv.entries.map((e, n) => withQuotes(e, (m) => quotesOf(m, { entry: source.entries[n] }, { entry: e }))),
  }
}

/** For JSON: a comment with the text it is on, and the highlights where they are. Without either, a record looks as it always did. */
function plainRecord({ quotes, ...rest }: Quoted<object>, comments?: Comment[]) {
  const part = ({ field, n, color, text }: Quote) => ({ ...(color ? { color } : {}), field, ...(n === undefined ? {} : { answer: n }), text })
  const highlights = quotes.filter((q) => q.color).map(part)
  return {
    ...rest,
    ...(comments ? { comments: comments.map((c) => ({ ...c, ...onOf(quotes, c.id, part) })) } : {}),
    ...(highlights.length ? { highlights } : {}),
  }
}
function onOf<T>(quotes: Quote[], id: string, part: (q: Quote) => T): { on?: T } {
  const q = quotes.find((q) => q.comment === id)
  return q ? { on: part(q) } : {}
}

// ---- Defanging ----

function defangItem<I extends Item>(i: I): I {
  const value = defangValue(i.type, i.value)
  const { ip, title, service } = i.snapshot
  return {
    ...i, value, key: itemKey(i.type, value),
    snapshot: { ...i.snapshot, ...(ip ? { ip: defangValue("ip", ip) } : {}), ...(title ? { title: defangText(title) } : {}), ...(service ? { service: defangText(service) } : {}) },
    comments: i.comments.map((c) => ({ ...c, body: defangText(c.body) })),
  }
}

/** A key as defangItem writes it, so references still match. */
const defangKey = (key: string) => {
  const cut = key.indexOf(":")
  return `${key.slice(0, cut)}:${defangValue(key.slice(0, cut) as ItemType, key.slice(cut + 1))}`
}

const defangInvestigation = (inv: Investigation): Investigation => ({
  ...inv, title: defangText(inv.title), summary: defangText(inv.summary), items: inv.items.map(defangItem),
  entries: inv.entries.map((e) => ({
    ...e, body: defangText(e.body), refs: e.refs.map(defangKey),
    ...(e.answers ? { answers: e.answers.map((a) => ({ ...a, key: defangKey(a.key), ...(a.answer ? { answer: defangText(a.answer) } : {}) })) } : {}),
  })),
})

// ---- JSON ----

/** `<` is escaped too, so the file is harmless even when something takes it for HTML. */
export function exportJson(investigations: Investigation[], bookmarks: Bookmark[] | null, { raw, now }: ExportOptions): string {
  const item = (i: ExportItem) => plainRecord(i, i.comments)
  const investigation = (source: Investigation) => {
    const inv = exportInvestigation(source, raw)
    // A note about a part of an answer or of the summary says so itself, as a comment does.
    const about = [...inv.quotes, ...inv.entries.flatMap((e) => e.quotes)]
    return {
      ...plainRecord(inv), items: inv.items.map(item),
      entries: inv.entries.map((e) => ({ ...plainRecord(e), ...onOf(about, e.id, ({ field, text }) => ({ field, text })) })),
      indicators: indicatorsOf(source.items, raw),
    }
  }
  const body = {
    format: "gideon-ir-notebook", version: 1, exportedAt: now, defanged: !raw,
    investigations: investigations.map(investigation),
    ...(bookmarks ? { bookmarks: bookmarks.map((b) => item(exportItem(b, raw))) } : {}),
  }
  return `${JSON.stringify(body, null, 2).replace(/</g, "\\u003c")}\n`
}

// ---- Markdown ----

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" }
/** One line of text that is no markup, link or HTML in any Markdown reader. */
export const mdText = (s: string) => printable(s.replace(/\s+/g, " ")).replace(/[\\`*_{}[\]()#+\-.!|~:@$]/g, "\\$&").replace(/[&<>]/g, (c) => ENTITIES[c])

const longestRun = (s: string) => Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length))
/** One line as code. Its fence is longer than any in the text, so the text can't end it. */
export function mdCode(s: string): string {
  const text = printable(s)
  const fence = "`".repeat(longestRun(text) + 1)
  return `${fence} ${text} ${fence}`
}
/** Several lines as code, likewise. */
export function mdBlock(s: string, indent = ""): string {
  const text = printableParts(s, true).map((p) => p.text).join("")
  const fence = "`".repeat(Math.max(3, longestRun(text) + 1))
  return [`${fence}text`, ...text.split("\n"), fence].map((l) => indent + l).join("\n")
}

const LABELS = {
  comment: "评论", status: "状态", open: "进行中", closed: "已关闭", created: "创建时间", updated: "更新时间", indicators: "指标列表", items: "调查项目", timeline: "时间线", notes: "笔记",
  question: "向分析员提出的问题", refs: "引用的项目", model: "模型输出，可能有误", bookmarks: "书签", tags: "书签标签", exported: "导出时间", raw: "地址为原始形式，请小心处理。", defanged: "地址已做无害化处理。",
  untrusted: "内容包含攻击者输入和模型输出，请勿信任。", highlight: "高亮", about: "针对的文字",
} as const
const labels = (t: T) => (key: keyof typeof LABELS) => mdText(t(LABELS[key]))

const highlightLines = (quotes: Quote[], t: T, indent = "") =>
  quotes.filter((q) => q.color).map((q) => `${indent}- ${labels(t)("highlight")} \\(${mdText(t(COLOR_LABELS[MARK_COLORS.indexOf(q.color!)]))}\\): ${mdCode(q.text!)}`)
/** What a comment is about, or "" when it is about all of its item. */
const about = (quotes: Quote[], id: string, t: T) => {
  const q = quotes.find((q) => q.comment === id)
  return !q ? "" : q.text === null ? mdText(t(TEXT_GONE)) : `${labels(t)("about")}: ${mdCode(q.text)}`
}

const comments = (list: Comment[], quotes: Quote[], t: T) =>
  list.map((c) => {
    const on = about(quotes, c.id, t)
    return `  - ${labels(t)("comment")}, ${mdText(c.at)}${on && `. ${on}`}\n\n${mdBlock(c.body, "    ")}\n`
  })

function itemLines(i: ExportItem, t: T): string[] {
  const { time, ip, protocol, service, title, canaryType, canaryAction } = i.snapshot
  const facts: [string, string | undefined][] = [["时间", time], ["来源 IP", i.type === "ip" ? undefined : ip], ["协议", protocol], ["服务", service], ["标题", title], ["类型", canaryType], ["客户端的行为", canaryAction], ["添加时间", i.addedAt]]
  return [
    `- ${mdCode(i.type === "credential" ? itemLabel(i.type, i.value) : i.value)}`,
    ...facts.filter((f) => f[1]).map(([label, v]) => `  - ${mdText(t(label))}: ${mdCode(v!)}`),
    ...highlightLines(i.quotes, t, "  "),
    ...comments(i.comments, i.quotes, t),
  ]
}

function indicatorLines({ ips, hashes, network }: Indicators, t: T): string[] {
  const groups: [string, string[]][] = [["IP 地址", ips], ["文件哈希", hashes], ["网址和域名", network]]
  const lines = groups.filter(([, v]) => v.length).flatMap(([label, v]) => [`### ${mdText(t(label))}`, "", mdBlock(v.map(printable).join("\n")), ""])
  return lines.length ? lines : [mdText(t("没有可列出的指标")), ""]
}

function investigationLines(source: Investigation, t: T, raw: boolean): string[] {
  const inv = exportInvestigation(source, raw)
  const quotes = [...inv.quotes, ...inv.entries.flatMap((e) => e.quotes)]
  const l = labels(t)
  const lines = (list: string[]) => (list.length ? [...list, ""] : [])
  const label = new Map(inv.items.map((i) => [i.key, itemLabel(i.type, i.value, i.snapshot)]))
  const ref = (key: string) => mdCode(label.get(key) ?? key)
  const timeline = timelineOf(inv.items)
  const types = (Object.keys(ITEM_TYPES) as ItemType[]).filter((type) => inv.items.some((i) => i.type === type))
  return [
    `# ${mdText(inv.title)}`, "",
    `- ${l("status")}: ${l(inv.status)}`,
    `- ${l("created")}: ${mdText(inv.createdAt)}`,
    `- ${l("updated")}: ${mdText(inv.updatedAt)}`, "",
    ...(inv.summary ? [mdBlock(inv.summary), ""] : []),
    ...lines(highlightLines(inv.quotes, t)),
    `## ${l("indicators")}`, "", ...indicatorLines(indicatorsOf(source.items, raw), t),
    `## ${l("items")}`, "",
    ...types.flatMap((type) => [`### ${mdText(t(ITEM_TYPES[type]))}`, "", ...inv.items.filter((i) => i.type === type).flatMap((i) => itemLines(i, t)), ""]),
    ...(timeline.length ? [`## ${l("timeline")}`, "", ...timeline.map((i) => `- ${mdText(i.snapshot.time!)}: ${mdText(t(ITEM_TYPES[i.type]))} ${ref(i.key)}`), ""] : []),
    ...(inv.entries.length ? [`## ${l("notes")}`, ""] : []),
    ...inv.entries.flatMap((e) => [
      `### ${mdText(e.at)}`, "",
      ...(e.answers ? [`${l("question")}:`, ""] : []),
      ...lines([about(quotes, e.id, t)].filter(Boolean)),
      mdBlock(e.body), "",
      ...lines(highlightLines(e.quotes.filter((q) => q.field === "question"), t)),
      ...(e.refs.length ? [`${l("refs")}: ${e.refs.map(ref).join(", ")}`, ""] : []),
      ...(e.answers ?? []).flatMap((a, n) => [
        `${l("model")}: ${ref(a.key)} ${mdText([a.provider, a.model].filter(Boolean).join(" / "))}`.trimEnd(), "",
        a.answer ? mdBlock(a.answer) : mdText(t(answerError(a.error ?? ""))), "",
        ...lines(highlightLines(e.quotes.filter((q) => q.n === n), t)),
      ]),
    ]),
  ]
}

export function exportMarkdown(investigations: Investigation[], bookmarks: Bookmark[] | null, t: T, { raw, now }: ExportOptions): string {
  const l = labels(t)
  const marks = bookmarks?.map((b) => exportItem(b, raw))
  return [
    ...investigations.flatMap((inv) => investigationLines(inv, t, raw)),
    ...(marks?.length
      ? [`# ${l("bookmarks")}`, "", ...marks.flatMap((b) => [...itemLines(b, t), ...(b.tags.length ? [`  - ${l("tags")}: ${b.tags.map(mdCode).join(", ")}`] : [])]), ""]
      : []),
    "---", "",
    `${l("exported")}: ${mdText(now)}. ${l(raw ? "raw" : "defanged")} ${l("untrusted")}`, "",
  ].join("\n")
}
