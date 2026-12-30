// Sharing, by the owner's click only. The browser names rows of a preview by number and never a
// value, and what it confirms is worked out again before a request is made. The requests are made
// in ../otx/client, which looks at each value once more.
import { createHmac, randomBytes, randomUUID } from "node:crypto"
import { isTlp, PUBLIC_TLPS, type SharePreview, type ShareRow } from "@/lib/share"
import { maskOut } from "../always-mask"
import { accountMark, createPulse, gate, readAccount, type Gate } from "../otx/client"
import { issueToken, verifyToken, type TokenProblem } from "../purge"
import { candidates } from "./candidates"
import { addShare, changeShare, itemKey, sending, today } from "./ledger"
import { audit, inTurn, noteRefs, removeNow, ShareError } from "./remove"
import { stixBundle } from "./stix"

/** As many as one can look through. */
export const MAX_SHARE = 500

export class ShareTokenError extends Error {
  problem: TokenProblem
  constructor(problem: TokenProblem) {
    super(problem)
    this.problem = problem
  }
}

const secret = randomBytes(32)
/** What a token is for: these rows, and the masking list as it was. Signed, for the list has short values in it. */
const markOf = ({ stamp }: Gate, rows: ShareRow[]) => createHmac("sha256", secret).update(JSON.stringify([stamp, rows])).digest("base64url")
/** Kept until they expire, so that a second click hears that the first one counted. */
const previews = new Map<string, { rows: ShareRow[]; expiresAt: number }>()

export async function sharePreview(): Promise<SharePreview> {
  const now = gate({ keyless: true })
  const key = !now.set ? "none" : now.paused ? "refused" : "set"
  if (now.problems.length) return { problems: now.problems, key, noLog: false, token: "", expiresAt: 0, rows: [], more: 0, left: {}, lookups: 0 }
  const found = await candidates(now, true)
  const rows = found.rows.slice(0, MAX_SHARE)
  const issued = issueToken(markOf(now, rows))
  for (const [t, p] of previews) if (p.expiresAt < Date.now()) previews.delete(t)
  previews.set(issued.token, { rows, expiresAt: issued.expiresAt })
  return { problems: [], key, noLog: found.noLog, ...issued, rows, more: found.rows.length - rows.length, left: found.left, lookups: found.lookups }
}

/** What the browser sends, unchecked. */
export interface Confirmation {
  token?: unknown
  /** Positions of rows. */
  selected?: unknown
  choice?: unknown
  to?: unknown
}
export type Confirmed = { result: "shared" | "unknown" } | { bundle: object }

/** Shares the chosen rows of a preview, or gives them as a file. At any doubt, nothing is sent. */
export const shareConfirm = (body: Confirmation): Promise<Confirmed> => inTurn(() => confirmNow(body))

async function confirmNow({ token, selected, choice, to }: Confirmation): Promise<Confirmed> {
  const { name, tlp, public: open } = (choice ?? {}) as Record<string, unknown>
  if ((to !== "otx" && to !== "stix") || typeof name !== "string" || !isTlp(tlp) || typeof open !== "boolean" || (open && !PUBLIC_TLPS.includes(tlp))) throw new ShareError("choice")
  if (!Array.isArray(selected) || !selected.length || selected.length > MAX_SHARE || new Set(selected).size !== selected.length) throw new ShareError("choice")
  const now = gate({ keyless: true })
  if (now.problems.length) throw new ShareError("blocked")
  if (to === "otx" && (!now.set || now.paused)) throw new ShareError("off")
  // Before the token is used up: a name can be corrected.
  if (to === "otx" && !now.passName(name)) throw new ShareError("name")

  const preview = previews.get(token as string)
  if (selected.some((i) => !Number.isInteger(i) || i < 0 || i >= (preview?.rows.length ?? MAX_SHARE))) throw new ShareError("choice")
  const problem = verifyToken(token, markOf(now, preview?.rows ?? []))
  if (problem) throw new ShareTokenError(problem)
  const rows = (selected as number[]).map((i) => preview!.rows[i])
  // Without knowing whose key it is, what is shared could never be taken back for certain.
  if (to === "otx") {
    const known = await readAccount()
    if (known !== "known") throw new ShareError(known === "down" ? "unavailable" : "account")
  }
  // Something new in the log, a share from another tab or an answer of OTX can speak against one by now.
  const found = await candidates(now, false)
  const still = new Map(found.rows.map((r) => [itemKey(r), r.until]))
  if (rows.some((r) => !still.has(itemKey(r)) || still.get(itemKey(r)) !== r.until)) throw new ShareError("changed")
  // From here to the request nothing else runs.
  const { stamp, pass } = gate({ keyless: true })
  if (stamp !== now.stamp) throw new ShareTokenError("file_changed")

  if (to === "stix") {
    const bundle = stixBundle(rows, tlp, today(), pass)
    if (!bundle) throw new ShareError("blocked")
    // A listed word can be in its fixed texts, such as the marking. With a mask in it, the file would be broken.
    if (JSON.stringify(maskOut(bundle)) !== JSON.stringify(bundle)) throw new ShareError("masked")
    await audit("stix", rows)
    return { bundle }
  }
  const id = randomUUID()
  const account = accountMark(id)
  if (!account) throw new ShareError("account") // or the key was replaced just now
  addShare({ id, account, name, public: open, tlp }, rows.map((r) => (r.type === "sha256" ? { ...r, from: found.from.get(r.value) } : r)))
  try {
    const made = await createPulse({ name, public: open, tlp, items: rows })
    if (typeof made === "string" && made !== "unsure") {
      changeShare(id, () => null)
      throw new ShareError(made)
    }
    const unsure = typeof made === "string"
    // Its name may have been purged meanwhile. The purge waits for its turn, and removes it then.
    changeShare(id, (s) => (unsure ? { ...s, state: "unknown" } : { ...s, state: made.asAsked && s.purgedName === undefined ? "shared" : "removing", pulse: made.id, purgedName: undefined }))
    await audit(unsure ? "share_unknown" : "share", rows)
    if (unsure) return { result: "unknown" }
    if (!made.asAsked) {
      // More people may see it than the owner chose, so it doesn't stay.
      if ((await removeNow(id, rows)) !== "done") throw new ShareError("altered")
      changeShare(id, () => null)
      throw new ShareError("withdrawn")
    }
  } finally {
    // Should the record not have been changed, it says "unknown" from now on.
    sending.delete(id)
  }
  await noteRefs(id).catch(() => {}) // it is shared all the same
  return { result: "shared" }
}
