// Sharing to OpenCTI, one object at a time, and taking it back. The server may belong to somebody
// else, so only what we created and nobody else has used is ever changed or removed there. Each
// step is noted before the next one: whatever is cut off, the record says what may be there.
import { randomUUID } from "node:crypto"
import type { PurgeResult } from "@/lib/purge/kinds"
import type { OpenctiOutcome, OpenctiShared, OpenctiStop, SharedList, ShareRow } from "@/lib/share"
import {
  accountMark, addIndicator, deleteIndicator, emptyFromTrash, findIndicator, gate, indicatorsBetween, ONLY_AMBER, readIndicator, readRights, readTrash, setExpiry, type Not, type Own, type Remote,
} from "../opencti/client"
import { canDeleteOf } from "../opencti/store"
import { markOf } from "../otx/store"
import { itemKey, LedgerError, sharedValues, valuesOf } from "./ledger"
import {
  beginOpencti, changeOpencti, dueOf, endOpencti, isOwing, noteDue, noteItem, noteSending, noteStep, readOpencti, sendingTo, stayingOf, takeBefore, type Due, type OpenctiItem, type OpenctiShare,
} from "./opencti-ledger"
import { audit, compare, inTurn, ShareError } from "./remove"
import { patternOf } from "./stix"

const DAY = 24 * 60 * 60_000
/** No item is begun after this. The browser waits longer. */
const SHARE_MS = 60_000
const REMOVE_MS = 60_000
/** A server that is asked for its newest objects sooner than this may not have all of them yet. */
const SETTLED_MS = 10 * 60_000

/** Right before a share: whether it can be done. Throws ShareError. */
export async function checkOpencti() {
  const rights = await readRights()
  if (rights === "down") throw new ShareError("opencti_down")
  if (rights.blocks.length) throw new ShareError("opencti_rights")
}

const STOPS: Record<Exclude<Not, "failed">, OpenctiStop> = { refused: "changed", forbidden: "forbidden", unsure: "unsure", down: "down" }

/**
 * Shares these, after `checkOpencti`. `isStill`: whether this one may be shared, as the log and the
 * lists are now; it is asked before each. `from`: see Item. The first answer that isn't clear ends it.
 */
export async function shareToOpencti(rows: ShareRow[], stamp: string, from: Map<string, string[]>, isStill: (row: ShareRow) => Promise<boolean>): Promise<OpenctiShared> {
  const id = randomUUID()
  const account = accountMark(id)
  if (!account) throw new ShareError("opencti_down") // the server or the token was replaced just now
  const own = { id, account }
  const out: OpenctiShared = { shared: 0, existed: 0, failed: 0, unknown: 0, left: 0, undated: 0 }
  const done: Record<"shared" | "unknown", ShareRow[]> = { shared: [], unknown: [] }
  const end = Date.now() + SHARE_MS
  beginOpencti(id, account)
  try {
    for (const row of rows) {
      const stopped = Date.now() > end ? "time" : (await isStill(row)) ? await shareOne(own, row, stamp, from.get(row.value), out, done) : "changed"
      if (!stopped) continue
      out.stopped = stopped
      break
    }
  } finally {
    endOpencti(id)
    out.shared = done.shared.length
    out.unknown = done.unknown.length
    if (done.shared.length) await audit("share", done.shared, "opencti")
    if (done.unknown.length) await audit("share_unknown", done.unknown, "opencti")
  }
  return { ...out, left: rows.length - out.shared - out.existed - out.failed - out.unknown }
}

/** From OTX, which has a turn of its own: that can happen at any time. When it can't be told, nothing is sent. */
export function isTakenBack(row: ShareRow): boolean {
  try {
    return sharedValues().get(itemKey(row)) === "removed"
  } catch {
    return true
  }
}

/** Gives why nothing more is to be tried. */
async function shareOne(own: Own, row: ShareRow, stamp: string, from: string[] | undefined, out: OpenctiShared, done: Record<"shared" | "unknown", ShareRow[]>): Promise<OpenctiStop | undefined> {
  const { type, value } = row
  const found = await findIndicator(own, value, stamp)
  if (typeof found === "string") return found === "failed" ? "down" : STOPS[found]
  if (found.exists) {
    out.existed++
    return
  }
  const until = row.until && `${row.until}T00:00:00.000Z`
  const n = noteSending(own.id, { type, value, ...(from && { from }), ...(until && { ends: until }) })
  const made = await addIndicator(own, { type, value, until }, stamp, () => !isTakenBack(row))
  if (made === "unsure") {
    noteItem(own.id, n, { state: "unknown" })
    done.unknown.push(row)
    return "unsure"
  }
  if (typeof made === "string") {
    noteItem(own.id, n, null)
    if (made !== "failed") return STOPS[made]
    out.failed++
    return
  }
  // It was there all the same: created in between, or this user wasn't shown it.
  if (made.isOthers) {
    noteItem(own.id, n, null)
    out.existed++
    return
  }
  if (!made.isOurs) {
    // Nobody is said to have created it, so it can't be told whether it may be removed later on.
    noteItem(own.id, n, { ref: made.id, state: "kept", until: made.until ?? undefined })
    done.unknown.push(row)
    return "unsure"
  }
  if (!made.isAmber) {
    noteItem(own.id, n, { ref: made.id, state: "removing", marks: made.marks })
    out.failed++
    const outcome = await settleUnmarked(own.id, [n], Date.now() + REMOVE_MS)
    return outcome === "done" || outcome === "trash" ? undefined : "marking"
  }
  // The server can add markings of its own. With them it is as it was created, and can be removed later on.
  const isMarkedByServer = made.marks.length > 1 && !made.marks.includes("?")
  noteItem(own.id, n, { ref: made.id, state: "shared", until: made.until ?? undefined, ...(isMarkedByServer && { marks: made.marks }) })
  done.shared.push(row)
  if (!until) return
  const { isSet, isDown } = await putExpiry(own, n, made.id, until)
  if (!isSet) out.undated++
  if (isDown) return "down"
}

/** Creating it can have set a date of the server's own. What counts is what it says after this. */
async function putExpiry(own: Own, n: number, ref: string, until: string) {
  const set = await setExpiry(own, ref, until)
  const now = await readIndicator(own, ref)
  const said = typeof now === "string" ? undefined : (now.it?.until ?? undefined)
  noteItem(own.id, n, { until: said })
  return { isSet: said === until, isDown: typeof now === "string" || set === "down" || set === "unsure" }
}

/**
 * Has these removed, for OpenCTI doesn't say that they are TLP:AMBER: more people may see them than
 * the owner chose. They were never shared the way they were meant to be, so they can be again.
 */
async function settleUnmarked(id: string, ns: number[], end: number) {
  const outcome = await settle(id, end)
  changeOpencti(id, (s) => ({ ...s, items: s.items.filter((i) => i.state !== "removed" || !ns.includes(i.n)) }))
  return outcome
}

// ---- Taking it back ----

function find(id: unknown): OpenctiShare {
  const s = readOpencti().find((x) => x.id === id)
  if (!s) throw new ShareError("gone")
  return s
}

/** When several things came of it, the first of these is what the owner hears. */
const ORDER = ["pending", "no_right", "refused", "unseen", "kept", "trash", "done"] as const
type Settled = (typeof ORDER)[number]

/**
 * Has OpenCTI remove what is marked for it. Something counts as removed only when it isn't there
 * afterwards, and when we had it deleted: OpenCTI says the same of what this user may not see. What
 * somebody else has used is left alone, and so is what this token may not delete.
 */
async function settle(id: string, end: number): Promise<Settled | "other_server"> {
  const s = find(id)
  const isHere = () => s.account === accountMark(id)
  if (!isHere()) return "other_server"
  if (!dueOf(s).length) return "done"
  const rights = await readRights()
  if (rights === "down") return "pending"
  if (!isHere()) return "other_server"
  // Without a right to see them, it would say that none of them is there.
  if (!rights.canDelete || rights.blocks.includes("amber") || rights.blocks.includes("unknown")) return "no_right"

  const came = new Set<Settled>()
  for (const due of dueOf(s)) {
    if (Date.now() > end) {
      came.add("pending")
      break
    }
    const now = await removeOne(s, due, rights.hasTrash)
    if (now === "deleted") noteStep(id, due.ref, { asked: undefined, deleted: true })
    else came.add(now)
    if (now === "kept" || now === "unseen") noteDue(id, due.ref, now)
    if (now === "pending" || now === "no_right") break
  }
  const deleted = dueOf(find(id)).flatMap((d) => (d.deleted ? d.ref : []))
  if (deleted.length) for (const outcome of rights.hasTrash ? await emptyTrash(s, deleted, end) : [noteAll(id, deleted, "removed")]) came.add(outcome)
  return ORDER.find((o) => came.has(o)) ?? "done"
}

/** Whether nobody else has created, used or changed it since. `marks`: see Due. */
const isUntouched = (it: Remote, marks: readonly string[] = ONLY_AMBER) => it.isOurs && it.isUnused && it.marks.join() === marks.join()

/** Asked right before it is deleted, so that nothing is lost that somebody else did with it since. */
async function removeOne(own: Own, { ref, asked, deleted, marks }: Due, hasTrash: boolean): Promise<"deleted" | Exclude<Settled, "trash" | "done">> {
  if (deleted) return "deleted"
  const failed = (why: Not) => (why === "forbidden" ? "no_right" : why === "failed" ? "refused" : "pending")
  const before = await readIndicator(own, ref)
  if (typeof before === "string") return failed(before)
  if (!before.it) {
    if (!hasTrash) return asked ? "deleted" : "unseen"
    const trash = await readTrash(own)
    if (trash === "down") return "pending"
    // Having asked is no proof here, whether all of the trash can be read or not.
    return typeof trash !== "string" && trash.all.some((e) => e.of === ref) ? "deleted" : "unseen"
  }
  if (!isUntouched(before.it, marks)) return "kept"
  noteStep(own.id, ref, { asked: true })
  const answer = await deleteIndicator(own, ref)
  // Without an answer it may be deleted. After any other, it wasn't.
  if (answer === "unsure") return "pending"
  if (typeof answer !== "string") {
    const after = await readIndicator(own, ref)
    if (typeof after === "string") return "pending"
    if (!after.it) return "deleted"
  }
  noteStep(own.id, ref, { asked: undefined })
  return typeof answer === "string" ? failed(answer) : "refused"
}

function noteAll(id: string, refs: string[], now: "removed" | "trash"): Settled {
  for (const ref of refs) noteDue(id, ref, now)
  return now === "removed" ? "done" : "trash"
}

/** Deletes these from the server's trash too, and nothing else in it. What can't be stays there. */
async function emptyTrash(own: Own, refs: string[], end: number): Promise<Settled[]> {
  const before = await readTrash(own)
  if (before === "down") return ["pending"]
  if (typeof before === "string") return [noteAll(own.id, refs, "trash")]
  const came: Settled[] = []
  const asked: string[] = []
  for (const ref of refs) {
    const entries = before.all.filter((e) => e.of === ref)
    if (!entries.length) {
      // Not everything was listed, so it may be there.
      came.push(noteAll(own.id, [ref], before.isComplete ? "removed" : "trash"))
      continue
    }
    for (const { id } of entries) {
      if (Date.now() > end) return [...came, "pending"]
      const answer = await emptyFromTrash(own, id)
      if (answer === "down" || answer === "unsure") return [...came, "pending"]
    }
    asked.push(ref)
  }
  if (!asked.length) return came
  const after = await readTrash(own)
  if (typeof after === "string") return [...came, "pending"]
  const still = asked.filter((ref) => !after.isComplete || after.all.some((e) => e.of === ref))
  if (still.length) came.push(noteAll(own.id, still, "trash"))
  const gone = asked.filter((ref) => !still.includes(ref))
  if (gone.length) came.push(noteAll(own.id, gone, "removed"))
  return came
}

/** Removes one item, or all of a share. It is noted first, so a request that fails can be made again. */
export const openctiRemove = (id: unknown, n?: unknown): Promise<OpenctiOutcome> =>
  inTurn("opencti", async () => {
    const s = find(id)
    const isMeant = (i: OpenctiItem) => i.state === "shared" && i.ref !== null && (n === undefined || i.n === n)
    if (!s.items.some(isMeant)) throw new ShareError("gone")
    changeOpencti(s.id, (x) => ({ ...x, items: x.items.map((i): OpenctiItem => (isMeant(i) ? { ...i, state: "removing" } : i)) }))
    return removeNow(s.id)
  })

/** Asks OpenCTI again to remove what it still has to. */
export const openctiRetry = (id: unknown): Promise<OpenctiOutcome> => inTurn("opencti", () => removeNow(find(id).id))

async function removeNow(id: string): Promise<OpenctiOutcome> {
  const due = find(id).items.filter((i) => i.state === "removing")
  const outcome = await settle(id, Date.now() + REMOVE_MS)
  const now = new Map(find(id).items.map((i) => [i.n, i.state]))
  const gone = due.filter((i) => ["removed", "trash"].includes(now.get(i.n)!))
  if (gone.length) await audit("unshare", gone, "opencti")
  return outcome
}

const isUnclear = (s: OpenctiShare) => s.lost.length > 0 || s.items.some((i) => i.state === "unknown")

/**
 * After a request without a clear answer: whether the token's user has created it. Only the time is
 * sent for this. What was purged here since is known by a mark of its own, and then it is removed.
 * What is found has to be as `shareOne` wants it: TLP:AMBER, or it is removed, and with its date.
 * What others created too isn't ours to remove or to change, but it is there, so that is noted.
 */
export const openctiCheck = (id: unknown): Promise<OpenctiOutcome> =>
  inTurn("opencti", async () => {
    const s = find(id)
    if (!isUnclear(s)) throw new ShareError("gone")
    const isHere = () => s.account === accountMark(s.id)
    if (!isHere()) return "other_server"
    const rights = await readRights()
    if (rights === "down") return "pending"
    if (!isHere()) return "other_server"
    if (rights.blocks.includes("amber") || rights.blocks.includes("unknown")) return "no_right"
    // The clocks can differ.
    const list = await indicatorsBetween(s, s.at - DAY, s.at + DAY)
    if (typeof list === "string") return "pending"

    const refs = new Set(readOpencti().flatMap((x) => [...x.items.map((i) => i.ref), ...x.pending.map((d) => d.ref)]))
    let found = false
    let isKept = false
    const unmarked: number[] = []
    const undated: { n: number; ref: string; ends: string; listed: string | null }[] = []
    for (const r of list.all) {
      if (!r.isShared || refs.has(r.id)) continue
      // As it is now: it can have been purged since.
      const { items, lost } = find(s.id)
      const item = items.find((i) => i.state === "unknown" && patternOf(i.value) === r.pattern)
      const at = item ?? (lost.length ? lost.find((l) => l.mark === markOf("values", s.id, r.pattern)) : undefined)
      if (!at) continue
      const until = r.until ?? undefined
      if (!r.isOurs) {
        isKept = true
        noteItem(s.id, at.n, { ref: r.id, state: "kept", until })
        continue
      }
      found = true
      if (item && !r.isAmber) unmarked.push(item.n)
      else if (item?.ends && item.ends !== r.until) undated.push({ n: item.n, ref: r.id, ends: item.ends, listed: r.until })
      noteItem(s.id, at.n, { ref: r.id, until, state: r.isAmber ? "shared" : "removing", ...(!r.isAmber && { marks: r.marks }) })
    }
    // It never arrived, so it can be shared again. What has no mark can't be looked for.
    if (list.isComplete && Date.now() - s.at > SETTLED_MS) changeOpencti(s.id, (x) => ({ ...x, lost: x.lost.filter((l) => l.mark === null), items: x.items.filter((i) => i.state !== "unknown") }))
    const now = readOpencti().find((x) => x.id === s.id)
    const end = Date.now() + REMOVE_MS
    const outcome = now && dueOf(now).length ? await settleUnmarked(s.id, unmarked, end) : "done"
    let isUndated = false
    for (const { n, ref, ends, listed } of undated) {
      // The list is older by now, and a date that somebody else set or relies on isn't ours to change.
      const read = Date.now() > end ? "down" : await readIndicator(s, ref)
      const it = typeof read === "string" ? null : read.it
      if (it && isUntouched(it) && it.until === listed) {
        if (!(await putExpiry(s, n, ref, ends)).isSet) isUndated = true
        continue
      }
      const isTheirs = it !== null && !it.isOurs
      if (isTheirs) isKept = true
      else if (it?.until !== ends) isUndated = true
      noteItem(s.id, n, { until: it?.until ?? undefined, ...(isTheirs && { ref, state: "kept" as const }) })
    }
    if (unmarked.length && outcome !== "done") return "unmarked_left"
    if (isKept) return "found_kept"
    if (unmarked.length) return "unmarked"
    // Of what was purged here since.
    if (outcome !== "done") return outcome
    if (found) return isUndated ? "undated" : "found"
    return !list.isComplete ? "too_many" : now?.lost.some((l) => l.mark === null) ? "unlike" : "absent"
  })

/** Nothing can be found or removed by this record any more: see `shareForget` in ./remove. */
const isStuck = (s: OpenctiShare) => !sendingTo.has(s.id) && (s.account !== accountMark(s.id) || s.lost.some((l) => l.mark === null))

/** Deletes such a record, once the owner was warned that OpenCTI may still have what is in it. */
export const openctiForget = (id: unknown, anyway: unknown): Promise<void> =>
  inTurn("opencti", async () => {
    const s = find(id)
    if (anyway !== true || !isStuck(s)) throw new ShareError("gone")
    changeOpencti(s.id, (x) => ({ ...x, items: [], purged: 0 }))
  })

const PURGE_MS = 20_000
/**
 * After a purge: has OpenCTI remove what was purged here. Whatever it does, the purge is done. It is
 * told of all that stays there, also of what was known to stay before it was purged.
 */
export function removePurgedOpencti(): Promise<PurgeResult["opencti"]> {
  const owing = () => readOpencti().filter(isOwing)
  const before = takeBefore()
  return inTurn("opencti", async () => {
    try {
      const all = owing()
      const end = Date.now() + PURGE_MS
      let isOther = false
      for (const { id } of all) {
        const outcome = await settle(id, end)
        if (outcome === "other_server") isOther = true
        if (outcome === "pending" || outcome === "no_right") break
      }
      if (owing().length) return isOther ? "other_server" : "pending"
      // Something else that was in turn first may have done it, or found out that it stays.
      const now = readOpencti()
      if (before && now.some((s) => stayingOf(s) > (before.staying.get(s.id) ?? 0))) return "left"
      const owed = [...all.map((s) => s.id), ...(before?.owing ?? [])]
      // The owner dropped its record meanwhile: something in it stays there, or nobody knows what became of it.
      if ([...owed, ...(before?.stays ?? [])].some((id) => !now.some((s) => s.id === id))) return "left"
      return owed.length ? "removed" : "none"
    } catch (e) {
      console.error("share: removing what was purged from OpenCTI:", e instanceof LedgerError ? "the record is damaged" : ((e as NodeJS.ErrnoException).code ?? "error"))
      return "pending"
    }
  })
}

/** For the page: what was shared. The server's address isn't in it. */
export async function openctiList(): Promise<SharedList["opencti"]> {
  const now = gate()
  const canDelete = canDeleteOf(now.settings?.sharing ?? null)
  let shares: OpenctiShare[]
  let listed: Map<string, boolean> | undefined
  try {
    if (!now.problems.length) listed = await compare("opencti", readOpencti().flatMap((s) => s.items), now)
    shares = readOpencti() // as it is by now
  } catch {
    return { shares: [], damaged: true, canDelete }
  }
  const isExpired = (i: OpenctiItem) => i.state === "shared" && i.until !== undefined && Date.parse(i.until) <= Date.now()
  return {
    damaged: false, canDelete, ...(now.set && now.settings?.sharing === null && { untested: true as const }),
    shares: shares.toReversed().map((s) => ({
      id: s.id, at: s.at, purged: s.purged, pending: s.pending.length, unclear: s.lost.length, trash: s.trash, kept: s.kept,
      ...(s.account !== accountMark(s.id) && !sendingTo.has(s.id) && { otherServer: true as const }),
      ...(isStuck(s) && { stuck: true as const }),
      items: s.items.map((i) => ({
        n: i.n, type: i.type, value: i.value, until: i.until, state: isExpired(i) ? "expired" : i.state, ...(i.ref && i.state !== "removed" && i.state !== "trash" && { ref: i.ref }),
        ...(i.state !== "removed" && listed && valuesOf(i).some((v) => listed.get(v)) && { listed: true as const }),
      })),
    })),
  }
}
