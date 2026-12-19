import { NextRequest, NextResponse } from "next/server"
import { ipProfile } from "@/lib/server/insights"

/** Everything known about one source IP: timeline, services, credentials, commands, sessions. */
export async function GET(req: NextRequest) {
  const ip = req.nextUrl.searchParams.get("ip")?.trim()
  if (!ip || ip.length > 64) return NextResponse.json({ error: "ip required" }, { status: 400 })
  try {
    return NextResponse.json(await ipProfile(ip))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
