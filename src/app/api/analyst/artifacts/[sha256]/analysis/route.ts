import { NextResponse } from "@/lib/server/response"
import { isSha256, REANALYZE_ERRORS } from "@/lib/analyst"
import { clientLimiter, clientOf } from "@/lib/server/analyst"
import { st } from "@/lib/server/lang"
import { storedStatic } from "@/lib/server/static-report"

/** One per opened panel, and one every 5 s while a new analysis is awaited. gideon allows 120 in all. */
const allow = clientLimiter(60, 120)
const NO_STORE = { "Cache-Control": "no-store" }

/** The stored static analysis of a file, checked and capped; null when gideon has none. */
export async function GET(req: Request, { params }: { params: Promise<{ sha256: string }> }) {
  const { sha256 } = await params
  if (!isSha256(sha256)) return NextResponse.json({ error: st(REANALYZE_ERRORS.invalid) }, { status: 400, headers: NO_STORE })
  const wait = allow(clientOf(req))
  if (wait) {
    return NextResponse.json({ error: st("静态分析请求过于频繁，请稍后再试") }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.ceil(wait / 1000)) } })
  }
  return NextResponse.json(await storedStatic(sha256, req.signal), { headers: NO_STORE })
}
