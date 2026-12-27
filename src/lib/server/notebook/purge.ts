// Takes someone's own data out of the notebook. Nothing calls this yet: it is for the purge to
// register. Stored values are the real ones, never masked, so they can always be matched.
import { isItemType, parseCredential, type Bookmark, type Investigation, type Item, type Notebook } from "@/lib/notebook/types"
import { changeNotebook, damagedFiles, readDamaged, readNotebook, writeDamaged } from "./store"

export const PURGED = "[purged]"

/** Whose data to look for. Both see one text at a time: a value, a title, a whole note. */
export interface TextMatcher {
  match(text: string): boolean
  /** `text` with each match swapped for PURGED. */
  replace(text: string): string
}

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

/** Also looks at the parts of a pair: as JSON, a quote or backslash in them is escaped. */
function valueMatches(type: string, value: string, m: TextMatcher): boolean {
  const pair = type === "credential" ? parseCredential(value) : null
  return m.match(value) || (pair !== null && (m.match(pair.user) || m.match(pair.password)))
}

/** An answer or a reference can name an item that is no longer there. */
function keyMatches(key: string, m: TextMatcher): boolean {
  const cut = key.indexOf(":")
  const type = key.slice(0, cut)
  return isItemType(type) ? valueMatches(type, key.slice(cut + 1), m) : m.match(key)
}

/** `nb` without the matches, and what that took. Changes nothing itself. */
export function purgeFrom(nb: Notebook, m: TextMatcher): { notebook: Notebook; counts: Omit<NotebookCounts, "damagedFiles"> } {
  let texts = 0
  const scrub = (s: string) => {
    const out = scrubText(s, m)
    if (out !== s) texts++
    return out
  }
  const scrubBody = <T extends { body: string }>(x: T): T => ({ ...x, body: scrub(x.body) })
  const scrubItem = <T extends Item>(item: T): T => {
    const snapshot = { ...item.snapshot }
    for (const k of Object.keys(snapshot) as (keyof typeof snapshot)[]) {
      const out = scrub(snapshot[k]!)
      if (out === snapshot[k]) continue
      // "[purged]" is no address, hash or time, so reading the file would drop it anyway.
      if (k === "ip" || k === "sha256" || k === "time") delete snapshot[k]
      else snapshot[k] = out
    }
    return { ...item, snapshot, comments: item.comments.map(scrubBody) }
  }
  const matches = (i: Item) => valueMatches(i.type, i.value, m)

  const investigations: NotebookCounts["investigations"] = []
  const purgeInvestigation = (inv: Investigation): Investigation => {
    texts = 0
    const gone = inv.items.filter(matches)
    const entries = inv.entries.map((e) => {
      const refs = e.refs.filter((r) => !keyMatches(r, m))
      texts += e.refs.length - refs.length
      const answers = e.answers?.map((a) => {
        const named = keyMatches(a.key, m)
        if (named) texts++
        return { ...a, key: named ? PURGED : a.key, ...(a.answer === undefined ? {} : { answer: scrub(a.answer) }) }
      })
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
  const left = nb.bookmarks.filter((b) => !matches(b))
  const bookmarks = left.map((b): Bookmark => {
    const tags = b.tags.filter((t) => !m.match(t)) // "[purged]" is no valid tag
    texts += b.tags.length - tags.length
    return { ...scrubItem(b), tags }
  })
  return {
    notebook: { ...nb, investigations: purged, bookmarks },
    counts: { investigations, bookmarks: { items: nb.bookmarks.length - left.length, texts } },
  }
}

/** Damaged files can't be read as a notebook, so they are searched and scrubbed as one text. */
async function damaged(m: TextMatcher, scrub: boolean): Promise<number> {
  let found = 0
  for (const name of await damagedFiles()) {
    const text = await readDamaged(name)
    if (!m.match(text)) continue
    found++
    if (scrub) await writeDamaged(name, scrubText(text, m))
  }
  return found
}

/** What purgeNotebook would change. */
export async function countNotebook(m: TextMatcher): Promise<NotebookCounts> {
  const { counts } = purgeFrom(await readNotebook(), m)
  return { ...counts, damagedFiles: await damaged(m, false) }
}

/**
 * Removes the items and bookmarks whose value matches and replaces matches in all other text,
 * in closed investigations too. Investigations stay, even when nothing is left in them.
 */
export async function purgeNotebook(m: TextMatcher): Promise<NotebookCounts> {
  const counts = await changeNotebook((nb) => {
    const r = purgeFrom(nb, m)
    Object.assign(nb, r.notebook)
    return r.counts
  })
  return { ...counts, damagedFiles: await damaged(m, true) }
}
