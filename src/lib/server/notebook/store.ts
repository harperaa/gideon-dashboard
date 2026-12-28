// The notebook file: DASHBOARD_DATA_DIR/ir-notebook.json, mode 0600, read and written only here.
// It holds the real values, so it needs no other file to be read and a purge can match them.
// What is always masked is masked in the answers (../response). References that got into the
// file are resolved when it is read.
import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import {
  canBookmark, isItemType, isTag, itemKey, MAX_FILE_BYTES, MAX_SNAPSHOT, normalizeValue, readSnapshot, SNAPSHOT_TEXTS,
  type Answer, type Bookmark, type Comment, type Entry, type Investigation, type Item, type Notebook, type NotebookErrorCode,
} from "@/lib/notebook/types"
import { cutText, resolveText, resolveTree, wholeWords } from "../always-mask"
import { writing } from "../shutdown"

export const NOTEBOOK_FILE = "ir-notebook.json"
const DAMAGED = /^ir-notebook\.damaged-[\w-]+\.json$/

const dataDir = () => process.env.DASHBOARD_DATA_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "data")
const inDir = (name: string) => path.join(/*turbopackIgnore: true*/ dataDir(), name)

export class NotebookError extends Error {
  constructor(readonly code: NotebookErrorCode) {
    super(code)
  }
}

const empty = (): Notebook => ({ version: 1, investigations: [], bookmarks: [] })

// ---- Reading ----

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === "string" ? v : "")
/** The readable ones of a list; a damaged record doesn't take the others with it. */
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

async function load(): Promise<Notebook> {
  const file = inDir(NOTEBOOK_FILE)
  let text: string
  try {
    text = await fs.readFile(file, "utf8")
  } catch (e) {
    // Only a missing file is an empty notebook. Any other failure must not end in overwriting it.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return empty()
    throw e
  }
  let v: unknown
  try {
    v = resolveTree(JSON.parse(text))
  } catch {}
  if (isObj(v) && typeof v.version === "number" && v.version > 1) throw new Error(`${NOTEBOOK_FILE} was written by a newer dashboard`)
  if (isObj(v) && Array.isArray(v.investigations) && Array.isArray(v.bookmarks)) {
    return { version: 1, investigations: list(v.investigations, readInvestigation), bookmarks: list(v.bookmarks, readBookmark) }
  }
  // Set aside, never deleted: someone may still get their notes out of it.
  const aside = `ir-notebook.damaged-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}.json`
  await fs.rename(file, inDir(aside))
  await fs.chmod(inDir(aside), 0o600).catch(() => {})
  console.warn(`notebook: ${NOTEBOOK_FILE} is damaged; kept as ${aside}`)
  return empty()
}

export async function damagedFiles(): Promise<string[]> {
  const names = await fs.readdir(/*turbopackIgnore: true*/ dataDir()).catch(() => [])
  return names.filter((n) => DAMAGED.test(n)).sort()
}
/** `name` is one that damagedFiles returned. */
export const readDamaged = async (name: string) => resolveText(await fs.readFile(inDir(name), "utf8"))
export const writeDamaged = (name: string, text: string) => replaceFile(name, text)

// ---- Writing ----

async function save(nb: Notebook) {
  const text = JSON.stringify(nb)
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new NotebookError("too_large")
  await replaceFile(NOTEBOOK_FILE, text)
}

/** Temp file, fsync, rename, fsync of the directory: a crash leaves the old file or the new one. */
async function replaceFile(name: string, text: string) {
  const dir = dataDir()
  await fs.mkdir(/*turbopackIgnore: true*/ dir, { recursive: true })
  const tmp = inDir(`.${NOTEBOOK_FILE}.${randomBytes(6).toString("hex")}.tmp`)
  try {
    const h = await fs.open(tmp, "wx", 0o600)
    try {
      await h.writeFile(text)
      await h.chmod(0o600) // regardless of umask
      await h.sync()
    } finally {
      await h.close()
    }
    await fs.rename(tmp, inDir(name))
  } catch (e) {
    await fs.unlink(tmp).catch(() => {})
    throw e
  }
  const d = await fs.open(/*turbopackIgnore: true*/ dir, "r").catch(() => null)
  if (d) await d.sync().catch(() => {}).finally(() => d.close())
}

// One queue for reads and writes, on globalThis because route handlers can be bundled
// separately: two changes at once must not lose one.
const g = globalThis as unknown as { __notebookQueue?: Promise<unknown> }
function queued<T>(work: () => Promise<T>): Promise<T> {
  const run = writing(() => (g.__notebookQueue ?? Promise.resolve()).then(work))
  g.__notebookQueue = run.catch(() => {})
  return run
}

/** The notebook as it is in the file. What is shown or searched comes from shownNotebook. */
export const readNotebook = (): Promise<Notebook> => queued(load)

/**
 * The notebook for an answer. A title or name of the greatest length was cut, maybe within a
 * value: by an older version, or before the value was listed. So it is shown up to its last
 * whole word. The file keeps what it has, for a purge to find.
 */
export async function shownNotebook(): Promise<Notebook> {
  const shown = <I extends Item>(item: I): I => {
    const snapshot = { ...item.snapshot }
    for (const k of SNAPSHOT_TEXTS) if (snapshot[k]) snapshot[k] = wholeWords(snapshot[k], MAX_SNAPSHOT)
    return { ...item, snapshot }
  }
  const nb = await readNotebook()
  return { ...nb, investigations: nb.investigations.map((inv) => ({ ...inv, items: inv.items.map(shown) })), bookmarks: nb.bookmarks.map(shown) }
}

/** Changes the notebook with `fn`, and saves it unless that throws. */
export const changeNotebook = <R>(fn: (nb: Notebook) => R): Promise<R> =>
  queued(async () => {
    const nb = await load()
    const result = fn(nb)
    await save(nb)
    return result
  })
