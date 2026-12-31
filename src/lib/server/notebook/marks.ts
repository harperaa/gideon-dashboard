// Highlights, and the texts that comments are about, as they are kept beside the notebook:
// ir-notebook-marks.json, read and written by ./store.
//
// That file has no text and no value in it. A record is named by a keyed hash, for the key of
// an item has the value in it. A place is a start and an end in the real text, with a keyed hash
// of all of that text: when the text is another one, the place means nothing and is not used.
//
// The browser has the masked text. Its positions are turned into real ones here, by the
// server's own copy of the text, and real ones into those of the text as it is masked now. A
// mask is only ever marked as a whole, so a mark says nothing about what is behind it.
import { createHash, createHmac, randomBytes } from "node:crypto"
import { hasRef, refParts } from "@/lib/mask-ref"
import { isColor, MARK_FIELDS, sameSpot, textAt, textCheck, type MarkField, type Place, type TextMark, type TextRange, type TextSpot } from "@/lib/notebook/marks"
import { MAX_SNAPSHOT, SNAPSHOT_TEXTS, type Bookmark, type Investigation, type InvestigationRow, type Item, type Notebook } from "@/lib/notebook/types"
import { listSources, maskAlone, maskOut, resolveText, wholeWords } from "../always-mask"

/** A highlight has a colour, and what a comment is about has the hash of the comment's ID. */
export interface Mark extends TextSpot {
  id: string
  /** Hash of the record. */
  record: string
  /** Hash of the whole text. */
  text: string
  start: number
  end: number
  color?: number
  comment?: string
}
export interface Marks {
  /** Of the hashes, hexadecimal. */
  key: string
  list: Mark[]
}

export const newMarks = (): Marks => ({ key: randomBytes(32).toString("hex"), list: [] })

// ---- The file ----

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const isHash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v)
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0

function readMark(o: unknown): Mark | null {
  if (!isObj(o) || typeof o.id !== "string" || !/^[\w-]{1,64}$/.test(o.id) || !isHash(o.record) || !isHash(o.text)) return null
  if (!MARK_FIELDS.includes(o.field as MarkField) || !isCount(o.start) || !isCount(o.end) || o.end <= o.start) return null
  if (o.n !== undefined && !isCount(o.n)) return null
  if (isColor(o.color) === isHash(o.comment)) return null
  return {
    id: o.id, record: o.record, field: o.field as MarkField, ...(o.n === undefined ? {} : { n: o.n }), text: o.text, start: o.start, end: o.end,
    ...(isColor(o.color) ? { color: o.color } : { comment: o.comment as string }),
  }
}

export const marksText = ({ key, list }: Marks) => JSON.stringify({ version: 1, key, marks: list })
/** The marks in the text of the file. "newer" when another version of the dashboard wrote it, null when it is damaged. */
export function parseMarks(text: string): Marks | "newer" | null {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObj(v)) return null
  if (typeof v.version === "number" && v.version > 1) return "newer"
  if (v.version !== 1 || typeof v.key !== "string" || !/^[0-9a-f]{64}$/.test(v.key) || !Array.isArray(v.marks)) return null
  return { key: v.key, list: v.marks.map(readMark).filter((m) => m !== null) }
}

// ---- Records ----

const hash = ({ key }: Marks, purpose: string, data: string) => createHmac("sha256", Buffer.from(key, "hex")).update(`${purpose}\0`).update(data).digest("hex").slice(0, 32)

/** With the time an item was added: one that was removed and is added again starts without marks. */
export const recordOf = (marks: Marks, { inv, item, entry }: Place): string =>
  hash(marks, "record", JSON.stringify([inv?.id ?? null, ...(item ? ["item", item.key, item.addedAt] : entry ? ["entry", entry.id] : ["summary"])]))
export const textHash = (marks: Marks, text: string) => hash(marks, "text", text)
export const commentHash = (marks: Marks, id: string) => hash(marks, "comment", id)

function* placesOf(nb: Notebook): Generator<Place> {
  for (const item of nb.bookmarks) yield { item }
  for (const inv of nb.investigations) {
    yield { inv }
    for (const item of inv.items) yield { inv, item }
    for (const entry of inv.entries) yield { inv, entry }
  }
}

const byRecord = (list: Mark[]) => {
  const out = new Map<string, Mark[]>()
  for (const m of list) out.set(m.record, [...(out.get(m.record) ?? []), m])
  return out
}

/** What can be a comment on a text of the record: those of the item, or else the notes. */
const commentsAt = ({ inv, item }: Place) => item?.comments ?? inv?.entries ?? []

/**
 * Takes out what means nothing any more: marks of records and comments that are gone, and
 * highlights of a text that was changed. A comment whose text was changed keeps its mark, which says so.
 */
export function prune(marks: Marks, nb: Notebook) {
  if (!marks.list.length) return
  const of = byRecord(marks.list)
  const keep = new Set<Mark>()
  for (const place of placesOf(nb)) {
    const here = of.get(recordOf(marks, place))
    if (!here) continue
    const comments = new Set(here.some((m) => m.comment) ? commentsAt(place).map((c) => commentHash(marks, c.id)) : [])
    for (const m of here) {
      const text = textAt(place, m)
      if (text !== undefined && (m.comment ? comments.has(m.comment) : textHash(marks, text) === m.text)) keep.add(m)
    }
  }
  if (keep.size < marks.list.length) marks.list = marks.list.filter((m) => keep.has(m))
}

/** Takes out the marks of all texts that a purge changed, those of comments too. */
export function dropScrubbed(marks: Marks, before: Notebook, after: Notebook) {
  if (!marks.list.length) return
  const of = byRecord(marks.list)
  const texts = (nb: Notebook) => {
    const out = new Map<Mark, string | undefined>()
    for (const place of placesOf(nb)) for (const m of of.get(recordOf(marks, place)) ?? []) out.set(m, textAt(place, m))
    return out
  }
  const [was, is] = [texts(before), texts(after)]
  marks.list = marks.list.filter((m) => was.get(m) === is.get(m))
}

// ---- Positions ----

/** An item for an answer: a text that was cut when it was saved ends at its last whole word (see shownNotebook). */
export function shownItem<I extends Item>(item: I): I {
  const snapshot = { ...item.snapshot }
  for (const k of SNAPSHOT_TEXTS) if (snapshot[k]) snapshot[k] = wholeWords(snapshot[k], MAX_SNAPSHOT)
  return { ...item, snapshot }
}
const shownPlace = (p: Place): Place => (p.item ? { ...p, item: shownItem(p.item) } : p)
/** The list of the investigations, without their content, and the bookmarks. */
export const listOf = ({ investigations, bookmarks }: Notebook): { investigations: InvestigationRow[]; bookmarks: Bookmark[] } => ({
  investigations: investigations.map(({ items, entries, ...rest }) => ({ ...rest, items: items.length, entries: entries.length })), bookmarks,
})

/** The last answer that was masked as a whole. On globalThis, because each route can have its own copy of this module. */
const store = globalThis as typeof globalThis & { __markedAnswer?: { state: string; masked: unknown } }
/** `answer` masked, or what that gave the last time, for the same answer and the same list. */
function maskedAnswer<T>(answer: T): T {
  const state = createHash("sha256").update(JSON.stringify([listSources().stamp, answer])).digest("hex")
  if (store.__markedAnswer?.state !== state) store.__markedAnswer = { state, masked: maskOut(answer) }
  return store.__markedAnswer.masked as T
}

/** One text of a place, with nothing else of its record but what it is made from. */
function onlyText({ inv, item, entry }: Place, { field, n }: TextSpot) {
  if (item) return { items: [{ ...shownItem(item), comments: [] }] }
  if (entry) return { entries: [{ ...entry, body: field === "question" ? entry.body : "", answers: entry.answers?.map((a, i) => (i === n ? a : { ...a, answer: "" })) }] }
  return { summary: inv?.summary ?? "" }
}

/**
 * Gives the texts of a place in `inv`, or without it among the bookmarks, as the browser has them.
 * Nearly every text is masked in the same way whatever else is in the answer, so only that text is
 * masked. When it takes more than its share of the search (see maskOut), all of the answer is, and
 * in the same order: one investigation, or listOf.
 */
function maskedTexts(nb: Notebook, inv?: Pick<Investigation, "id">): (place: Place, spot: TextSpot) => string | undefined {
  const all = inv && nb.investigations.find((i) => i.id === inv.id)
  let masked: Investigation | undefined
  let bookmarks: Bookmark[] | undefined
  return (place, spot) => {
    const { item, entry } = place
    if (inv && !all) return undefined
    if (!masked && !bookmarks) {
      const alone = maskAlone(onlyText(place, spot))
      if (alone) return textAt({ inv: alone.summary === undefined ? undefined : { summary: alone.summary }, item: alone.items?.[0], entry: alone.entries?.[0] }, spot)
    }
    if (!all) {
      bookmarks ??= maskedAnswer(listOf({ ...nb, bookmarks: nb.bookmarks.map(shownItem) })).bookmarks
      return textAt({ item: bookmarks[nb.bookmarks.findIndex((b) => b.key === item?.key)] }, spot)
    }
    masked ??= maskedAnswer({ ...all, items: all.items.map(shownItem) })
    if (item) return textAt({ item: masked.items[all.items.findIndex((i) => i.key === item.key)] }, spot)
    return textAt(entry ? { entry: masked.entries[all.entries.findIndex((e) => e.id === entry.id)] } : { inv: masked }, spot)
  }
}

/** A part of the masked text, and the part of the real one that it stands for. */
interface Segment { from: number; to: number; start: number; end: number; mask: boolean }

/** What a mask stands for, as it is in `real` at `at`. In the value of a credential, which is JSON, it can have escapes. */
function behind(mask: string, real: string, at: number): string | null {
  // One that stayed in the saved text (see resolveText).
  if (real.startsWith(mask, at)) return mask
  const value = resolveText(mask)
  if (hasRef(value)) return null
  if (real.startsWith(value, at)) return value
  try {
    const plain: unknown = JSON.parse(`"${value}"`)
    return typeof plain === "string" && plain && real.startsWith(plain, at) ? plain : null
  } catch {
    return null
  }
}

/** How the masked text goes with the real one, or null when it doesn't: then nothing is marked. */
export function segmentsOf(real: string, masked: string): Segment[] | null {
  const out: Segment[] = []
  let from = 0
  let start = 0
  for (const part of refParts(masked)) {
    if (!part.text) continue
    const value = part.id ? behind(part.text, real, start) : real.startsWith(part.text, start) ? part.text : null
    if (value === null) return null
    out.push({ from, to: (from += part.text.length), start, end: (start += value.length), mask: !!part.id })
  }
  return start === real.length ? out : null
}

const isInPair = (s: string, i: number) => i > 0 && i < s.length && /[\ud800-\udbff]/.test(s[i - 1]) && /[\udc00-\udfff]/.test(s[i])

/** The part of the real text that a selection in the masked one is about. What it has of a mask, it has all of. */
export function toReal(real: string, segments: Segment[], from: number, to: number): { start: number; end: number } | null {
  let start = -1
  let end = -1
  for (const s of segments) {
    if (s.to <= from || s.from >= to) continue
    if (start < 0) start = s.mask ? s.start : s.start + Math.max(0, from - s.from)
    end = s.mask ? s.end : s.start + Math.min(s.to, to) - s.from
  }
  if (start < 0) return null
  if (isInPair(real, start)) start--
  if (isInPair(real, end)) end++
  return end > start ? { start, end } : null
}

/** The part of the masked text that shows a part of the real one, or null when nothing of it is shown. */
export function toMasked(segments: Segment[], start: number, end: number): { from: number; to: number } | null {
  let from = -1
  let to = -1
  for (const s of segments) {
    if (s.end <= start || s.start >= end) continue
    if (from < 0) from = s.mask ? s.from : s.from + Math.max(0, start - s.start)
    to = s.mask ? s.to : s.from + Math.min(s.end, end) - s.start
  }
  return from < 0 ? null : { from, to }
}

/**
 * Where a selection is in the text that is saved. "moved" when the browser had another text:
 * it was changed, or the list of what is masked was.
 */
export function anchorOf(marks: Marks, nb: Notebook, place: Place, r: TextRange): Pick<Mark, "record" | "field" | "n" | "text" | "start" | "end"> | "moved" | null {
  const saved = textAt(place, r)
  const real = textAt(shownPlace(place), r)
  if (saved === undefined || !real) return null
  const masked = maskedTexts(nb, place.inv)(place, r)
  if (masked === undefined) return null
  if (textCheck(masked) !== r.check) return "moved"
  if (!isCount(r.from) || !isCount(r.to) || r.to <= r.from || r.to > masked.length) return null
  const segments = saved.startsWith(real) ? segmentsOf(real, masked) : null
  const found = segments && toReal(real, segments, r.from, r.to)
  if (!found) return null
  return { record: recordOf(marks, place), field: r.field, ...(r.n === undefined ? {} : { n: r.n }), text: textHash(marks, saved), ...found }
}

/** The marks of a record for an answer, in the order of the text. */
function marksAt(marks: Marks, place: Place, of: Map<string, Mark[]>, maskedAt: ReturnType<typeof maskedTexts>): TextMark[] {
  const here = of.get(recordOf(marks, place))
  if (!here) return []
  const shown = shownPlace(place)
  const texts: { spot: TextSpot; saved: string; segments: Segment[] | null }[] = []
  const comments = new Map(here.some((m) => m.comment) ? commentsAt(place).map((c) => [commentHash(marks, c.id), c.id]) : [])
  const out: TextMark[] = []
  for (const m of here) {
    const comment = m.comment && comments.get(m.comment)
    if (m.comment && !comment) continue
    let text = texts.find((x) => sameSpot(x.spot, m))
    if (!text) {
      const [saved = "", real = ""] = [textAt(place, m), textAt(shown, m)]
      texts.push((text = { spot: m, saved: textHash(marks, saved), segments: saved.startsWith(real) ? segmentsOf(real, maskedAt(place, m) ?? "") : null }))
    }
    const spot = { field: m.field, ...(m.n === undefined ? {} : { n: m.n }) }
    const found = text.saved === m.text && text.segments ? toMasked(text.segments, m.start, m.end) : null
    if (comment) out.push({ ...spot, comment, ...(found ?? { from: 0, to: 0, gone: true }) })
    else if (found) out.push({ ...spot, id: m.id, color: m.color, ...found })
  }
  return out.sort((a, b) => a.from - b.from || a.to - b.to)
}

/** `nb` as it is shown, with the marks in the investigations and bookmarks that are asked for. */
export function withMarks(nb: Notebook, marks: Marks | null, only: { investigation?: string; bookmarks?: boolean } = {}): Notebook {
  const of = byRecord(marks?.list ?? [])
  const marker = (inv?: Investigation) => {
    const maskedAt = maskedTexts(nb, inv)
    return <R extends object>(place: Place, record: R): R => {
      const list = of.size ? marksAt(marks!, place, of, maskedAt) : []
      return list.length ? { ...record, marks: list } : record
    }
  }
  const atBookmark = marker()
  return {
    ...nb,
    bookmarks: nb.bookmarks.map((item) => (only.investigation === undefined ? atBookmark({ item }, shownItem(item)) : shownItem(item))),
    investigations: nb.investigations.map((inv) => {
      const items = inv.items.map(shownItem)
      if (only.bookmarks || (only.investigation !== undefined && only.investigation !== inv.id)) return { ...inv, items }
      const at = marker(inv)
      return at({ inv }, { ...inv, items: items.map((shown, i) => at({ inv, item: inv.items[i] }, shown)), entries: inv.entries.map((entry) => at({ inv, entry }, entry)) })
    }),
  }
}
