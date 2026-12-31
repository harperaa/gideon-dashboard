// The two services that something can be shared to, taken together: what is offered, and which of
// them has to know each value first. Each client still checks every value itself before it is sent.
import type { OpenctiProblem } from "@/lib/opencti"
import type { OtxProblem } from "@/lib/otx"
import type { OpenctiOffer, SharePreview, ShareService } from "@/lib/share"
import { blocksOf, gate as openctiGate } from "../opencti/client"
import { gate as otxGate } from "../otx/client"
import { openctiValues } from "./opencti-ledger"

export interface Gates {
  /** See SharePreview. */
  checkedBy: ShareService
  problems: (OtxProblem | OpenctiProblem)[]
  key: SharePreview["key"]
  opencti: OpenctiOffer
  /** Changes with the masking list, this machine's own addresses and the OpenCTI server. */
  stamp: string
  /** Of OpenCTI's client alone. */
  openctiStamp: string
  pass: (value: string) => string | null
  /** Whether a pulse may have this name. */
  passName: (name: string) => boolean
}

/** As it is now. */
export function gates(): Gates {
  const otx = otxGate({ keyless: true })
  const cti = openctiGate()
  // Without a key of OTX's, OpenCTI can do without it. With neither, the preview says what is missing for OTX.
  const checkedBy = otx.set || !cti.set ? "otx" : "opencti"
  const first = checkedBy === "otx" ? otx : cti
  const opencti = offerOf(cti)
  const both = opencti.state === "ready" && checkedBy === "otx" && cti.stamp !== otx.stamp
  return {
    checkedBy, problems: first.problems, opencti,
    key: !otx.set ? "none" : otx.paused ? "refused" : "set",
    stamp: JSON.stringify([checkedBy, otx.stamp, cti.stamp, cti.settings?.address]),
    openctiStamp: cti.stamp,
    // With the same stamp it is the same check.
    pass: (value) => (both && cti.pass(value) === null ? null : first.pass(value)),
    passName: otx.passName,
  }
}

function offerOf({ set, problems, paused, settings }: ReturnType<typeof openctiGate>): OpenctiOffer {
  if (!set) return { state: "none" }
  let damaged = false
  try {
    openctiValues()
  } catch {
    damaged = true
  }
  const blocks = blocksOf(settings ?? { version: null, sharing: null })
  const canDelete = settings?.sharing?.canDelete ?? false
  // While it is paused, the reason for that says it all.
  return problems.length || paused || blocks.length || damaged ? { state: "blocked", problems, blocks: paused || problems.length ? [] : blocks, paused, damaged } : { state: "ready", canDelete }
}
