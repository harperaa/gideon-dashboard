// What was shared: the list of it, and taking it back. A value may be on the masking list by the
// time it is taken back, so none is ever sent for that: only the IDs of pulses and indicators.
import { appendAudit, auditFile, type AuditRecord } from "@/lib/purge/core"
import type { PurgeResult } from "@/lib/purge/kinds"
import type { SharedList, ShareOutcome } from "@/lib/share"
import { deletePulse, gate, keyMark, pulseContents, pulsePage, pulsesNamed, removeIndicators, type NoChange } from "../otx/client"
import { writing } from "../shutdown"
import { changeShare, isExpired, isListed, LedgerError, readLedger, type Item, type Share } from "./ledger"

/** Why nothing was sent, or, for "gone" and "open", why there is nothing to do. */
export type ShareProblem = Exclude<NoChange, "unsure"> | "choice" | "name" | "changed" | "gone" | "open"
export class ShareError extends Error {
  problem: ShareProblem
  constructor(problem: ShareProblem) {
    super(problem)
    this.problem = problem
  }
}

// On globalThis, because a purge takes things back too, and route handlers can be bundled separately.
const g = globalThis as unknown as { __shareTurn?: Promise<unknown> }
/** One at a time, so that two clicks or two tabs can't share the same thing twice. */
export function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = writing(() => (g.__shareTurn ?? Promise.resolve()).then(work))
  g.__shareTurn = run.catch(() => {})
  return run
}

/** Counts only. What was done is done, whether this can be written or not. */
export async function audit(action: AuditRecord["action"], items: Pick<Item, "type">[]) {
  const stores = { ip: items.filter((i) => i.type === "ip").length, sha256: items.filter((i) => i.type === "sha256").length }
  await appendAudit(auditFile(), { source: "ui", action, stores }).catch((e) => console.error("share: the audit log:", (e as NodeJS.ErrnoException).code ?? "error"))
}

function find(id: unknown): Share {
  const s = readLedger().find((x) => x.id === id)
  if (!s) throw new ShareError("gone")
  return s
}

/** Notes OTX's IDs. What is in the pulse and not in the record was purged here, so it has to go there too. */
function learn(id: string, contents: Map<string, number>) {
  changeShare(id, (s) => {
    const values = new Set(s.items.map((i) => i.value))
    const rest = [...contents].filter(([value]) => !values.has(value)).map(([, ref]) => ref)
    // Only when all that is there is known can it be said that something isn't.
    const complete = contents.size > 0 && rest.length <= s.purged
    return {
      ...s,
      items: s.items.map((i): Item => {
        const ref = contents.get(i.value)
        return ref !== undefined ? { ...i, ref } : i.state === "removing" && complete ? { ...i, state: "removed" } : i
      }),
      pending: s.purged ? [...new Set([...s.pending, ...rest])] : s.pending,
    }
  })
}

/** After a share: OTX's own IDs. It works without them too, only less directly. */
export async function noteRefs(id: string) {
  const contents = await pulseContents(find(id))
  if (!(contents instanceof Map)) return
  learn(id, contents)
  // Purged while they were on their way.
  if (find(id).pending.length) await settle(id)
}

const allGone = (id: string) => {
  changeShare(id, (s) => ({ ...s, missed: undefined, state: "removed", pending: [], items: s.items.map((i): Item => ({ ...i, state: "removed" })) }))
  return "done" as const
}
/** It isn't there for the key that is set now, which isn't the one it was shared with. That says nothing, so all stays marked. */
const notForThisKey = (id: string) => {
  changeShare(id, (s) => ({ ...s, missed: keyMark(id) ?? undefined }))
  return "other_key" as const
}
/** Only as long as that key is the one that is set. */
const isMissed = (s: Share) => s.missed !== undefined && s.missed === keyMark(s.id)

/** Has OTX remove what is marked for it. */
async function settle(id: string): Promise<ShareOutcome> {
  let s = find(id)
  if (!s.pulse) return "pending"
  if (s.state === "removed") return "done"
  let whole = s.state === "removing"
  if (!whole && s.items.some((i) => i.state === "removing" && i.ref === null)) {
    const contents = await pulseContents(s)
    if (contents === null) return "pending"
    if (contents === "gone") return allGone(id)
    if (contents === "other_key") return notForThisKey(id)
    learn(id, contents)
    s = find(id)
  }
  const out = s.items.filter((i) => i.state === "removing")
  const refs = [...s.pending, ...out.flatMap((i) => i.ref ?? [])]
  // A pulse with nothing in it is of no use.
  whole ||= !s.items.some((i) => i.state === "shared")
  if (!whole) {
    // OTX has it, but not under a name that it can be found by.
    const lost = out.some((i) => i.ref === null)
    if (!refs.length && !lost) return "done"
    let result = lost ? ("invalid" as const) : await removeIndicators(s, refs)
    if (result === "done") {
      const contents = await pulseContents(s)
      if (typeof contents === "string") result = contents
      else if (contents && [...contents.values()].some((ref) => refs.includes(ref))) result = "invalid" // it only said so
    }
    if (result === "gone") return allGone(id)
    if (result === "other_key") return notForThisKey(id)
    if (result === "done") {
      changeShare(id, (x) => ({
        ...x,
        missed: undefined,
        pending: x.pending.filter((ref) => !refs.includes(ref)),
        items: x.items.map((i): Item => (i.state === "removing" && i.ref !== null && refs.includes(i.ref) ? { ...i, state: "removed" } : i)),
      }))
      return "done"
    }
    if (result !== "invalid") return "pending"
    // It can't remove single ones. For a value of the operator, the whole pulse has to go.
    const { pass } = gate()
    if (!s.pending.length && !out.some((i) => isListed(i, pass))) return "refused"
    changeShare(id, (x) => ({ ...x, state: "removing" }))
  }
  const result = await deletePulse(s)
  if (result === "other_key") return notForThisKey(id)
  return result === "done" || result === "gone" ? allGone(id) : result === "invalid" ? "refused" : "pending"
}

/** Removes one item of a pulse, or the whole pulse. It is noted first, so a request that fails can be made again. */
export const shareRemove = (id: unknown, n?: unknown): Promise<ShareOutcome> =>
  inTurn(async () => {
    const s = find(id)
    if (!s.pulse) throw new ShareError("open")
    const items = s.items.filter((i) => i.state !== "removed" && (n === undefined || i.n === n))
    if (s.state === "removed" || (n !== undefined && !items.length)) throw new ShareError("gone")
    changeShare(s.id, (x) => (n === undefined ? { ...x, state: "removing" } : { ...x, items: x.items.map((i): Item => (i.n === n ? { ...i, state: "removing" } : i)) }))
    const result = await settle(s.id)
    if (result === "done") await audit("unshare", items)
    return result
  })

/** Asks OTX again to remove what it still has to. */
export const shareRetry = (id: unknown): Promise<ShareOutcome> =>
  inTurn(async () => {
    const s = find(id)
    if (!s.pulse) throw new ShareError("open")
    const items = s.items.filter((i) => i.state === "removing" || (s.state === "removing" && i.state === "shared"))
    const result = await settle(s.id)
    if (result === "done") await audit("unshare", items)
    return result
  })

const MAX_CHECKED = 10

/** After a request without a clear answer: whether there is a pulse with that name, and in it nothing but what was sent. */
export const shareCheck = (id: unknown): Promise<ShareOutcome> =>
  inTurn(async () => {
    const s = find(id)
    if (s.state !== "unknown") throw new ShareError("gone")
    // The list is of the account of the key that is set now, so a pulse in it is known to be that one's.
    const by = keyMark(s.id)
    const named = await pulsesNamed(s.name)
    if (!named || !by) return "pending"
    const taken = new Set(readLedger().flatMap((x) => x.pulse ?? []))
    const values = new Set(s.items.map((i) => i.value))
    for (const pulse of named.filter((p) => !taken.has(p)).slice(0, MAX_CHECKED)) {
      const contents = await pulseContents({ id: s.id, by, pulse })
      if (contents === null || contents === "other_key") return "pending" // the key was replaced just now
      if (contents === "gone" || !contents.size || [...contents.keys()].filter((v) => !values.has(v)).length > s.purged) continue
      changeShare(s.id, (x) => ({ ...x, state: "shared", pulse, by, missed: undefined }))
      learn(s.id, contents)
      if (find(s.id).pending.length) await settle(s.id)
      return "found"
    }
    return s.by === by ? "absent" : notForThisKey(s.id)
  })

/** Deletes the record of a request without a clear answer, once the owner has made sure. */
export const shareForget = (id: unknown): Promise<void> =>
  inTurn(async () => {
    const s = find(id)
    if (s.state !== "unknown") throw new ShareError("gone")
    changeShare(s.id, () => null)
  })

const PURGE_MS = 20_000
/** After a purge: has OTX remove what was purged here. Whatever OTX does, the purge is done. */
export const removePurged = (): Promise<PurgeResult["shared"]> =>
  inTurn(async () => {
    const due = () => readLedger().filter((s) => s.pending.length || s.state === "removing" || (s.purged && !s.pulse))
    try {
      const all = due()
      if (!all.length) return "none"
      const end = Date.now() + PURGE_MS
      // When OTX can't answer now, it isn't asked for the others either.
      for (const s of all) if (s.pulse && (Date.now() > end || (await settle(s.id)) === "pending")) break
      const left = due()
      return !left.length ? "removed" : left.some(isMissed) ? "other_key" : "pending"
    } catch (e) {
      console.error("share: removing what was purged:", e instanceof LedgerError ? "the record is damaged" : ((e as NodeJS.ErrnoException).code ?? "error"))
      return "pending"
    }
  })

export function sharedList(): SharedList {
  let shares: Share[]
  try {
    shares = readLedger()
  } catch {
    return { pulses: [], damaged: true }
  }
  const { problems, pass } = gate({ keyless: true })
  return {
    damaged: false,
    pulses: shares.toReversed().map((s) => ({
      id: s.id, service: s.service, name: s.name, public: s.public, tlp: s.tlp, at: s.at, state: s.state,
      page: s.state === "removed" ? undefined : pulsePage(s.pulse),
      items: s.items.map((i) => ({
        n: i.n, type: i.type, value: i.value, until: i.until, state: i.state === "shared" && isExpired(i) ? "expired" : i.state,
        ...(i.state !== "removed" && !problems.length && isListed(i, pass) && { listed: true as const }),
      })),
      purged: s.purged,
      pending: s.pending.length + (s.pulse ? 0 : s.purged),
      ...(isMissed(s) && { otherKey: true as const }),
    })),
  }
}
