// Takes someone's own data out of the notebook, for ../purge-stores. Stored values are the
// real ones, never masked, so they can always be matched.
import { isItemType, parseCredential, type Bookmark, type Investigation, type Item, type Notebook, type Snapshot } from "@/lib/notebook/types"
import { PURGED, type OwnText } from "@/lib/purge/core"
import { dropScrubbed } from "./marks"
import { changeNotebook, damagedFiles, readDamaged, readNotebook, writeDamaged } from "./store"

export { PURGED }

/** Whose data to look for. Both see one text at a time: a value, a title, a whole note. */
export type TextMatcher = Pick<OwnText, "match" | "replace">
/** Told of each record that is counted, with the texts in which the matches are. */
export type Seen = (texts: string[]) => void

/** What was or would be changed. It names investigations by ID and holds no text from the notebook. */
export interface NotebookCounts {
  /** Those with something to purge. `items` are removed, in `texts` the matches are replaced. */
  investigations: { id: string; items: number; texts: number }[]
  /** All together: a bookmark's only name is its key, which can be what was matched. */
  bookmarks: { items: number; texts: number }
  /** Damaged notebook files, set aside earlier, with a match in them. */
  damagedFiles: number
}

/** The one place where text is scrubbed. A text that still matches afterwards is replaced as a whole. */
export function scrubText(text: string, m: TextMatcher): string {
  if (!m.match(text)) return text
  const out = m.replace(text)
  return m.match(out) ? PURGED : out
}

/** A value and the parts of a pair: as JSON, a quote or backslash in them is escaped. */
function textsOf(type: string, value: string): string[] {
  const pair = type === "credential" ? parseCredential(value) : null
  return pair ? [value, pair.user, pair.password] : [value]
}

/** An answer or a reference can name an item that is no longer there. */
function textsOfKey(key: string): string[] {
  const cut = key.indexOf(":")
  const type = key.slice(0, cut)
  return isItemType(type) ? textsOf(type, key.slice(cut + 1)) : [key]
}

/** `nb` without the matches, and what that took. Changes nothing itself. */
export function purgeFrom(nb: Notebook, m: TextMatcher, seen: Seen = () => {}): { notebook: Notebook; counts: Omit<NotebookCounts, "damagedFiles"> } {
  let texts = 0
  /** Whether a record matches; one that does is reported. */
  const found = (list: string[]) => {
    const hits = list.filter((t) => m.match(t))
    if (hits.length) seen(hits)
    return hits.length > 0
  }
  const foundText = (list: string[]) => {
    const yes = found(list)
    if (yes) texts++
    return yes
  }
  const scrub = (s: string) => (foundText([s]) ? scrubText(s, m) : s)
  const scrubBody = <T extends { body: string }>(x: T): T => ({ ...x, body: scrub(x.body) })
  // By what it is and by the address it came from: a session of one's own address is one's own.
  // What else was known about it, such as a title, can name someone in an attacker's session.
  const isGone = (i: Item) => {
    const known = [...textsOf(i.type, i.value), i.snapshot.ip ?? ""]
    // Reported with all that matches: any of it changes this record, by itself too.
    return known.some((s) => m.match(s)) && found([...known, ...Object.values(i.snapshot)])
  }
  const scrubSnapshot = (s: Snapshot): Snapshot => {
    if (!foundText(Object.values(s))) return s
    const out = { ...s }
    for (const k of Object.keys(s) as (keyof Snapshot)[]) {
      if (!m.match(s[k]!)) continue
      if (k === "title" || k === "service" || k === "protocol") out[k] = scrubText(s[k]!, m)
      else delete out[k] // "[purged]" is no valid time, hash or type
    }
    return out
  }
  const scrubItem = <T extends Item>(i: T): T => ({ ...i, snapshot: scrubSnapshot(i.snapshot), comments: i.comments.map(scrubBody) })

  const investigations: NotebookCounts["investigations"] = []
  const purgeInvestigation = (inv: Investigation): Investigation => {
    texts = 0
    const gone = inv.items.filter(isGone)
    // What names one of these goes with it, and is not counted again.
    const goneKeys = new Set(gone.map((i) => i.key))
    const named = (key: string) => goneKeys.has(key) || foundText(textsOfKey(key))
    const entries = inv.entries.map((e) => {
      const refs = e.refs.filter((r) => !named(r))
      const answers = e.answers?.map((a) => ({ ...a, key: named(a.key) ? PURGED : a.key, ...(a.answer === undefined ? {} : { answer: scrub(a.answer) }) }))
      return { ...scrubBody(e), refs, ...(answers ? { answers } : {}) }
    })
    // The operator's comments outlive the item they were on, as notes.
    const kept = gone.flatMap((i) => i.comments.map((c) => ({ ...scrubBody(c), refs: [] })))
    const out: Investigation = {
      ...inv,
      title: scrub(inv.title),
      summary: scrub(inv.summary),
      items: inv.items.filter((i) => !gone.includes(i)).map(scrubItem),
      entries: kept.length ? [...entries, ...kept].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) : entries,
    }
    if (gone.length || texts) investigations.push({ id: inv.id, items: gone.length, texts })
    return out
  }

  const purged = nb.investigations.map(purgeInvestigation)
  texts = 0
  const left = nb.bookmarks.filter((b) => !isGone(b))
  const bookmarks = left.map((b): Bookmark => ({
    ...scrubItem(b),
    tags: b.tags.filter((t) => !foundText([t])), // "[purged]" is no valid tag
  }))
  return {
    notebook: { ...nb, investigations: purged, bookmarks },
    counts: { investigations, bookmarks: { items: nb.bookmarks.length - left.length, texts } },
  }
}

/** Damaged files can't be read as a notebook, so they are searched and scrubbed as one text. */
async function damaged(m: TextMatcher, scrub: boolean, seen: Seen = () => {}): Promise<number> {
  let found = 0
  for (const name of await damagedFiles()) {
    const text = await readDamaged(name)
    if (!m.match(text)) continue
    found++
    seen([text])
    if (scrub) await writeDamaged(name, scrubText(text, m))
  }
  return found
}

/** What purgeNotebook would change. */
export async function countNotebook(m: TextMatcher, seen?: Seen): Promise<NotebookCounts> {
  const { counts } = purgeFrom(await readNotebook(), m, seen)
  return { ...counts, damagedFiles: await damaged(m, false, seen) }
}

/**
 * Removes the items and bookmarks that match by their value or their address, and replaces
 * matches in all other text, in closed investigations too. Investigations stay, even when
 * nothing is left in them.
 */
export async function purgeNotebook(m: TextMatcher): Promise<NotebookCounts> {
  let { counts } = purgeFrom(await readNotebook(), m)
  // Without a match the file is left alone, and none is created.
  if (counts.investigations.length || counts.bookmarks.items || counts.bookmarks.texts) {
    counts = await changeNotebook((nb, marks) => {
      const r = purgeFrom(nb, m)
      // Highlights go with their item and with a text that is changed. They are no records of
      // their own: they have no text, so they match nothing and are not counted.
      if (marks) dropScrubbed(marks, nb, r.notebook)
      Object.assign(nb, r.notebook)
      return r.counts
    })
  }
  return { ...counts, damagedFiles: await damaged(m, true) }
}
