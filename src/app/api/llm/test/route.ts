import { NextResponse } from "@/lib/server/response"
import { fail, guardWrite } from "@/lib/server/guard"
import { testLlm } from "@/lib/server/llm"
import { llmTestLimit } from "@/lib/server/llm-limits"
import { unmaskProfile } from "@/lib/server/llm-view"
import { errorText } from "@/lib/server/mask"

/** POST { profileId, settings?: { provider, model, host }, apiKey? } -> one test prompt. */
export async function POST(req: Request) {
  const denied = guardWrite(req, llmTestLimit)
  if (denied) return denied
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== "object") return fail("Bad request", 400)
  const used = new Map<string, string>()
  let input: Parameters<typeof testLlm>[0]
  try {
    // Before the test: the saved key is only sent to the saved address.
    input = { ...body, ...(body.settings && { settings: await unmaskProfile(body.settings, body.profileId, used) }) }
  } catch (e) {
    return NextResponse.json({ ok: false, latencyMs: 0, error: errorText(e, used) }, { headers: { "Cache-Control": "no-store" } })
  }
  const result = await testLlm(input)
  // The endpoint's answer can name its address.
  const masked = Object.fromEntries(Object.entries(result).map(([k, v]) => [k, typeof v === "string" ? errorText(v, used) : v]))
  return NextResponse.json(masked, { headers: { "Cache-Control": "no-store" } })
}
