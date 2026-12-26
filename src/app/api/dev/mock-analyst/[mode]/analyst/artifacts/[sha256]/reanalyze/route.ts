import { NextRequest, NextResponse } from "next/server"

/**
 * Local-dev stand-in for gideon's "analyse this file again", next to the mock question
 * route (see there for how to turn it on; 404 otherwise, including in production builds).
 * It analyses nothing and logs no event.
 *
 * Modes, as the last part of GIDEON_ANALYST_URL:
 *   ok        202; 404 "unknown_artifact" for a hash starting with "0"
 *   running   409, as when the file is already being analysed
 *   limited   429 with Retry-After: 60
 *   busy      503 "queue_full" with Retry-After: 60
 *   unavailable  503 "analysis_unavailable", as when no worker runs
 *   old       a plain-text 404, as from a gideon without this route
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_ANALYST === "1"
const fail = (error: string, status: number, retryAfter?: string) =>
  NextResponse.json({ error }, { status, headers: retryAfter ? { "Retry-After": retryAfter } : {} })

export async function POST(req: NextRequest, { params }: { params: Promise<{ mode: string; sha256: string }> }) {
  if (!enabled()) return fail("not found", 404)
  const { mode, sha256 } = await params
  if (mode === "old") return new NextResponse("404 page not found\n", { status: 404 })
  const token = process.env.GIDEON_ANALYST_TOKEN ?? ""
  if (!token || req.nextUrl.search || req.headers.get("authorization") !== `Bearer ${token}`) return new NextResponse("unauthorized\n", { status: 401 })
  if (mode === "limited") return fail("rate_limited", 429, "60")
  if (mode === "running") return fail("in_progress", 409)
  if (mode === "busy") return fail("queue_full", 503, "60")
  if (mode === "unavailable") return fail("analysis_unavailable", 503)
  if (mode !== "ok") return fail("not found", 404)
  if (sha256.startsWith("0")) return fail("unknown_artifact", 404)
  return NextResponse.json({ queued: true }, { status: 202 })
}
