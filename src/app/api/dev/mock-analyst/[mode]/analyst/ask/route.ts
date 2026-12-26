import { NextRequest, NextResponse } from "next/server"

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
 *   unavailable  502, as when the model can't be reached
 *   running, old as ok here; they are about analysing a file again (see artifacts/[sha256]/reanalyze)
 * The token must equal GIDEON_ANALYST_TOKEN (Bearer header only), else 401. A session or
 * file ID starting with "0" is "not found".
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_ANALYST === "1"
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
  if (!["ok", "running", "old"].includes(mode)) return fail("not found", 404)
  const { question, sessionId, sha256 } = (await req.json().catch(() => ({}))) as Record<string, unknown>
  if (typeof question !== "string" || !question.trim()) return fail("question is required", 400)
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
