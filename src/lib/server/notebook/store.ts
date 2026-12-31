// The notebook file: DASHBOARD_DATA_DIR/ir-notebook.json, mode 0600, read and written only here.
// It holds the real values, so it needs no other file to be read and a purge can match them.
// What is always masked is masked in the answers (../response). References that got into the
// file are resolved when it is read. Only a mask whose value nothing would mask in its text stays
// one in the file: a username of one or two letters in a title, which a purge doesn't look for either.
//
// Highlights and the places of comments are in a file of their own beside it (./marks), so that
// the notebook file stays one that older versions read and write without losing anything. The two
// can't be written at once. The notebook goes first: after a crash in between, a comment is there
// without its place, and a mark whose record is gone is ignored and removed by the next change.
import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { MAX_MARKS, MAX_MARKS_BYTES } from "@/lib/notebook/marks"
import {
  canBookmark, isItemType, isTag, itemKey, MAX_FILE_BYTES, normalizeValue, readSnapshot,
  type Answer, type Bookmark, type Comment, type Entry, type Investigation, type Item, type Notebook, type NotebookErrorCode,
} from "@/lib/notebook/types"
import { cutText, resolveAll, resolveTree } from "../always-mask"
import { writing } from "../shutdown"
import { marksText, newMarks, parseMarks, prune, withMarks, type Marks } from "./marks"

export const NOTEBOOK_FILE = "ir-notebook.json"
export const MARKS_FILE = "ir-notebook-marks.json"
const DAMAGED = /^ir-notebook\.damaged-[\w-]+\.json$/
const DAMAGED_MARKS = /^ir-notebook-marks\.damaged-[\w-]+\.json$/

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
  await setAside(NOTEBOOK_FILE)
  // Its marks go with it. The next change would remove them all, for none of their records is there now.
  await setAside(MARKS_FILE).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e
  })
  return empty()
}

/** Never deleted: someone may still get their notes out of it. */
async function setAside(name: string) {
  const aside = `${name.replace(/\.json$/, "")}.damaged-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}.json`
  await fs.rename(inDir(name), inDir(aside))
  await fs.chmod(inDir(aside), 0o600).catch(() => {})
  console.warn(`notebook: ${name} is damaged; kept as ${aside}`)
}

/**
 * The marks. Null when the file is there and can't be used, or a newer version wrote it: the
 * notebook is then shown without marks, and the file stays as it is.
 */
async function loadMarks(): Promise<Marks | null> {
  try {
    const marks = parseMarks(await fs.readFile(inDir(MARKS_FILE), "utf8"))
    if (marks === "newer") {
      console.warn(`notebook: ${MARKS_FILE} was written by a newer dashboard`)
      return null
    }
    if (marks) return marks
    await setAside(MARKS_FILE)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== "ENOENT") {
      console.warn(`notebook: ${MARKS_FILE} can't be read (${code ?? "error"})`)
      return null
    }
  }
  return newMarks()
}

const filesLike = async (name: RegExp) => (await fs.readdir(/*turbopackIgnore: true*/ dataDir()).catch(() => [])).filter((n) => name.test(n)).sort()
export const damagedFiles = () => filesLike(DAMAGED)
/** They have no text in them, so a purge doesn't look at these. */
export const damagedMarks = () => filesLike(DAMAGED_MARKS)
/** `name` is one that damagedFiles returned. */
export const readDamaged = async (name: string) => resolveAll(await fs.readFile(inDir(name), "utf8"))
export const writeDamaged = (name: string, text: string) => replaceFile(name, text)

// ---- Writing ----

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

/** Both files, as they are at the same moment. For withMarks, right before the answer is masked. */
export const readBoth = (): Promise<readonly [Notebook, Marks | null]> => queued(async () => [await load(), await loadMarks()] as const)

/**
 * The notebook for an answer. A title or name of the greatest length was cut, maybe within a
 * value: by an older version, or before the value was listed. So it is shown up to its last
 * whole word. The file keeps what it has, for a purge to find. `only` says which records get
 * their marks. The positions are those in the answer when it is masked right after this.
 */
export async function shownNotebook(only?: Parameters<typeof withMarks>[2]): Promise<Notebook> {
  return only ? withMarks(...(await readBoth()), only) : withMarks(await readNotebook(), null)
}

/**
 * What a change does to the marks. "follow": it only makes some of them go. "add": it is a
 * comment with a place. "only": it leaves the notebook as it is, and its file too.
 */
export type MarksUse = "follow" | "add" | "only"

/** Changes the notebook with `fn`, and saves it unless that throws. `marks` is null when their file can't be used. */
export const changeNotebook = <R>(fn: (nb: Notebook, marks: Marks | null) => R, use: MarksUse = "follow"): Promise<R> =>
  queued(async () => {
    const nb = await load()
    const marks = await loadMarks()
    if (!marks && use !== "follow") throw new NotebookError("marks_unreadable")
    const before = marks && marksText(marks)
    // First too: what is added now must not get the marks of what was there before.
    if (marks) prune(marks, nb)
    const result = fn(nb, marks)
    if (marks) prune(marks, nb)
    const text = JSON.stringify(nb)
    if (use !== "only" && Buffer.byteLength(text) > MAX_FILE_BYTES) throw new NotebookError("too_large")
    const after = marks && marksText(marks)
    if (use !== "follow" && (marks!.list.length > MAX_MARKS || Buffer.byteLength(after!) > MAX_MARKS_BYTES)) throw new NotebookError("marks_full")

    if (use !== "only") await replaceFile(NOTEBOOK_FILE, text)
    if (after !== null && after !== before) {
      try {
        await replaceFile(MARKS_FILE, after)
      } catch (e) {
        console.error(`notebook: ${MARKS_FILE} can't be saved: ${(e as Error).message}`)
        // Marks that should have gone mean nothing without their records, and are tried again.
        if (use !== "follow") throw new NotebookError(use === "add" ? "unplaced" : "marks_unreadable")
      }
    }
    return result
  })
