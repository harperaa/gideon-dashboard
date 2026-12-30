// Sharing, by the owner's click only. The browser names rows of a preview by number and never a
// value, and what it confirms is worked out again before a request is made. The requests are made
// in ../otx/client and ../opencti/client, which look at each value once more.
import { createHmac, randomBytes, randomUUID } from "node:crypto"
import { isTlp, MAX_OPENCTI_SHARE, PUBLIC_TLPS, type OpenctiShared, type SharePreview, type ShareRow, type Tlp } from "@/lib/share"
import { maskOut } from "../always-mask"
import { loadEvents } from "../events"
import { accountMark, createPulse, readAccount } from "../otx/client"
import { issueToken, verifyToken, type TokenProblem } from "../purge"
import { writing } from "../shutdown"
import { candidates, type Candidates } from "./candidates"
import { gates, type Gates } from "./gates"
import { addShare, changeShare, itemKey, LedgerError, previews, purges, sending, sharedValues, today } from "./ledger"
import { checkOpencti, shareToOpencti } from "./opencti"
import { audit, inTurn, noteRefs, removeNow, ShareError, type ShareProblem } from "./remove"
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
const markOf = ({ stamp }: Gates, rows: ShareRow[]) => createHmac("sha256", secret).update(JSON.stringify([stamp, rows])).digest("base64url")

export async function sharePreview(): Promise<SharePreview> {
  const now = gates()
  const { checkedBy, key, opencti } = now
  if (now.problems.length) return { problems: now.problems, checkedBy, key, opencti, noLog: false, token: "", expiresAt: 0, rows: [], more: 0, left: {}, lookups: 0 }
  const before = purges()
  const found = await candidates(now, { enqueue: true })
  if (purges() !== before) return sharePreview()
  const rows = found.rows.slice(0, MAX_SHARE)
  const issued = issueToken(markOf(now, rows))
  for (const [t, p] of previews) if (p.expiresAt < Date.now()) previews.delete(t)
  previews.set(issued.token, { rows, expiresAt: issued.expiresAt })
  return { problems: [], checkedBy, key, opencti, noLog: found.noLog, ...issued, rows, more: found.rows.length - rows.length, left: found.left, lookups: found.lookups }
}

/** What the browser sends, unchecked. */
export interface Confirmation {
  token?: unknown
  /** Positions of rows. */
  selected?: unknown
  choice?: unknown
  to?: unknown
}
/** With two services, one can succeed while the other fails: then there is a problem in place of its result. */
export interface Confirmed {
  bundle?: object
  result?: "shared" | "unknown"
  problem?: ShareProblem
  opencti?: OpenctiShared
  openctiProblem?: ShareProblem
}

/**
 * Shares the chosen rows of a preview, or gives them as a file. At any doubt, nothing is sent. The
 * token counts once, before the first wait. With two services, each part waits for its own turn, one
 * after the other, and looks at everything again then.
 */
export const shareConfirm = (body: Confirmation): Promise<Confirmed> => writing(() => confirmNow(body))

const SERVICES: Record<string, { otx: boolean; opencti: boolean }> = {
  otx: { otx: true, opencti: false }, opencti: { otx: false, opencti: true }, both: { otx: true, opencti: true }, stix: { otx: false, opencti: false },
}

async function confirmNow({ token, selected, choice, to }: Confirmation): Promise<Confirmed> {
  if (typeof to !== "string" || !Object.hasOwn(SERVICES, to)) throw new ShareError("choice")
  const on = SERVICES[to]
  const { name, tlp, public: open } = (choice ?? {}) as Record<string, unknown>
  // For OpenCTI alone nothing of it counts: all of that is fixed there.
  const pulse = typeof name === "string" && isTlp(tlp) && typeof open === "boolean" && (!open || PUBLIC_TLPS.includes(tlp)) ? { name, tlp, public: open } : null
  if (!pulse && to !== "opencti") throw new ShareError("choice")
  if (!Array.isArray(selected) || !selected.length || selected.length > MAX_SHARE || new Set(selected).size !== selected.length) throw new ShareError("choice")
  const now = gates()
  if (now.problems.length) throw new ShareError("blocked")
  if (on.otx && now.key !== "set") throw new ShareError("off")
  // The file is for passing on, so OTX has to have been asked about what is in it.
  if (to === "stix" && now.checkedBy !== "otx") throw new ShareError("off")
  if (on.opencti && now.opencti.state !== "ready") throw new ShareError("opencti_off")
  // Before the token is used up: a name can be corrected.
  if (on.otx && !now.passName(pulse!.name)) throw new ShareError("name")

  const preview = previews.get(token as string)
  if (selected.some((i) => !Number.isInteger(i) || i < 0 || i >= (preview?.rows.length ?? MAX_SHARE))) throw new ShareError("choice")
  const rows = preview ? (selected as number[]).map((i) => preview.rows[i]) : []
  const forOtx = rows.filter((r) => on.otx && r.to.includes("otx"))
  const forOpencti = rows.filter((r) => on.opencti && r.to.includes("opencti"))
  if (preview && to !== "stix") {
    const isSomewhere = (r: ShareRow) => forOtx.includes(r) || forOpencti.includes(r)
    if (!rows.every(isSomewhere) || (on.otx && !forOtx.length) || (on.opencti && !forOpencti.length) || forOpencti.length > MAX_OPENCTI_SHARE) throw new ShareError("choice")
  }
  const problem = verifyToken(token, markOf(now, preview?.rows ?? []))
  if (problem) throw new ShareTokenError(problem)

  if (to === "stix") {
    await checkAgain(rows, now)
    const bundle = stixBundle(rows, pulse!.tlp, today(), gates().pass)
    if (!bundle) throw new ShareError("blocked")
    // A listed word can be in its fixed texts, such as the marking. With a mask in it, the file would be broken.
    if (JSON.stringify(maskOut(bundle)) !== JSON.stringify(bundle)) throw new ShareError("masked")
    await audit("stix", rows)
    return { bundle }
  }
  const out: Confirmed = {}
  if (on.otx) {
    try {
      out.result = await inTurn("otx", () => toOtx(forOtx, pulse!, now))
    } catch (e) {
      if (!on.opencti || !(e instanceof ShareError)) throw e
      out.problem = e.problem
    }
  }
  if (on.opencti) {
    try {
      out.opencti = await inTurn("opencti", () => toOpencti(forOpencti, now))
    } catch (e) {
      if (!on.otx) throw e
      // What came of OTX has to be said all the same.
      if (!(e instanceof ShareError || e instanceof LedgerError)) console.error("share: to OpenCTI:", (e as NodeJS.ErrnoException).code ?? "error")
      out.openctiProblem = e instanceof ShareError ? e.problem : e instanceof LedgerError ? "opencti_damaged" : "opencti_down"
    }
  }
  return out
}

const isSame = (row: ShareRow) => (r: ShareRow) => itemKey(r) === itemKey(row) && r.until === row.until
/**
 * Something new in the log, a share from another tab or an answer of OTX can speak against one by
 * now. From here to the request nothing else runs.
 */
async function checkAgain(rows: ShareRow[], now: Gates): Promise<Candidates> {
  const found = await candidates(now, { atOnce: true })
  if (rows.some((row) => !found.rows.some(isSame(row)))) throw new ShareError("changed")
  if (gates().stamp !== now.stamp) throw new ShareTokenError("file_changed")
  return found
}

async function toOtx(rows: ShareRow[], pulse: { name: string; tlp: Tlp; public: boolean }, now: Gates): Promise<"shared" | "unknown"> {
  // Without knowing whose key it is, what is shared could never be taken back for certain.
  const known = await readAccount()
  if (known !== "known") throw new ShareError(known === "down" ? "unavailable" : "account")
  const found = await checkAgain(rows, now)
  const items = rows.map(({ type, value, until }) => ({ type, value, ...(until && { until }) }))
  const id = randomUUID()
  const account = accountMark(id)
  if (!account) throw new ShareError("account") // or the key was replaced just now
  addShare({ id, account, ...pulse }, items.map((i) => (i.type === "sha256" ? { ...i, from: found.from.get(i.value) } : i)))
  try {
    const made = await createPulse({ ...pulse, items })
    if (typeof made === "string" && made !== "unsure") {
      changeShare(id, () => null)
      throw new ShareError(made)
    }
    const unsure = typeof made === "string"
    // Its name may have been purged meanwhile. The purge waits for its turn, and removes it then.
    changeShare(id, (s) => (unsure ? { ...s, state: "unknown" } : { ...s, state: made.asAsked && s.purgedName === undefined ? "shared" : "removing", pulse: made.id, purgedName: undefined, purgedValues: undefined }))
    await audit(unsure ? "share_unknown" : "share", items)
    if (unsure) return "unknown"
    if (!made.asAsked) {
      // More people may see it than the owner chose, so it doesn't stay.
      if ((await removeNow(id, items)) !== "done") throw new ShareError("altered")
      changeShare(id, () => null)
      throw new ShareError("withdrawn")
    }
  } finally {
    // Should the record not have been changed, it says "unknown" from now on.
    sending.delete(id)
  }
  await noteRefs(id).catch(() => {}) // it is shared all the same
  return "shared"
}

async function toOpencti(rows: ShareRow[], now: Gates): Promise<OpenctiShared> {
  await checkOpencti()
  let events: unknown
  let found: Candidates | undefined
  /** It takes a while until the last one is sent, and the log goes on meanwhile. */
  const isStill = async (row: ShareRow) => {
    const latest = (await loadEvents()).events
    const on = gates()
    if (on.problems.length || on.opencti.state !== "ready" || on.stamp !== now.stamp) return false
    if (!found || latest !== events) {
      events = latest
      found = await candidates(on, {})
    }
    // OTX has a turn of its own, so it can be taken back there meanwhile.
    return sharedValues().get(itemKey(row)) !== "removed" && found.rows.some((r) => isSame(row)(r) && r.to.includes("opencti"))
  }
  if (!(await isStill(rows[0]))) throw new ShareError("changed")
  return shareToOpencti(rows, now.openctiStamp, found!.from, isStill)
}
