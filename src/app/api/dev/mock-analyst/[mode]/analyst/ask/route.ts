import { NextRequest, NextResponse } from "next/server"
import { byteLength, MAX_QUESTION_BYTES } from "@/lib/analyst"
import { QUESTION_MARK } from "@/lib/docs/ask"

/**
 * Local-dev stand-in for gideon's operator chat, so the proxy and its UI can be used
 * without a honeypot or a model: answers are canned. Answers only under `next dev` with
 * DASHBOARD_DEV_MOCK_ANALYST=1 (set in the gitignored .env.local); 404 otherwise,
 * including in production builds.
 *
 * Point GIDEON_ANALYST_URL at http://127.0.0.1:3000/api/dev/mock-analyst/<mode>:
 *   ok           an answer with markup, a URL and a control character in it (must show as text)
 *   limited      429 with Retry-After: 60
 *   busy         503 with Retry-After: 5
 *   unavailable  502 with a text instead of a code, as from an older gideon
 *   model_unavailable, model_timeout, model_rate_limited (with Retry-After: 30),
 *   model_empty_reply, model_reply_too_large   502 with that code
 *   analysis_unavailable   503 with that code
 *   running, old as ok here; they are about analysing a file again (see artifacts/[sha256]/reanalyze)
 * A question from the docs page (/api/docs/ask) is answered with the names of its excerpts.
 * The token must equal GIDEON_ANALYST_TOKEN (Bearer header only), else 401. A session or
 * file ID starting with "0" is "not found".
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_ANALYST === "1"
const MODEL_CODES = ["model_unavailable", "model_timeout", "model_rate_limited", "model_empty_reply", "model_reply_too_large"]
const fail = (error: string, status: number, retryAfter?: string) =>
  NextResponse.json({ error }, { status, headers: retryAfter ? { "Retry-After": retryAfter } : {} })

export async function POST(req: NextRequest, { params }: { params: Promise<{ mode: string }> }) {
  if (!enabled()) return fail("not found", 404)
  const { mode } = await params
  const token = process.env.GIDEON_ANALYST_TOKEN ?? ""
  if (!token || req.nextUrl.search || req.headers.get("authorization") !== `Bearer ${token}`) return new NextResponse("unauthorized\n", { status: 401 })
  if (mode === "limited") return fail("too many questions", 429, "60")
  if (mode === "busy") return fail("busy", 503, "5")
  if (mode === "unavailable") return fail("model unavailable", 502)
  if (MODEL_CODES.includes(mode)) return fail(mode, 502, mode === "model_rate_limited" ? "30" : undefined)
  if (mode === "analysis_unavailable") return fail(mode, 503)
  if (!["ok", "running", "old"].includes(mode)) return fail("not found", 404)
  const { question, sessionId, sha256 } = (await req.json().catch(() => ({}))) as Record<string, unknown>
  if (typeof question !== "string" || !question.trim()) return fail("question is required", 400)
  if (byteLength(question.trim()) > MAX_QUESTION_BYTES) return fail("question is too long", 400)
  // From the docs page: answer the operator's own words, and name the excerpts that came along.
  const docs = question.lastIndexOf(QUESTION_MARK)
  if (docs >= 0) {
    const names = [...question.slice(0, docs).matchAll(/^- ([^:\n]+)/gm)].map((m) => m[1])
    return NextResponse.json({
      answer:
        `Canned answer to: ${question.slice(docs + QUESTION_MARK.length)}\n\nDocs excerpts received: ${names.join(", ") || "none"}.\n` +
        `<b>This markup</b> and this byte \u0007 must show as plain text.`,
      provider: "mock",
      model: "mock-model",
    })
  }
  if (String(sessionId ?? "").startsWith("0")) return fail("session not found", 404)
  if (String(sha256 ?? "").startsWith("0")) return fail("report not found", 404)
  return NextResponse.json({
    answer:
      `Canned answer to: ${question}\n\nThe client looked around, then tried to fetch http://files.example.net/x.sh.\n` +
      `<b>This markup</b>, [this link](http://files.example.net/) and this byte \u0007 must show as plain text.`,
    provider: "mock",
    model: "mock-model",
    ...(sessionId ? { sessionId } : {}),
    ...(sha256 ? { sha256 } : {}),
  })
}
