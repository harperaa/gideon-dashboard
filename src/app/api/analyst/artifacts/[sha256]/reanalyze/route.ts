import { NextResponse } from "next/server"
import { isSha256, REANALYZE_ERRORS, type ReanalyzeErrorCode, type ReanalyzeFailure } from "@/lib/analyst"
import { analystConfig, clientLimiter, reanalyzeArtifact } from "@/lib/server/analyst"
import { guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"

/** Each one is a request to the model, so far fewer than questions. */
const allow = clientLimiter(3, 10)
const NO_STORE = { "Cache-Control": "no-store" }

/** gideon rejecting our token is a 502, as for questions: a 401 would mean the dashboard's own login. */
const STATUS: Record<ReanalyzeErrorCode, number> = {
  off: 404, invalid: 400, not_stored: 404, in_progress: 409, rate_limited: 429, busy: 503, unauthorized: 502,
  misconfigured: 502, unsupported: 501, failed: 502, unreachable: 502, timeout: 504,
}

function failure(code: ReanalyzeErrorCode, retryAfterMs?: number | null) {
  const retryAfter = retryAfterMs ? Math.ceil(retryAfterMs / 1000) : undefined
  const body: ReanalyzeFailure = { error: st(REANALYZE_ERRORS[code]), code, ...(retryAfter ? { retryAfter } : {}) }
  return NextResponse.json(body, { status: STATUS[code], headers: { ...NO_STORE, ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } })
}

/** Has gideon analyse a stored file again. The result arrives later, as a new event in the log. */
export async function POST(req: Request, { params }: { params: Promise<{ sha256: string }> }) {
  const refused = guardOrigin(req)
  if (refused) return refused
  const { sha256 } = await params
  if (!isSha256(sha256)) return failure("invalid")
  if (analystConfig() === null) return failure("off")
  const client = req.headers.get("x-forwarded-for")?.split(",")[0].trim().slice(0, 64) || "direct"
  const wait = allow(client)
  if (wait) return failure("rate_limited", wait)
  // Not tied to the browser's connection: once sent, the request should get its answer logged.
  const result = await reanalyzeArtifact(sha256)
  return result.ok ? NextResponse.json({ queued: true }, { status: 202, headers: NO_STORE }) : failure(result.code, result.retryAfterMs)
}
