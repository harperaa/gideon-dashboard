// What was shared to OpenCTI: a file of its own (0600), so that one that is damaged doesn't stop
// the other service. As in ./ledger, every change is read, made and written in one turn of the
// event loop. Each item is an object of its own there, and is noted right before it is sent.
import fs from "node:fs"
import type { Ident } from "@/lib/purge/core"
import { INDICATOR_TYPES } from "@/lib/share"
import { accountMark, isEntryId } from "../opencti/client"
import { OPENCTI_LEDGER_FILE } from "../opencti/store"
import { inDataDir, readFile, removeUnfinished, writePrivate } from "../private-file"
import type { Own } from "../purge-stores"
import { identsOf, isMark, itemKey, LedgerError, markOrNull, type Item } from "./ledger"
import { patternOf } from "./stix"

const MAX_FILE_BYTES = 32 * 1024 * 1024
const ledgerFile = () => inDataDir(OPENCTI_LEDGER_FILE)

const STATES = ["sending", "unknown", "shared", "removing", "removed", "trash", "kept", "unseen"] as const
/** What OpenCTI still has to remove. */
export interface Due {
  ref: string
  /** OpenCTI was asked to delete it, and didn't say that it hasn't. Noted before it is asked. */
  asked?: true
  /** It has deleted it, but for its trash. */
  deleted?: true
  /** The markings it had when it was created, or when it was found without TLP:AMBER. Not there if it was TLP:AMBER alone. */
  marks?: string[]
}
const stepsOf = ({ asked, deleted, marks }: Omit<Due, "ref">): Omit<Due, "ref"> => ({ ...(asked && { asked }), ...(deleted && { deleted }), ...(marks && { marks }) })
/** Purged here while OpenCTI's ID of it wasn't known, so OpenCTI may have it. */
export interface Lost {
  n: number
  /** A mark of its pattern, to know it by. Null when none could be made: then nothing is taken for it. */
  mark: string | null
}
export interface OpenctiItem extends Pick<Item, "n" | "type" | "value" | "from">, Omit<Due, "ref"> {
  /** OpenCTI's ID of it. Null while it isn't known. */
  ref: string | null
  /** When it is meant to expire. Not there for a hash. */
  ends?: string
  /** When it expires, as OpenCTI said it last. */
  until?: string
  /** See OPENCTI_STATES in lib/share. */
  state: (typeof STATES)[number]
}
export interface OpenctiShare {
  id: string
  /** See `accountMark` in ../opencti/client. */
  account: string
  at: number
  /** The number of the next item. None is used twice. */
  next: number
  items: OpenctiItem[]
  /** How many a purge took out of `items`. Nothing else is kept of them, but for the rest of this. */
  purged: number
  pending: Due[]
  lost: Lost[]
  /** How many of them stay in its trash, and how many because somebody else uses them or they can't be seen any more. */
  trash: number
  kept: number
}

const isCount = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0
const areSteps = ({ asked, deleted, marks }: Omit<Due, "ref">) =>
  [asked, deleted].every((v) => v === undefined || v === true) && (marks === undefined || (Array.isArray(marks) && marks.every((m) => typeof m === "string")))
const isDue = (v: unknown): v is Due => isEntryId((v as Due | null)?.ref) && areSteps(v as Due)
const isLost = (v: unknown): v is Lost => isCount((v as Lost | null)?.n) && ((v as Lost).mark === null || isMark((v as Lost).mark))
const isItem = (v: unknown): v is OpenctiItem => {
  const i = v as OpenctiItem | null
  return (
    isCount(i?.n) && Object.hasOwn(INDICATOR_TYPES, i!.type) && typeof i!.value === "string" && (i!.ref === null || isEntryId(i!.ref)) && areSteps(i!) &&
    (i!.from === undefined || (Array.isArray(i!.from) && i!.from.every((ip) => typeof ip === "string"))) &&
    [i!.ends, i!.until].every((d) => d === undefined || Number.isFinite(Date.parse(d))) && STATES.includes(i!.state)
  )
}
const isShare = (v: unknown): v is OpenctiShare => {
  const s = v as OpenctiShare | null
  return (
    typeof s?.id === "string" && isMark(s.account) && Number.isFinite(s.at) && Array.isArray(s.items) && s.items.every(isItem) &&
    Array.isArray(s.pending) && s.pending.every(isDue) && Array.isArray(s.lost) && s.lost.every(isLost) && [s.next, s.purged, s.trash, s.kept].every(isCount)
  )
}

// On globalThis, because route handlers can be bundled separately.
const g = globalThis as unknown as { __openctiSharing?: Set<string> }
/** The records whose requests are on their way in this process. */
export const sendingTo = (g.__openctiSharing ??= new Set())

/** Throws LedgerError when the file is damaged. It is never started over: what was shared would be forgotten. */
export function readOpencti(): OpenctiShare[] {
  let shares: unknown
  try {
    if ((fs.statSync(ledgerFile(), { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE_BYTES) throw new Error("too large")
    const text = readFile(ledgerFile())
    if (text === null) return []
    shares = (JSON.parse(text) as { shares?: unknown } | null)?.shares
  } catch {
    throw new LedgerError()
  }
  if (!Array.isArray(shares) || !shares.every(isShare)) throw new LedgerError()
  // Its process ended before the answer came.
  return shares.map((s) => (sendingTo.has(s.id) ? s : { ...s, items: s.items.map((i): OpenctiItem => (i.state === "sending" ? { ...i, state: "unknown" } : i)) }))
}
function write(shares: OpenctiShare[]) {
  const text = JSON.stringify({ version: 1, shares })
  if (text.length > MAX_FILE_BYTES) throw new Error("too large") // it could not be read again
  writePrivate(ledgerFile(), text)
}
const isEmpty = (s: OpenctiShare) => !s.items.length && !s.purged

/** Changes one record. One with nothing in it is removed, unless it is still being filled. */
export function changeOpencti(id: string, change: (s: OpenctiShare) => OpenctiShare) {
  const shares = readOpencti()
  const at = shares.findIndex((s) => s.id === id)
  if (at < 0) return
  const next = change(shares[at])
  write(isEmpty(next) && !sendingTo.has(id) ? shares.toSpliced(at, 1) : shares.with(at, next))
}

/** A record to put items in, until `endOpencti`. */
export function beginOpencti(id: string, account: string) {
  sendingTo.add(id)
  write([...readOpencti(), { id, account, at: Date.now(), next: 0, items: [], purged: 0, pending: [], lost: [], trash: 0, kept: 0 }])
}
/** An item without an answer is "unknown" from now on. */
export function endOpencti(id: string) {
  sendingTo.delete(id)
  changeOpencti(id, (s) => s)
}

/** Notes an item before it is sent. Gives its number. */
export function noteSending(id: string, item: Pick<OpenctiItem, "type" | "value" | "from" | "ends">): number {
  let n = -1
  changeOpencti(id, (s) => {
    n = s.next
    return { ...s, next: n + 1, items: [...s.items, { ...item, n, ref: null, state: "sending" }] }
  })
  return n
}

/**
 * Notes what became of an item, or drops it when OpenCTI has nothing of ours for it (null). It can
 * have been purged since it was sent: then it is one of the `lost`, and has to be removed there.
 */
export function noteItem(id: string, n: number, change: Partial<OpenctiItem> | null) {
  changeOpencti(id, (s) => {
    if (s.items.some((i) => i.n === n)) return { ...s, items: s.items.flatMap((i) => (i.n !== n ? i : change ? { ...i, ...change } : [])) }
    const lost = s.lost.filter((l) => l.n !== n)
    if (!change) return { ...s, lost }
    const { ref } = change
    if (!ref || s.pending.some((d) => d.ref === ref)) return s
    return change.state === "kept" ? { ...s, lost, kept: s.kept + 1 } : { ...s, lost, pending: [...s.pending, { ref, ...stepsOf(change) }] }
  })
}

/** What has to be removed there, whether its value is still known here or not. */
export const dueOf = (s: OpenctiShare): Due[] => [...s.items.flatMap((i) => (i.state === "removing" && i.ref ? { ref: i.ref, ...stepsOf(i) } : [])), ...s.pending]

/** Notes how far the removal of one of them is. */
export function noteStep(id: string, ref: string, step: Pick<Due, "asked" | "deleted">) {
  const add = <T extends { ref: string | null }>(all: T[]) => all.map((x) => (x.ref === ref ? { ...x, ...step } : x))
  changeOpencti(id, (s) => ({ ...s, items: add(s.items), pending: add(s.pending) }))
}
/** Notes what became of one of them. */
export function noteDue(id: string, ref: string, now: "removed" | "trash" | "kept" | "unseen") {
  changeOpencti(id, (s) => {
    if (s.items.some((i) => i.ref === ref)) return { ...s, items: s.items.map((i) => (i.ref === ref ? { ...i, state: now } : i)) }
    const pending = s.pending.filter((d) => d.ref !== ref)
    return { ...s, pending, ...(now === "trash" ? { trash: s.trash + 1 } : now !== "removed" && { kept: s.kept + 1 }) }
  })
}

/**
 * By `itemKey`: what OpenCTI has or may have of ours, and what was taken back, done or not. Another
 * server knows nothing of what this one has. Also when it has expired, for the object is still there then.
 */
export function openctiValues(): Map<string, "shared" | "removed"> {
  const out = new Map<string, "shared" | "removed">()
  for (const s of readOpencti()) {
    const isHere = s.account === accountMark(s.id)
    for (const i of s.items) {
      if (i.state === "removed" || i.state === "trash" || i.state === "removing") out.set(itemKey(i), out.get(itemKey(i)) ?? "removed")
      else if (isHere) out.set(itemKey(i), "shared")
    }
  }
  return out
}

// ---- A purge ----

export function countOpencti(own: Own, hit: (idents: Ident[]) => void) {
  let shares: OpenctiShare[]
  try {
    shares = readOpencti()
  } catch {
    // Damaged: the purge goes over the text of it, as one record.
    return hit(own.text.identify(readFile(ledgerFile()) ?? ""))
  }
  for (const i of shares.flatMap((s) => s.items)) hit(identsOf(own, i))
}

/** OpenCTI still has to remove something that was purged here, or may have it. */
export const isOwing = (s: OpenctiShare) => s.pending.length > 0 || s.lost.length > 0
/** How many of what was purged here stay at OpenCTI. */
export const stayingOf = (s: OpenctiShare) => s.trash + s.kept

/**
 * By record, what stayed there right before the purge, so that nothing is missed which becomes known
 * while it goes on; the records with something to remove; and those in which the purge itself found
 * something that stays. Kept until the purge says what came of it.
 */
let before: { staying: Map<string, number>; owing: string[]; stays: string[] } | undefined
export function takeBefore() {
  const b = before
  before = undefined
  return b
}

/** As `purgeShared` in ./ledger: the values go, and what OpenCTI still has to remove is kept by its ID, or as a mark. */
export function purgeOpencti(own: Own) {
  removeUnfinished(ledgerFile())
  let shares: OpenctiShare[]
  try {
    shares = readOpencti()
  } catch {
    const text = readFile(ledgerFile())
    if (text !== null && own.text.match(text)) writePrivate(ledgerFile(), own.text.replace(text))
    return
  }
  let changed = false
  const next = shares.map((s): OpenctiShare => {
    const gone = s.items.filter((i) => identsOf(own, i).length)
    if (!gone.length) return s
    changed = true
    const count = (...states: OpenctiItem["state"][]) => gone.filter((i) => states.includes(i.state)).length
    return {
      ...s, items: s.items.filter((i) => !gone.includes(i)), purged: s.purged + gone.length,
      pending: [...s.pending, ...gone.flatMap((i) => (i.ref && (i.state === "shared" || i.state === "removing") ? { ref: i.ref, ...stepsOf(i) } : []))],
      lost: [...s.lost, ...gone.filter((i) => !i.ref && ["sending", "unknown", "shared", "removing"].includes(i.state)).map((i) => ({ n: i.n, mark: markOrNull("values", s.id, patternOf(i.value)) }))],
      trash: s.trash + count("trash"),
      kept: s.kept + count("kept", "unseen"),
    }
  })
  if (changed) write(next)
  before = {
    staying: before?.staying ?? new Map(shares.map((s) => [s.id, stayingOf(s)])),
    owing: [...(before?.owing ?? []), ...next.filter(isOwing).map((s) => s.id)],
    stays: [...(before?.stays ?? []), ...next.filter((s, i) => stayingOf(s) > stayingOf(shares[i])).map((s) => s.id)],
  }
}
