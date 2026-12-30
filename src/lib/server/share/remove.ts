// What was shared: the list of it, and taking it back. A value may be on the masking list by the
// time it is taken back, so none is ever sent for that: only the IDs of pulses and indicators.
import { appendAudit, auditFile, type AuditRecord } from "@/lib/purge/core"
import type { PurgeResult } from "@/lib/purge/kinds"
import type { SharedList, ShareOutcome, ShareService } from "@/lib/share"
import { accountMark, deletePulse, gate, pulseContents, pulsePage, pulsesNamed, readAccount, removeIndicators, type Gate, type NoChange } from "../otx/client"
import { allOf, isSameKey, markOf } from "../otx/store"
import { writing } from "../shutdown"
import { slices } from "../slices"
import { changeShare, isExpired, isOwing, isWholeDue, LedgerError, owedOf, readLedger, valuesMark, valuesOf, type Item, type Share } from "./ledger"

/** Why nothing was sent, or, for "gone", "open" and "held", why nothing is done. */
export type ShareProblem =
  | Exclude<NoChange, "unsure"> | "account" | "withdrawn" | "altered" | "masked" | "choice" | "name" | "changed" | "gone" | "open" | "held"
  | "opencti_off" | "opencti_down" | "opencti_rights" | "opencti_damaged"
export class ShareError extends Error {
  problem: ShareProblem
  constructor(problem: ShareProblem) {
    super(problem)
    this.problem = problem
  }
}

// On globalThis, because a purge takes things back too, and route handlers can be bundled separately.
const g = globalThis as unknown as { __shareTurn?: Partial<Record<ShareService, Promise<unknown>>> }
/**
 * One at a time for each service, so that two clicks or two tabs can't share the same thing twice.
 * A service that is slow doesn't hold up the other. Nothing waits for a turn while it has one.
 */
export function inTurn<T>(service: ShareService, work: () => Promise<T>): Promise<T> {
  const turns = (g.__shareTurn ??= {})
  const run = writing(() => (turns[service] ?? Promise.resolve()).then(work))
  turns[service] = run.catch(() => {})
  return run
}

/** Counts only. What was done is done, whether this can be written or not. */
export async function audit(action: AuditRecord["action"], items: Pick<Item, "type">[], service?: "opencti") {
  const stores = { ip: items.filter((i) => i.type === "ip").length, sha256: items.filter((i) => i.type === "sha256").length }
  await appendAudit(auditFile(), { source: "ui", action, ...(service && { service }), stores }).catch((e) => console.error("share: the audit log:", (e as NodeJS.ErrnoException).code ?? "error"))
}

function find(id: unknown): Share {
  const s = readLedger().find((x) => x.id === id)
  if (!s) throw new ShareError("gone")
  return s
}

/** A list of OTX that is younger than the share by less than this may not have all of it yet. */
const SETTLED_MS = 10 * 60_000
const isSettled = (s: Share) => Date.now() - s.at > SETTLED_MS

/**
 * Notes what a complete list of a pulse says: OTX's own IDs, and what isn't there any more. This
 * and `allGone` are the only places where something counts as removed.
 */
function learn(id: string, contents: Map<number, string>) {
  // A pulse of ours has something in it, so an empty list says nothing.
  if (!contents.size) return
  const refs = new Map([...contents].map(([ref, value]) => [value, ref]))
  changeShare(id, (s) => {
    const values = new Set(s.items.map((i) => i.value))
    const pending = s.pending.filter((ref) => contents.has(ref))
    // What is in the pulse and in nothing here was purged here.
    const rest = [...contents].filter(([ref, value]) => !values.has(value) && !pending.includes(ref)).map(([ref]) => ref)
    const lost = s.lost ?? 0
    // More than that is not all ours, and which of it is can't be told.
    const known = rest.length <= lost
    return {
      ...s,
      items: s.items.map((i): Item => {
        const ref = refs.get(i.value)
        if (ref !== undefined) return { ...i, ref }
        return i.state === "removing" && (i.ref !== null || isSettled(s)) ? { ...i, state: "removed" } : i
      }),
      pending: known ? [...pending, ...rest] : pending,
      lost: !known ? lost : isSettled(s) ? 0 : lost - rest.length,
    }
  })
}

/** After a share: OTX's own IDs. Without them, they are asked for when something is to be removed. */
export async function noteRefs(id: string) {
  const contents = await pulseContents(find(id))
  if (contents instanceof Map) learn(id, contents)
}

const allGone = (id: string) => {
  changeShare(id, (s) => ({ ...s, state: "removed", pending: [], lost: undefined, purgedName: undefined, purgedValues: undefined, items: s.items.map((i): Item => ({ ...i, state: "removed" })) }))
  return "done" as const
}

/** Whether the key that is set is one of the account it was shared with. Any other can't tell, so all stays as it is. */
function isSameAccount(s: Share): boolean {
  const same = s.account !== undefined && s.account === accountMark(s.id)
  if (same === !!s.otherAccount) changeShare(s.id, (x) => ({ ...x, otherAccount: same ? undefined : true }))
  return same
}

/** "down": OTX can't be asked at all now, so there is no use in going on with the next. */
type Settled = ShareOutcome | "down"
const outcomeOf = (s: Settled): ShareOutcome => (s === "down" ? "pending" : s)

/** Has OTX remove what is marked for it, after `readAccount`. What it answers to that doesn't count, only what it has afterwards. */
async function settle(id: string, until?: number): Promise<Settled> {
  let s = find(id)
  if (!s.pulse) return "pending"
  if (s.state === "removed") return "done"
  if (!isSameAccount(s)) return "other_key"
  /** Looks at what is there. Null when that could be read, and then `s` is what is known now. */
  const look = async (): Promise<Settled | null> => {
    const contents = await pulseContents(s, until)
    if (contents === "gone") return allGone(id)
    if (contents === "down") return "down"
    if (contents) learn(id, contents)
    s = find(id)
    return contents?.size ? null : "pending"
  }
  const out = () => s.items.filter((i) => i.state === "removing")
  // A pulse with nothing in it is of no use.
  const whole = () => isWholeDue(s) || !s.items.some((i) => i.state === "shared")

  if (!whole() && (s.lost || out().some((i) => i.ref === null))) {
    const end = await look()
    if (end) return end
  }
  if (!whole()) {
    const refs = [...s.pending, ...out().flatMap((i) => i.ref ?? [])]
    if (refs.length) {
      if ((await removeIndicators(s, refs, until)) === "down") return "down"
      const end = await look()
      if (end) return end
    }
    // The whole pulse isn't removed for single ones: that is for the owner to decide.
    if (s.pending.length || out().some((i) => i.ref !== null) || (s.lost && isSettled(s))) return "refused"
    return s.lost || out().length ? "pending" : "done"
  }
  if ((await deletePulse(s, until)) === "down") return "down"
  return (await look()) ?? "there"
}

/** Asks OTX to remove what is marked, for the owner. Only in turn. */
export async function removeNow(id: string, items: Pick<Item, "type">[]): Promise<ShareOutcome> {
  if ((await readAccount()) === "down") return "pending"
  const result = outcomeOf(await settle(id))
  if (result === "done") await audit("unshare", items)
  return result
}

/** Removes one item of a pulse, or the whole pulse. It is noted first, so a request that fails can be made again. */
export const shareRemove = (id: unknown, n?: unknown): Promise<ShareOutcome> =>
  inTurn("otx", async () => {
    const s = find(id)
    if (!s.pulse) throw new ShareError("open")
    const items = s.items.filter((i) => i.state !== "removed" && (n === undefined || i.n === n))
    if (s.state === "removed" || (n !== undefined && !items.length)) throw new ShareError("gone")
    changeShare(s.id, (x) => (n === undefined ? { ...x, state: "removing" } : { ...x, items: x.items.map((i): Item => (i.n === n ? { ...i, state: "removing" } : i)) }))
    return removeNow(s.id, items)
  })

/** Asks OTX again to remove what it still has to. */
export const shareRetry = (id: unknown): Promise<ShareOutcome> =>
  inTurn("otx", async () => {
    const s = find(id)
    if (!s.pulse) throw new ShareError("open")
    return removeNow(s.id, s.items.filter((i) => i.state === "removing" || (s.state === "removing" && i.state === "shared")))
  })

const MAX_CHECKED = 10

/**
 * After a request without a clear answer: whether the account has a pulse with that name, and in it
 * just what was sent. Only then it is taken for ours: things are removed from it later on. So all
 * that could be it are read first, and of several that match none is taken.
 */
export const shareCheck = (id: unknown): Promise<ShareOutcome> =>
  inTurn("otx", async () => {
    const s = find(id)
    if (s.state !== "unknown") throw new ShareError("gone")
    if ((await readAccount()) === "down") return "pending"
    if (!isSameAccount(s)) return "other_key"
    const { purgedName } = s
    const named = await pulsesNamed((name) => (purgedName === undefined ? name === s.name : purgedName !== null && markOf("name", s.id, name) === purgedName))
    if (!Array.isArray(named)) return "pending"
    const taken = new Set(readLedger().flatMap((x) => x.pulse ?? []))
    const open = named.filter((p) => !taken.has(p.id))
    // Whatever was said before, there may be one now.
    if (open.length && s.absent) changeShare(s.id, (x) => ({ ...x, absent: undefined }))
    if (open.length > MAX_CHECKED) return "too_many"
    const read: { pulse: string; asAsked: boolean; contents: Map<number, string> }[] = []
    let isEmpty = false
    for (const { id: pulse, public: isPublic, tlp } of open) {
      const contents = await pulseContents({ id: s.id, account: s.account, pulse })
      if (contents === "gone") continue
      if (!(contents instanceof Map)) return "pending"
      // As in `learn`, an empty list says nothing.
      if (!contents.size) isEmpty = true
      read.push({ pulse, asAsked: isPublic === s.public && tlp === s.tlp, contents })
    }
    if (isEmpty) return "incomplete"
    const mark = valuesMark(s)
    const sent = allOf(s.items.map((i) => i.value))
    const isSent = (all: string) => (mark === undefined ? all === sent : mark !== null && markOf("values", s.id, all) === mark)
    const [ours, ...more] = read.filter(({ contents }) => isSent(allOf(contents.values())))
    if (more.length) return "several"
    if (ours?.asAsked) {
      const { pulse, contents } = ours
      const values = new Set(contents.values())
      // OTX may not list all of a new one yet, so this can be the same once more.
      if (!isSettled(s) && read.some((r) => r !== ours && [...r.contents.values()].every((v) => values.has(v)))) return "incomplete"
      changeShare(s.id, (x) => ({ ...x, state: x.purgedName === undefined ? "shared" : "removing", pulse, purgedName: undefined, purgedValues: undefined, absent: undefined }))
      learn(s.id, contents)
      if (isOwing(find(s.id))) await settle(s.id)
      return "found"
    }
    // All of them were read, so others with that name don't keep a record for ever from which something was purged.
    const isSure = isOwing(s) && !isStuck(s) && !ours && isSettled(s)
    if ((open.length && !isSure) || purgedName === null) return "unlike"
    if (isSettled(s)) changeShare(s.id, (x) => ({ ...x, absent: true }))
    return "absent"
  })

/**
 * Deletes the record of a request without a clear answer, once the owner has made sure. With
 * something purged in it, OTX has to have said so. `anyway`: the owner was warned that OTX may
 * still have it, which counts only when the pulse can't be found by the record any more.
 */
export const shareForget = (id: unknown, anyway?: unknown): Promise<void> =>
  inTurn("otx", async () => {
    const s = find(id)
    if (s.state !== "unknown") throw new ShareError("gone")
    if (isHeld(s) && !(anyway === true && isStuck(s))) throw new ShareError("held")
    changeShare(s.id, () => null)
  })
const isHeld = (s: Share) => s.state === "unknown" && isOwing(s) && !s.absent
/** A mark is missing that the pulse would be known by, or the key for all of them is gone. */
const isStuck = (s: Share) => s.purgedName === null || valuesMark(s) === null || (s.key !== undefined && !isSameKey(s.id, s.key))

const PURGE_MS = 20_000
/** After a purge: has OTX remove what was purged here. Whatever OTX does, the purge is done. */
export function removePurged(): Promise<PurgeResult["shared"]> {
  const due = () => readLedger().filter(isOwing)
  for (const c of Object.values(compared)) c.last = undefined
  let before = false
  try {
    before = due().length > 0
  } catch {
    // damaged: see below
  }
  return inTurn("otx", async () => {
    try {
      const all = due()
      // Something else that was in turn first may have done it.
      if (!all.length) return before ? "removed" : "none"
      const end = Date.now() + PURGE_MS
      if ((await readAccount(end)) !== "down") {
        for (const s of all) if (s.pulse && (await settle(s.id, end)) === "down") break
      }
      const left = due()
      return !left.length ? "removed" : left.some((s) => s.otherAccount) ? "other_key" : "pending"
    } catch (e) {
      console.error("share: removing what was purged:", e instanceof LedgerError ? "the record is damaged" : ((e as NodeJS.ErrnoException).code ?? "error"))
      return "pending"
    }
  })
}

/** Whether the values of a record are on the masking list, as it was at `stamp`. */
interface Compared {
  last?: { stamp: string; listed: Map<string, boolean> }
}
const compared: Record<ShareService, Compared> = { otx: {}, opencti: {} }
/** A file can have come from many addresses, and the same ones leave many files: each is compared once for every state of the list. */
export async function compare(service: ShareService, items: (Pick<Item, "value" | "from"> & { state: string })[], { stamp, pass }: Pick<Gate, "stamp" | "pass">): Promise<Map<string, boolean>> {
  const { last } = compared[service]
  const before = last?.stamp === stamp ? last.listed : undefined
  const listed = new Map<string, boolean>()
  const slice = slices()
  for (const v of items.filter((i) => i.state !== "removed").flatMap(valuesOf)) {
    if (!listed.has(v)) listed.set(v, before?.get(v) ?? pass(v) === null)
    if (slice.isOver()) await slice.next()
  }
  // Only what was in the record just now, so that nothing stays for long that was purged.
  compared[service].last = { stamp, listed }
  return listed
}

export async function sharedList(): Promise<Omit<SharedList, "opencti">> {
  let shares: Share[]
  let listed: Map<string, boolean> | undefined
  try {
    const now = gate({ keyless: true })
    if (!now.problems.length) listed = await compare("otx", readLedger().flatMap((s) => s.items), now)
    shares = readLedger() // as it is by now
  } catch {
    return { pulses: [], damaged: true }
  }
  return {
    damaged: false,
    pulses: shares.toReversed().map((s) => ({
      id: s.id, service: s.service, name: s.name, public: s.public, tlp: s.tlp, at: s.at, state: s.state,
      page: s.state === "removed" ? undefined : pulsePage(s.pulse),
      items: s.items.map((i) => ({
        n: i.n, type: i.type, value: i.value, until: i.until, state: i.state === "shared" && isExpired(i) ? "expired" : i.state,
        ...(i.state !== "removed" && listed && valuesOf(i).some((v) => listed.get(v)) && { listed: true as const }),
      })),
      purged: s.purged,
      pending: s.state === "removed" ? 0 : owedOf(s),
      ...(s.otherAccount && { otherKey: true as const }),
      ...(s.purgedName !== undefined && { whole: true as const }),
      ...(isHeld(s) && { held: true as const, ...(isStuck(s) && { stuck: true as const }) }),
    })),
  }
}
