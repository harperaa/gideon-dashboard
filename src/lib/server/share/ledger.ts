// What was shared, and with whom: one record per pulse, in a file of its own (0600). It is what
// keeps a value from being shared twice, and what a removal goes by. Every change is read,
// made and written in one turn of the event loop, so two requests can't undo each other's.
import fs from "node:fs"
import { distinct, type Ident } from "@/lib/purge/core"
import { INDICATOR_TYPES, isTlp, SHARE_TEXT, type IndicatorType, type ShareRow, type Tlp } from "@/lib/share"
import { allOf, isPulseId, LEDGER_FILE, markOf } from "../otx/store"
import { inDataDir, readFile, removeUnfinished, writePrivate } from "../private-file"
import type { Own } from "../purge-stores"

const MAX_FILE_BYTES = 32 * 1024 * 1024
const ledgerFile = () => inDataDir(LEDGER_FILE)

export interface Item {
  n: number
  type: IndicatorType
  value: string
  /** The service's own ID of it, which is enough to remove it. Null while it isn't known. */
  ref: number | null
  /** Of a hash: the addresses that left the file. When one is listed later, the file is the operator's too. */
  from?: string[]
  until?: string
  /** "removing": the service still has to be asked, or didn't answer. */
  state: "shared" | "removing" | "removed"
}
export interface Share {
  id: string
  service: "otx"
  /** The service's ID. Null while it isn't known whether there is one. */
  pulse: string | null
  /**
   * A mark of the account it was shared with (`accountMark` in ../otx/client). Only to that one
   * does the service say what is there and what isn't. Without it, that can't be told.
   */
  account?: string
  /** A mark of nothing, which tells whether the key for the marks is still the same (`isSameKey`). */
  key?: string
  /** The last time, it couldn't be asked with a key of that account. */
  otherAccount?: true
  name: string
  public: boolean
  tlp: Tlp
  at: number
  /**
   * "sending": the request is on its way. "unknown": it ended without a clear answer.
   * "removing": the whole of it still has to be removed.
   */
  state: "sending" | "unknown" | "shared" | "removing" | "removed"
  items: Item[]
  /** How many a purge took out of `items`. Nothing else is kept of them, but for `pending`. */
  purged: number
  /** The IDs of those that the service still has to remove. */
  pending: number[]
  /** How many more of them it may have, under IDs that aren't known yet. */
  lost?: number
  /**
   * The name was purged before the ID of the pulse was known, so the whole of it has to go. This is
   * a mark of that name, to find the pulse by. Null when none could be made.
   */
  purgedName?: string | null
  /**
   * Something was purged from `items` before the ID of the pulse was known. This is a mark of all
   * that was sent (`allOf`), to find the pulse by. Null when none could be made: then none is taken
   * for ours. It goes as soon as the ID is known.
   */
  purgedValues?: string | null
  /** The service was asked for it under the same account, well after the share, and doesn't have it. */
  absent?: true
}

/** Without the ID of the pulse this is only noted; ./remove acts on it once there is one. */
export const isWholeDue = (s: Share) => s.state === "removing" || (s.state !== "removed" && s.purgedName !== undefined)
/** How many single ones of what was purged here the service still has to remove. */
export const owedOf = (s: Share) => s.pending.length + (s.lost ?? 0)
/** The service still has something that was purged here, or may have. */
export const isOwing = (s: Share) => s.state !== "removed" && (isWholeDue(s) || owedOf(s) > 0)

const isRef = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0
const isItem = (v: unknown): v is Item => {
  const i = v as Item | null
  return (
    Number.isSafeInteger(i?.n) && Object.hasOwn(INDICATOR_TYPES, i!.type) && typeof i!.value === "string" && (i!.ref === null || isRef(i!.ref)) &&
    (i!.from === undefined || (Array.isArray(i!.from) && i!.from.every((ip) => typeof ip === "string"))) &&
    (i!.until === undefined || /^\d{4}-\d\d-\d\d$/.test(i!.until)) && ["shared", "removing", "removed"].includes(i!.state)
  )
}
/** What `markOf` makes. */
export const isMark = (v: unknown): v is string => typeof v === "string" && /^[\w-]{43}$/.test(v)
const isShare = (v: unknown): v is Share => {
  const s = v as Share | null
  return (
    [s?.account, s?.key].every((m) => m === undefined || isMark(m)) && [s?.purgedName, s?.purgedValues].every((m) => m === undefined || m === null || isMark(m)) &&
    (s?.lost === undefined || (Number.isSafeInteger(s.lost) && s.lost >= 0)) && [undefined, true].includes(s?.otherAccount) && [undefined, true].includes(s?.absent) &&
    typeof s?.id === "string" && s.service === "otx" && (s.pulse === null || isPulseId(s.pulse)) && typeof s.name === "string" && typeof s.public === "boolean" && isTlp(s.tlp) &&
    Number.isFinite(s.at) && ["sending", "unknown", "shared", "removing", "removed"].includes(s.state) && Array.isArray(s.items) && s.items.every(isItem) &&
    Number.isSafeInteger(s.purged) && Array.isArray(s.pending) && s.pending.every(isRef)
  )
}

/** The file is damaged. It is never started over: what was shared would be forgotten. */
export class LedgerError extends Error {}

// On globalThis, because route handlers can be bundled separately.
const g = globalThis as unknown as { __sharing?: Set<string>; __sharePurges?: number; __sharePreviews?: Map<string, { rows: ShareRow[]; expiresAt: number }> }
/** The records whose request is on its way in this process. */
export const sending = (g.__sharing ??= new Set())
/** By token. Kept until they expire, so that a second click hears that the first one counted, or until a purge. */
export const previews: NonNullable<typeof g.__sharePreviews> = (g.__sharePreviews ??= new Map())
/** How many purges there were. A preview that began before the last one may have what that was about. */
export const purges = () => g.__sharePurges ?? 0

/** Throws LedgerError. */
export function readLedger(): Share[] {
  let shares: unknown
  try {
    const file = ledgerFile()
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE_BYTES) throw new Error("too large")
    const text = readFile(file)
    if (text === null) return []
    shares = (JSON.parse(text) as { shares?: unknown } | null)?.shares
  } catch {
    throw new LedgerError()
  }
  if (!Array.isArray(shares) || !shares.every(isShare)) throw new LedgerError()
  // Its process ended before the answer came.
  return shares.map((s) => (s.state === "sending" && !sending.has(s.id) ? { ...s, state: "unknown" } : s))
}
function write(shares: Share[]) {
  const text = JSON.stringify({ version: 1, shares })
  if (text.length > MAX_FILE_BYTES) throw new Error("too large") // it could not be read again
  writePrivate(ledgerFile(), text)
}

/** Changes one record, or removes it when `change` returns null. Gives what it is now. */
export function changeShare(id: string, change: (s: Share) => Share | null): Share | null {
  const shares = readLedger()
  const at = shares.findIndex((s) => s.id === id)
  if (at < 0) return null
  const next = change(shares[at])
  write(next ? shares.with(at, next) : shares.toSpliced(at, 1))
  return next
}

/** Notes a share before it is sent. */
export function addShare(share: Pick<Share, "id" | "account" | "name" | "public" | "tlp">, items: Pick<Item, "type" | "value" | "until" | "from">[]): Share {
  const s: Share = {
    service: "otx", pulse: null, ...share, key: markOf("key", share.id, ""), at: Date.now(), state: "sending", purged: 0, pending: [],
    items: items.map((i, n): Item => ({ ...i, n, ref: null, state: "shared" })),
  }
  sending.add(s.id)
  write([...readLedger(), s])
  return s
}

// ---- What is shared ----

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10)
export const isExpired = (i: Pick<Item, "until">, now = Date.now()) => i.until !== undefined && i.until <= today(now)
/** With one of these on the masking list, it is the operator's by now: itself, or an address that left the file. */
export const valuesOf = (i: Pick<Item, "value" | "from">) => [i.value, ...(i.from ?? [])]
export const itemKey = (i: { type: IndicatorType; value: string }) => `${i.type} ${i.value}`

/** By `itemKey`: what is shared now, may be, or was and was taken back, whether OTX has done that yet or not. */
export function sharedValues(): Map<string, "shared" | "removed"> {
  const out = new Map<string, "shared" | "removed">()
  for (const s of readLedger()) {
    for (const i of s.items) {
      if (i.state !== "shared" || s.state === "removing") out.set(itemKey(i), out.get(itemKey(i)) ?? "removed")
      else if (!isExpired(i)) out.set(itemKey(i), "shared")
    }
  }
  return out
}

/** Our own pulses, which say nothing new about an address. */
export interface OwnPulses {
  ids: ReadonlySet<string>
  /** Those of them that the address is in. */
  holding: readonly string[]
  /** It may be in one more, whose ID isn't known. */
  unsure: boolean
}
export function ownPulses(ip: string): OwnPulses {
  try {
    const shares = readLedger()
    const holding = shares.filter((s) => s.items.some((i) => i.value === ip && i.state !== "removed"))
    return { ids: new Set(shares.flatMap((s) => s.pulse ?? [])), holding: holding.flatMap((s) => s.pulse ?? []), unsure: holding.some((s) => !s.pulse) }
  } catch {
    return { ids: new Set(), holding: [], unsure: true }
  }
}

// ---- A purge ----

/** A listed hash can be written in either case. */
export const identsOf = ({ text }: Own, i: Pick<Item, "type" | "value" | "from">): Ident[] =>
  distinct([i.value, ...(i.type === "sha256" ? [i.value.toUpperCase()] : []), ...(i.from ?? [])].flatMap((v) => text.identify(v)))

export function countShared(own: Own, hit: (idents: Ident[]) => void) {
  let shares: Share[]
  try {
    shares = readLedger()
  } catch {
    // Damaged: the purge goes over the text of it, as one record.
    return hit(own.text.identify(readFile(ledgerFile()) ?? ""))
  }
  for (const s of shares) {
    for (const i of s.items) hit(identsOf(own, i))
    hit(own.text.identify(s.name))
  }
}

/** A purge isn't held up when the key for the marks is damaged. */
export function markOrNull(...of: Parameters<typeof markOf>): string | null {
  try {
    return markOf(...of)
  } catch {
    return null
  }
}
/** The first purge makes it, for a later one doesn't have all values any more. */
export const valuesMark = (s: Share): string | null | undefined => (s.purgedValues === undefined && s.purged > 0 ? null : s.purgedValues)

/**
 * Deletes what a purge is about from the file. What the service still has of it, or may have, is
 * noted without its value, for ./remove to have it removed there: by ID, or as a number of them
 * while the answer with the IDs is still on its way or never came. Nothing is asked here, so this
 * can't wait or fail for that.
 */
export function purgeShared(own: Own) {
  g.__sharePurges = purges() + 1
  previews.clear()
  removeUnfinished(ledgerFile())
  let shares: Share[]
  try {
    shares = readLedger()
  } catch {
    const text = readFile(ledgerFile())
    if (text !== null && own.text.match(text)) writePrivate(ledgerFile(), own.text.replace(text))
    return
  }
  let changed = false
  const next = shares.map((s): Share => {
    const gone = s.items.filter((i) => identsOf(own, i).length)
    const named = own.text.match(s.name)
    if (!gone.length && !named) return s
    changed = true
    const items = s.items.filter((i) => !gone.includes(i))
    const there = gone.filter((i) => i.state !== "removed")
    const out = { ...s, items, purged: s.purged + gone.length, name: named ? SHARE_TEXT.name : s.name }
    if (s.state === "removed") return out
    const refs = there.flatMap((i) => i.ref ?? [])
    if (gone.length && !s.pulse) {
      const before = valuesMark(s)
      out.purgedValues = before === undefined ? markOrNull("values", s.id, allOf(s.items.map((i) => i.value))) : before
    }
    return {
      ...out, pending: [...s.pending, ...refs], lost: (s.lost ?? 0) + there.length - refs.length, absent: undefined,
      // A name can't be removed alone.
      ...(named && (s.pulse ? { state: "removing" as const } : { purgedName: s.purgedName === undefined ? markOrNull("name", s.id, s.name) : s.purgedName })),
    }
  })
  if (changed) write(next)
}
