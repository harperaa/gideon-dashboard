import { NextResponse } from "@/lib/server/response"
import { fail, guardWrite } from "@/lib/server/guard"
import { activateProfile } from "@/lib/server/llm"
import { llmWriteLimit } from "@/lib/server/llm-limits"
import { llmView } from "@/lib/server/llm-view"
import { errorText } from "@/lib/server/mask"

type Ctx = { params: Promise<{ id: string }> }

/** POST {} -> makes the profile active and syncs every following service. Restart applies it. */
export async function POST(req: Request, { params }: Ctx) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  try {
    const result = await activateProfile((await params).id)
    return NextResponse.json({ ...(await llmView()), ...result }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return fail(errorText(e), 400)
  }
}
