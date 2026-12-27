// A visit to a decoy with a reasoning gate, with made-up values.
import type { GideonEvent } from "@/lib/types"
import { http, iso } from "./thread-events"

export const gate = (Gate: unknown, e: Partial<GideonEvent> = {}) =>
  http({ Msg: "Reasoning gate", HTTPMethod: "", RequestURI: "", Gate, ...e })

/**
 * Two requests that pass the gate strongly. The steps come before their request in the log,
 * and those of one request have its ID and second.
 */
export function strongVisit(start: number, e: Partial<GideonEvent> = {}, name = "gate"): { requests: GideonEvent[]; gates: GideonEvent[] } {
  const at = (s: number) => iso(start + s * 1000)
  const first = { ...e, ID: `${name}-1`, DateTime: at(0) }
  const second = { ...e, ID: `${name}-2`, DateTime: at(6) }
  const third = { ...e, ID: `${name}-3`, DateTime: at(11) }
  return {
    requests: [
      http({ ...first, RequestURI: "/script" }),
      // gideon leaves the correct answer out.
      http({ ...second, RequestURI: "/scriptText?answer=[redacted]", HTTPMethod: "POST", Body: "script=println+1&answer=[redacted]" }),
      http({ ...third, RequestURI: "/job/example/build", HTTPMethod: "POST" }),
    ],
    gates: [
      gate({ Step: "shown", Action: "script_console", Family: "patch-order" }, first),
      gate({ Step: "correct", Action: "script_console", Family: "patch-order", CorrectInRow: 1, FamiliesInRow: 1, ResponseMs: 6000, Fast: true, Proof: "lead" }, second),
      gate({ Step: "correct", Action: "build_trigger", Family: "zone-signing", CorrectInRow: 2, FamiliesInRow: 2, ResponseMs: 4900, Fast: true, Proof: "strong" }, third),
    ],
  }
}
