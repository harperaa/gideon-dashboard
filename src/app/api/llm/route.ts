import { connection, NextResponse } from "@/lib/server/response"
import { fail, guardWrite } from "@/lib/server/guard"
import { saveLlm } from "@/lib/server/llm"
import { llmWriteLimit } from "@/lib/server/llm-limits"
import { llmView } from "@/lib/server/llm-view"
import { errorText, unmaskTree } from "@/lib/server/mask"

const NO_STORE = { "Cache-Control": "no-store" }

/**
 * LLM settings (behind the proxy's Basic auth; keys are never returned, addresses masked).
 *   GET -> LlmResponse: profiles (only whether a key is set), globals, services
 *   PUT { global: { rateLimit…, excluded } } -> saves the globals and syncs services
 */
export async function GET() {
  await connection()
  return NextResponse.json(await llmView(), { headers: NO_STORE })
}

export async function PUT(req: Request) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  const used = new Map<string, string>()
  try {
    const result = await saveLlm(unmaskTree(await req.json(), used))
    return NextResponse.json({ ...(await llmView()), ...result }, { headers: NO_STORE })
  } catch (e) {
    return fail(errorText(e, used), 400)
  }
}
