import { byteLength, MAX_DOCS_QUESTION_BYTES, type AskAnswer, type AskErrorCode } from "@/lib/analyst"
import { docsPrompt } from "@/lib/docs/ask"
import { plainMasks } from "@/lib/mask-ref"
import { resolveTree } from "@/lib/server/always-mask"
import { askAnalyst, parseObject } from "@/lib/server/analyst"
import { admitAsk, askFailure, clipAnswer, NO_STORE } from "@/lib/server/ask-gate"
import { NextResponse } from "@/lib/server/response"

/** The body holds the question and nothing else: a client can't add context, a session or a file. */
function parseQuestion(text: string): { question: string } | AskErrorCode {
  const v = resolveTree(parseObject(text))
  if (!v || Object.keys(v).some((k) => k !== "question")) return "invalid"
  if (typeof v.question !== "string" || !v.question.trim()) return "invalid"
  const question = plainMasks(v.question.trim())
  return byteLength(question) > MAX_DOCS_QUESTION_BYTES ? "too_large" : { question }
}

/**
 * A question about the docs page, to the same analyst and under the same rate limit as
 * /api/analyst/ask. The docs excerpts are picked here, and no session or file is named, so
 * gideon adds no captured data.
 */
export async function POST(req: Request) {
  const text = await admitAsk(req)
  if (typeof text !== "string") return text
  const ask = parseQuestion(text)
  if (typeof ask === "string") return askFailure(ask)
  const result = await askAnalyst({ question: docsPrompt(ask.question) }, { signal: req.signal })
  if (!result.ok) return askFailure(result.code, result.retryAfterMs)
  const answer: AskAnswer = { ...result.answer, ...clipAnswer(result.answer.answer) }
  return NextResponse.json(answer, { headers: NO_STORE })
}
