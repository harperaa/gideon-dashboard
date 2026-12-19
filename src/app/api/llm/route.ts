import { connection, NextResponse } from "next/server"
import { fail, guardWrite } from "@/lib/server/guard"
import { getLlm, saveLlm } from "@/lib/server/llm"
import { llmWriteLimit } from "@/lib/server/llm-limits"

const NO_STORE = { "Cache-Control": "no-store" }

/**
 * LLM settings (behind the proxy's Basic auth; keys are never returned).
 *   GET -> LlmResponse: profiles (key set / last-4 hint only), globals, services
 *   PUT { global: { rateLimit…, excluded } } -> saves the globals and syncs services
 */
export async function GET() {
  await connection()
  return NextResponse.json(await getLlm(), { headers: NO_STORE })
}

export async function PUT(req: Request) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  try {
    const result = await saveLlm(await req.json())
    return NextResponse.json({ ...(await getLlm()), ...result }, { headers: NO_STORE })
  } catch (e) {
    return fail((e as Error).message, 400)
  }
}
