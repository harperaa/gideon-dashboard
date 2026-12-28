// The changes /api/notebook makes: a request checked field by field, then applied.
import { randomUUID } from "node:crypto"
import { byteLength } from "@/lib/analyst"
import {
  canBookmark, isItemType, isTag, itemKey, MAX_BOOKMARKS, MAX_COMMENTS, MAX_ENTRIES, MAX_INVESTIGATIONS, MAX_ITEMS, MAX_NOTE_BYTES, MAX_REFS, MAX_SUMMARY, MAX_TAGS, MAX_TITLE,
  normalizeValue, readSnapshot,
  type Answer, type Entry, type Investigation, type InvestigationRow, type Item, type Notebook, type NotebookIndex, type NotebookOp,
} from "@/lib/notebook/types"
import { isColor, MARK_FIELDS, MAX_HIGHLIGHTS, sameSpot, type MarkField, type Place, type TextRange } from "@/lib/notebook/marks"
import { cutText } from "../always-mask"
import { anchorOf, commentHash, newMarks, recordOf, withMarks, type Mark, type Marks } from "./marks"
import { changeNotebook, damagedFiles, damagedMarks, NotebookError, readBoth, shownNotebook } from "./store"

type Obj = Record<string, unknown>
const invalid = () => new NotebookError("invalid")

const text = (v: unknown): string => {
  if (typeof v !== "string" || !v.trim()) throw invalid()
  return v.trim()
}
const short = (v: unknown, max: number): string => {
  const s = text(v)
  if ([...s].length > max) throw new NotebookError("too_large")
  return s
}
const title = (v: unknown) => short(v, MAX_TITLE).replace(/\s+/g, " ")
const summary = (v: unknown) => (v === undefined || v === "" ? "" : short(v, MAX_SUMMARY))
const note = (v: unknown) => {
  const s = text(v)
  if (byteLength(s) > MAX_NOTE_BYTES) throw new NotebookError("too_large")
  return s
}

/** A new item from a request: a checked type and value, and only the known fields of its snapshot. */
function newItem(v: unknown, now: string): Item {
  const o = (typeof v === "object" && v !== null ? v : {}) as Obj
  if (!isItemType(o.type) || typeof o.value !== "string") throw invalid()
  const value = normalizeValue(o.type, o.value)
  if (value === null) throw invalid()
  return { key: itemKey(o.type, value), type: o.type, value, snapshot: readSnapshot(o.snapshot, cutText), addedAt: now, comments: [] }
}

const find = <T>(list: T[], is: (x: T) => boolean): T => {
  const x = list.find(is)
  if (!x) throw new NotebookError("not_found")
  return x
}
const room = (list: unknown[], max: number) => {
  if (list.length >= max) throw new NotebookError("too_large")
}

export const investigationOf = (nb: Notebook, id: unknown): Investigation => find(nb.investigations, (i) => i.id === id)
/** A closed investigation keeps its content as it is until it is opened again. */
export function openInvestigation(nb: Notebook, id: unknown): Investigation {
  const inv = investigationOf(nb, id)
  if (inv.status === "closed") throw new NotebookError("closed")
  return inv
}

function create(nb: Notebook, o: Obj, now: string): Investigation {
  room(nb.investigations, MAX_INVESTIGATIONS)
  const inv: Investigation = { id: randomUUID(), title: title(o.title), status: "open", summary: summary(o.summary), createdAt: now, updatedAt: now, items: [], entries: [] }
  nb.investigations.unshift(inv)
  return inv
}

/** References to items the investigation has, each once. */
function refs(inv: Investigation, v: unknown): string[] {
  if (v === undefined) return []
  if (!Array.isArray(v)) throw invalid()
  if (v.length > MAX_REFS) throw new NotebookError("too_large")
  const known = new Set(inv.items.map((i) => i.key))
  if (v.some((k) => !known.has(k as string))) throw new NotebookError("not_found")
  return [...new Set(v as string[])]
}

/** The item a comment is about, in an investigation or among the bookmarks. */
function thread(nb: Notebook, o: Obj, now: string): Item {
  if (o.investigation === undefined) return find(nb.bookmarks, (b) => b.key === o.key)
  const inv = openInvestigation(nb, o.investigation)
  const item = find(inv.items, (i) => i.key === o.key)
  inv.updatedAt = now
  return item
}

const addEntry = (inv: Investigation, e: Omit<Entry, "id" | "at">, now: string): string => {
  room(inv.entries, MAX_ENTRIES)
  const id = randomUUID()
  inv.entries.push({ id, at: now, ...e })
  inv.updatedAt = now
  return id
}

// ---- Highlights and commented texts ----

/** The record that a request names, in an open investigation or among the bookmarks. */
function place(nb: Notebook, o: Obj): Place {
  if (o.investigation === undefined) return { item: find(nb.bookmarks, (b) => b.key === o.key) }
  const inv = openInvestigation(nb, o.investigation)
  if (o.key !== undefined) return { inv, item: find(inv.items, (i) => i.key === o.key) }
  if (o.entry !== undefined) return { inv, entry: find(inv.entries, (e) => e.id === o.entry) }
  return { inv }
}

/** Where a selection is. Only its positions come from the request; the text is the one that is saved. */
function anchor(marks: Marks, at: Place, v: unknown) {
  const o = (typeof v === "object" && v !== null ? v : {}) as Obj
  if (!MARK_FIELDS.includes(o.field as MarkField) || (o.n !== undefined && !Number.isSafeInteger(o.n))) throw invalid()
  const found = anchorOf(marks, at, { field: o.field as MarkField, ...(o.n === undefined ? {} : { n: o.n as number }), from: o.from as number, to: o.to as number, check: o.check as number } satisfies TextRange)
  if (!found) throw invalid()
  if (found === "moved") throw new NotebookError("moved")
  return found
}

function highlight(marks: Marks, at: Place, o: Obj) {
  if (!isColor(o.color)) throw invalid()
  const mark: Mark = { id: randomUUID(), ...anchor(marks, at, o), color: o.color }
  // It takes in those it overlaps, so that no text has two colours.
  const over = marks.list.filter((m) => m.color !== undefined && m.record === mark.record && sameSpot(m, mark) && m.text === mark.text && m.start < mark.end && m.end > mark.start)
  mark.start = Math.min(mark.start, ...over.map((m) => m.start))
  mark.end = Math.max(mark.end, ...over.map((m) => m.end))
  const others = marks.list.filter((m) => !over.includes(m))
  if (others.filter((m) => m.color !== undefined && m.record === mark.record).length >= MAX_HIGHLIGHTS) throw new NotebookError("marks_full")
  marks.list = [...others, mark]
}

const findHighlight = (marks: Marks, at: Place, id: unknown): Mark => {
  const record = recordOf(marks, at)
  return find(marks.list, (m) => m.id === id && m.color !== undefined && m.record === record)
}

/** How a change uses the marks, see changeNotebook. */
export const marksUse = (o: unknown) => {
  const { op, on } = (typeof o === "object" && o !== null ? o : {}) as Obj
  if (op === "highlight" || op === "recolor" || op === "unhighlight") return "only"
  return (op === "addComment" || op === "addEntry") && on !== undefined ? "add" : "follow"
}

/**
 * Applies one change to `nb` and `marks`, or throws a NotebookError. Returns the ID of the
 * investigation it was about, or of the comment that was added. `marks` is null when there are none to be had.
 */
export function applyOp(nb: Notebook, input: unknown, now = new Date().toISOString(), marks: Marks | null = newMarks()): { id?: string } {
  if (typeof input !== "object" || input === null) throw invalid()
  const o = input as Obj
  if (!marks && marksUse(o) !== "follow") throw new NotebookError("marks_unreadable")
  switch (o.op as NotebookOp["op"]) {
    case "highlight":
      highlight(marks!, place(nb, o), o)
      return {}
    case "recolor":
      if (!isColor(o.color)) throw invalid()
      findHighlight(marks!, place(nb, o), o.mark).color = o.color
      return {}
    case "unhighlight": {
      const mark = findHighlight(marks!, place(nb, o), o.mark)
      marks!.list = marks!.list.filter((m) => m !== mark)
      return {}
    }
    case "create":
      return { id: create(nb, o, now).id }
    case "update": {
      const inv = investigationOf(nb, o.investigation)
      if (o.status !== undefined && o.status !== "open" && o.status !== "closed") throw invalid()
      if (o.title !== undefined) inv.title = title(o.title)
      if (o.summary !== undefined) inv.summary = summary(o.summary)
      if (o.status) inv.status = o.status as Investigation["status"]
      inv.updatedAt = now
      return { id: inv.id }
    }
    case "delete":
      investigationOf(nb, o.investigation)
      nb.investigations = nb.investigations.filter((i) => i.id !== o.investigation)
      return {}
    case "addItem": {
      const item = newItem(o.item, now)
      if (o.note !== undefined && o.note !== "") item.comments.push({ id: randomUUID(), body: note(o.note), at: now })
      const inv = o.investigation === undefined ? create(nb, o, now) : openInvestigation(nb, o.investigation)
      if (inv.items.some((i) => i.key === item.key)) throw new NotebookError("exists")
      room(inv.items, MAX_ITEMS)
      inv.items.push(item)
      inv.updatedAt = now
      return { id: inv.id }
    }
    case "removeItem": {
      const inv = openInvestigation(nb, o.investigation)
      find(inv.items, (i) => i.key === o.key)
      inv.items = inv.items.filter((i) => i.key !== o.key)
      for (const e of inv.entries) e.refs = e.refs.filter((r) => r !== o.key)
      inv.updatedAt = now
      return { id: inv.id }
    }
    case "addComment": {
      const item = thread(nb, o, now)
      room(item.comments, MAX_COMMENTS)
      const comment = { id: randomUUID(), body: note(o.body), at: now }
      if (o.on !== undefined) marks!.list.push({ id: randomUUID(), ...anchor(marks!, place(nb, o), o.on), comment: commentHash(marks!, comment.id) })
      item.comments.push(comment)
      return { id: comment.id }
    }
    case "editComment":
      Object.assign(find(thread(nb, o, now).comments, (c) => c.id === o.comment), { body: note(o.body), editedAt: now })
      return {}
    case "deleteComment": {
      const item = thread(nb, o, now)
      find(item.comments, (c) => c.id === o.comment)
      item.comments = item.comments.filter((c) => c.id !== o.comment)
      return {}
    }
    case "addEntry": {
      const inv = openInvestigation(nb, o.investigation)
      if (o.on === undefined) {
        addEntry(inv, { body: note(o.body), refs: refs(inv, o.refs) }, now)
        return { id: inv.id }
      }
      // An answer or a summary has no comments of its own, so a note is the comment. An older version shows it as one.
      const { entry } = (o.on ?? {}) as Obj
      const at = anchor(marks!, place(nb, { investigation: inv.id, entry }), o.on)
      const id = addEntry(inv, { body: note(o.body), refs: refs(inv, o.refs) }, now)
      marks!.list.push({ id: randomUUID(), ...at, comment: commentHash(marks!, id) })
      return { id }
    }
    case "editEntry": {
      const inv = openInvestigation(nb, o.investigation)
      const entry = find(inv.entries, (e) => e.id === o.entry)
      if (entry.answers) throw invalid() // the record of what the model was asked and said
      Object.assign(entry, { body: note(o.body), refs: refs(inv, o.refs), editedAt: now })
      inv.updatedAt = now
      return { id: inv.id }
    }
    case "deleteEntry": {
      const inv = openInvestigation(nb, o.investigation)
      find(inv.entries, (e) => e.id === o.entry)
      inv.entries = inv.entries.filter((e) => e.id !== o.entry)
      inv.updatedAt = now
      return { id: inv.id }
    }
    case "bookmark": {
      const item = newItem(o.item, now)
      if (!canBookmark(item.type)) throw invalid()
      if (nb.bookmarks.some((b) => b.key === item.key)) return {} // starred in another tab
      room(nb.bookmarks, MAX_BOOKMARKS)
      nb.bookmarks.unshift({ ...item, type: item.type, tags: [] })
      return {}
    }
    case "unbookmark": {
      const mark = nb.bookmarks.find((b) => b.key === o.key)
      const record = mark && marks?.list.length ? recordOf(marks, { item: mark }) : null
      if (mark && o.force !== true && (mark.comments.length || marks?.list.some((m) => m.record === record))) throw new NotebookError("has_comments")
      nb.bookmarks = nb.bookmarks.filter((b) => b !== mark)
      return {}
    }
    case "tag": {
      const mark = find(nb.bookmarks, (b) => b.key === o.key)
      if (!Array.isArray(o.tags) || !o.tags.every(isTag)) throw invalid()
      const tags = [...new Set(o.tags as string[])]
      if (tags.length > MAX_TAGS) throw new NotebookError("too_large")
      mark.tags = tags
      return {}
    }
    default:
      throw invalid()
  }
}

export const changeWith = (op: unknown) => changeNotebook((nb, marks) => applyOp(nb, op, undefined, marks), marksUse(op))

/** Saves an analyst run, also when the investigation was closed while the model was answering. */
export const saveAnswers = (investigation: string, question: string, answers: Answer[]) =>
  changeNotebook((nb) => {
    const inv = investigationOf(nb, investigation)
    const known = new Set(inv.items.map((i) => i.key))
    addEntry(inv, { body: question, refs: answers.map((a) => a.key).filter((k) => known.has(k)), answers }, new Date().toISOString())
  })

/** The investigations with `q` in their title, items, notes, comments or answers, in any case. */
export async function searchNotebook(q: string): Promise<string[]> {
  const needle = q.toLowerCase()
  const has = (...texts: (string | undefined)[]) => texts.some((s) => s?.toLowerCase().includes(needle))
  return (await shownNotebook()).investigations
    .filter(
      (inv) =>
        has(inv.title, inv.summary) ||
        inv.items.some((i) => has(i.value, ...Object.values(i.snapshot), ...i.comments.map((c) => c.body))) ||
        inv.entries.some((e) => has(e.body, ...(e.answers ?? []).map((a) => a.answer))),
    )
    .map((inv) => inv.id)
}

export async function notebookIndex(): Promise<NotebookIndex> {
  const both = await readBoth() // first, for it sets a damaged file aside
  const [damaged, aside] = [await damagedFiles(), await damagedMarks()]
  const nb = withMarks(...both, { bookmarks: true }) // last, for the positions are those of the list as it is now
  // Without a prototype: keys hold attacker text.
  const members: Record<string, number[]> = Object.create(null)
  nb.investigations.forEach((inv, n) => {
    for (const { key } of inv.items) (members[key] ??= []).push(n)
  })
  const row = ({ items, entries, ...rest }: Investigation): InvestigationRow => ({ ...rest, items: items.length, entries: entries.length })
  return { investigations: nb.investigations.map(row), bookmarks: nb.bookmarks, members, damaged, ...(aside.length ? { damagedMarks: aside } : {}) }
}
