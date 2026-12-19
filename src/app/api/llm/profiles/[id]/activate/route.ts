import { NextResponse } from "next/server"
import { fail, guardWrite } from "@/lib/server/guard"
import { activateProfile, getLlm } from "@/lib/server/llm"
import { llmWriteLimit } from "@/lib/server/llm-limits"

type Ctx = { params: Promise<{ id: string }> }

/** POST {} -> makes the profile active and syncs every following service. Restart applies it. */
export async function POST(req: Request, { params }: Ctx) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  try {
    const result = await activateProfile((await params).id)
    return NextResponse.json({ ...(await getLlm()), ...result }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return fail((e as Error).message, 400)
  }
}
