import { NextResponse } from "@/lib/server/response"
import { fail, guardWrite } from "@/lib/server/guard"
import { createProfile } from "@/lib/server/llm"
import { llmWriteLimit } from "@/lib/server/llm-limits"
import { llmView } from "@/lib/server/llm-view"
import { errorText, unmaskTree } from "@/lib/server/mask"

/** POST { name, provider, model, host, apiKey? } -> creates a profile (not activated). */
export async function POST(req: Request) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  const used = new Map<string, string>()
  try {
    const result = await createProfile(unmaskTree(await req.json(), used))
    return NextResponse.json({ ...(await llmView()), ...result }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return fail(errorText(e, used), 400)
  }
}
