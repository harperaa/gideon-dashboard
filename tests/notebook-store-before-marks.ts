import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import {
  canBookmark, isItemType, isTag, itemKey, MAX_FILE_BYTES, normalizeValue, readSnapshot,
  type Answer, type Bookmark, type Comment, type Entry, type Investigation, type Item, type Notebook,
} from "@/lib/notebook/types"
import { cutText, resolveTree } from "@/lib/server/always-mask"

// The reader and writer of ir-notebook.json as they were at commit e99ba90, before there were
// highlights: what runs after a rollback. A copy of src/lib/server/notebook/store.ts of then,
// without the queue. Not to be changed with the code.

const NOTEBOOK_FILE = "ir-notebook.json"
const inDir = (name: string) => path.join(process.env.DASHBOARD_DATA_DIR!, name)
const empty = (): Notebook => ({ version: 1, investigations: [], bookmarks: [] })

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === "string" ? v : "")
const list = <T>(v: unknown, read: (o: Obj) => T | null): T[] => (Array.isArray(v) ? v.filter(isObj).map(read).filter((x) => x !== null) : [])
const edited = (o: Obj) => (str(o.editedAt) ? { editedAt: str(o.editedAt) } : {})

const readComment = (o: Obj): Comment | null => (str(o.id) && str(o.body) ? { id: str(o.id), body: str(o.body), at: str(o.at), ...edited(o) } : null)

function readItem(o: Obj): Item | null {
  const value = isItemType(o.type) ? normalizeValue(o.type, str(o.value)) : null
  if (!isItemType(o.type) || value === null) return null
  return { key: itemKey(o.type, value), type: o.type, value, snapshot: readSnapshot(o.snapshot, cutText), addedAt: str(o.addedAt), comments: list(o.comments, readComment) }
}

function readBookmark(o: Obj): Bookmark | null {
  const item = readItem(o)
  return item && canBookmark(item.type) ? { ...item, type: item.type, tags: Array.isArray(o.tags) ? o.tags.filter(isTag) : [] } : null
}

function readAnswer(o: Obj): Answer | null {
  if (!str(o.key)) return null
  if (!str(o.answer)) return { key: str(o.key), error: str(o.error) || "model_failed" }
  return { key: str(o.key), answer: str(o.answer), provider: str(o.provider), model: str(o.model), ...(o.clipped === true ? { clipped: true } : {}) }
}

function readEntry(o: Obj): Entry | null {
  if (!str(o.id) || !str(o.body)) return null
  return {
    id: str(o.id), at: str(o.at), ...edited(o), body: str(o.body),
    refs: Array.isArray(o.refs) ? o.refs.filter((r): r is string => typeof r === "string") : [],
    ...(Array.isArray(o.answers) ? { answers: list(o.answers, readAnswer) } : {}),
  }
}

function readInvestigation(o: Obj): Investigation | null {
  if (!str(o.id) || !str(o.title)) return null
  return {
    id: str(o.id), title: str(o.title), status: o.status === "closed" ? "closed" : "open", summary: str(o.summary),
    createdAt: str(o.createdAt), updatedAt: str(o.updatedAt), items: list(o.items, readItem), entries: list(o.entries, readEntry),
  }
}

export async function loadBefore(): Promise<Notebook> {
  let text: string
  try {
    text = await fs.readFile(inDir(NOTEBOOK_FILE), "utf8")
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return empty()
    throw e
  }
  const v: unknown = resolveTree(JSON.parse(text))
  if (isObj(v) && typeof v.version === "number" && v.version > 1) throw new Error(`${NOTEBOOK_FILE} was written by a newer dashboard`)
  if (isObj(v) && Array.isArray(v.investigations) && Array.isArray(v.bookmarks)) {
    return { version: 1, investigations: list(v.investigations, readInvestigation), bookmarks: list(v.bookmarks, readBookmark) }
  }
  throw new Error("set aside as damaged")
}

async function replaceFile(name: string, text: string) {
  const tmp = inDir(`.${NOTEBOOK_FILE}.${randomBytes(6).toString("hex")}.tmp`)
  const h = await fs.open(tmp, "wx", 0o600)
  try {
    await h.writeFile(text)
    await h.chmod(0o600)
    await h.sync()
  } finally {
    await h.close()
  }
  await fs.rename(tmp, inDir(name))
}

export async function changeBefore(fn: (nb: Notebook) => unknown) {
  const nb = await loadBefore()
  fn(nb)
  const text = JSON.stringify(nb)
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new Error("too_large")
  await replaceFile(NOTEBOOK_FILE, text)
}
