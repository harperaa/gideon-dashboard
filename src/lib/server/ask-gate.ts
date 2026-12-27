// What every route that asks gideon's analyst a question shares: the checks before it, one
// rate limit for all of them, and the answers for failures.
import { ASK_ERRORS, type AskErrorCode, type AskFailure } from "@/lib/analyst"
import { cutText } from "./always-mask"
import { analystConfig, clientLimiter, clientOf, readBounded } from "./analyst"
import { guardOrigin } from "./guard"
import { st } from "./lang"
import { NextResponse } from "./response"

/** As gideon's own limit. */
const MAX_BODY_BYTES = 16 * 1024
export const NO_STORE = { "Cache-Control": "no-store" }

/** One bucket: a question counts the same whichever page it was asked on. */
const allow = clientLimiter(6, 20)

/** Counts one more question of a request that asks several. 0 when allowed, else the milliseconds to wait. */
export const countAsk = (req: Request) => allow(clientOf(req))

/**
 * gideon rejecting our token is a 502 here, never a 401: to the browser that would mean
 * its own dashboard login.
 */
const STATUS: Record<AskErrorCode, number> = {
  off: 404, invalid: 400, too_large: 413, rate_limited: 429, busy: 503, unauthorized: 502,
  misconfigured: 502, not_found: 404, model_failed: 502, unreachable: 502, timeout: 504,
  model_unavailable: 502, model_timeout: 504, model_rate_limited: 503, model_bad_reply: 502, analysis_unavailable: 503,
}

/**
 * gideon has no per-request limit for the length of an answer, only its configured
 * maxResponseTokens. This is about 600 tokens of English.
 */
export const MAX_ANSWER_CHARS = 2400

/** The beginning of a long answer. It is masked after this, so it never ends within a listed value. */
export function clipAnswer(answer: string, max = MAX_ANSWER_CHARS): { answer: string; clipped?: true } {
  const cut = cutText(answer, max)
  return cut === null ? { answer } : { answer: `${cut.trimEnd()}…`, clipped: true }
}

export function askFailure(code: AskErrorCode, retryAfterMs?: number | null) {
  const retryAfter = retryAfterMs ? Math.ceil(retryAfterMs / 1000) : undefined
  const body: AskFailure = { error: st(ASK_ERRORS[code]), code, ...(retryAfter ? { retryAfter } : {}) }
  return NextResponse.json(body, { status: STATUS[code], headers: { ...NO_STORE, ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } })
}

/** The body of a question that may proceed, or the response that refuses it. */
export async function admitAsk(req: Request): Promise<string | NextResponse> {
  const refused = guardOrigin(req)
  if (refused) return refused
  if (analystConfig() === null) return askFailure("off")
  const wait = allow(clientOf(req))
  if (wait) return askFailure("rate_limited", wait)
  const text = await readBounded(req.body, MAX_BODY_BYTES).catch(() => "")
  return text ?? askFailure("too_large")
}
