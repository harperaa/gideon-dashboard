import { NextResponse } from "next/server"
import { ASK_ERRORS, byteLength, isSha256, MAX_QUESTION_BYTES, MAX_SESSION_ID_BYTES, type AskErrorCode, type AskFailure, type AskRequest } from "@/lib/analyst"
import { analystConfig, askAnalyst, clientLimiter, readBounded } from "@/lib/server/analyst"
import { guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"

/** As gideon's own limit. */
const MAX_BODY_BYTES = 16 * 1024
const allow = clientLimiter(6, 20)
const NO_STORE = { "Cache-Control": "no-store" }

/**
 * gideon rejecting our token is a 502 here, never a 401: to the browser that would mean
 * its own dashboard login.
 */
const STATUS: Record<AskErrorCode, number> = {
  off: 404, invalid: 400, too_large: 413, rate_limited: 429, busy: 503, unauthorized: 502,
  misconfigured: 502, not_found: 404, model_failed: 502, unreachable: 502, timeout: 504,
}

function failure(code: AskErrorCode, retryAfterMs?: number | null) {
  const retryAfter = retryAfterMs ? Math.ceil(retryAfterMs / 1000) : undefined
  const body: AskFailure = { error: st(ASK_ERRORS[code]), code, ...(retryAfter ? { retryAfter } : {}) }
  return NextResponse.json(body, { status: STATUS[code], headers: { ...NO_STORE, ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } })
}

function parseAsk(text: string): AskRequest | AskErrorCode {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return "invalid"
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "invalid"
  const { question, sessionId, sha256 } = v as Record<string, unknown>
  if (typeof question !== "string" || !question.trim()) return "invalid"
  if (byteLength(question.trim()) > MAX_QUESTION_BYTES) return "too_large"
  if (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId || byteLength(sessionId) > MAX_SESSION_ID_BYTES)) return "invalid"
  if (sha256 !== undefined && (typeof sha256 !== "string" || !isSha256(sha256))) return "invalid"
  return { question: question.trim(), ...(sessionId ? { sessionId } : {}), ...(sha256 ? { sha256 } : {}) }
}

/** Whether the chat is set up. Says nothing about where, or why not. */
export async function GET() {
  const cfg = analystConfig()
  return NextResponse.json({ enabled: cfg !== null, ready: cfg?.ok === true }, { headers: NO_STORE })
}

/** Asks gideon's analyst one question, optionally about a session or a captured file. */
export async function POST(req: Request) {
  const refused = guardOrigin(req)
  if (refused) return refused
  if (analystConfig() === null) return failure("off")
  const client = req.headers.get("x-forwarded-for")?.split(",")[0].trim().slice(0, 64) || "direct"
  const wait = allow(client)
  if (wait) return failure("rate_limited", wait)
  const text = await readBounded(req.body, MAX_BODY_BYTES).catch(() => "")
  if (text === null) return failure("too_large")
  const ask = parseAsk(text)
  if (typeof ask === "string") return failure(ask)
  const result = await askAnalyst(ask, { signal: req.signal })
  return result.ok ? NextResponse.json(result.answer, { headers: NO_STORE }) : failure(result.code, result.retryAfterMs)
}
