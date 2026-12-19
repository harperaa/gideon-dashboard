import { NextResponse } from "next/server"
import { fail, guardWrite } from "@/lib/server/guard"
import { testLlm } from "@/lib/server/llm"
import { llmTestLimit } from "@/lib/server/llm-limits"

/** POST { profileId, settings?: { provider, model, host }, apiKey? } -> one test prompt. */
export async function POST(req: Request) {
  const denied = guardWrite(req, llmTestLimit)
  if (denied) return denied
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== "object") return fail("Bad request", 400)
  return NextResponse.json(await testLlm(body), { headers: { "Cache-Control": "no-store" } })
}
