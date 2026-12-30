import { byteLength, isSha256, MAX_QUESTION_BYTES, MAX_SESSION_ID_BYTES, type AskErrorCode, type AskRequest } from "@/lib/analyst"
import { plainMasks } from "@/lib/mask-ref"
import { resolveTree } from "@/lib/server/always-mask"
import { analystConfig, askAnalyst } from "@/lib/server/analyst"
import { admitAsk, askFailure, NO_STORE } from "@/lib/server/ask-gate"
import { NextResponse } from "@/lib/server/response"

function parseAsk(text: string): AskRequest | AskErrorCode {
  let v: unknown
  try {
    v = resolveTree(JSON.parse(text))
  } catch {
    return "invalid"
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "invalid"
  const { question, sessionId, sha256 } = v as Record<string, unknown>
  if (typeof question !== "string" || !question.trim()) return "invalid"
  // A mask that stayed (see resolveText) is sent as a person sees it.
  const asked = plainMasks(question.trim())
  if (byteLength(asked) > MAX_QUESTION_BYTES) return "too_large"
  if (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId || byteLength(sessionId) > MAX_SESSION_ID_BYTES)) return "invalid"
  if (sha256 !== undefined && (typeof sha256 !== "string" || !isSha256(sha256))) return "invalid"
  return { question: asked, ...(sessionId ? { sessionId } : {}), ...(sha256 ? { sha256 } : {}) }
}

/** Whether the chat is set up. Says nothing about where, or why not. */
export async function GET() {
  const cfg = analystConfig()
  return NextResponse.json({ enabled: cfg !== null, ready: cfg?.ok === true }, { headers: NO_STORE })
}

/** Asks gideon's analyst one question, optionally about a session or a captured file. */
export async function POST(req: Request) {
  const text = await admitAsk(req)
  if (typeof text !== "string") return text
  const ask = parseAsk(text)
  if (typeof ask === "string") return askFailure(ask)
  const result = await askAnalyst(ask, { signal: req.signal })
  return result.ok ? NextResponse.json(result.answer, { headers: NO_STORE }) : askFailure(result.code, result.retryAfterMs)
}
