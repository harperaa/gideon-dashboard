import { queryOf } from "@/lib/server/always-mask"
import { ipProfile } from "@/lib/server/insights"
import { knownNow, knownOf } from "@/lib/server/opencti/known"
import { knownPulses, pulsesOf } from "@/lib/server/otx/counts"
import { NextRequest, NextResponse } from "@/lib/server/response"
import { normalizeQuery } from "@/lib/search"

/**
 * Everything known about one source IP: timeline, services, credentials, commands,
 * sessions (only events matching `q`, if given), and what is known of it at OTX and OpenCTI.
 */
export async function GET(req: NextRequest) {
  const sp = queryOf(req)
  const ip = sp.get("ip")?.trim()
  if (!ip || ip.length > 64) return NextResponse.json({ error: "ip required" }, { status: 400 })
  try {
    const profile = await ipProfile(ip, normalizeQuery(sp.get("q")))
    // Only an address that is in the log is looked up.
    const [otx, opencti] = await Promise.all([(profile.total ? pulsesOf : knownPulses)([profile.ip], { detail: true }), profile.total ? knownOf({ ips: [profile.ip] }) : knownNow([profile.ip])])
    return NextResponse.json({ ...profile, otx, opencti })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
