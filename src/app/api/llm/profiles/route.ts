import { NextResponse } from "next/server"
import { fail, guardWrite } from "@/lib/server/guard"
import { createProfile, getLlm } from "@/lib/server/llm"
import { llmWriteLimit } from "@/lib/server/llm-limits"

/** POST { name, provider, model, host, apiKey? } -> creates a profile (not activated). */
export async function POST(req: Request) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  try {
    const result = await createProfile(await req.json())
    return NextResponse.json({ ...(await getLlm()), ...result }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return fail((e as Error).message, 400)
  }
}
