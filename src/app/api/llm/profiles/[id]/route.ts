import { NextResponse } from "@/lib/server/response"
import { fail, guardWrite } from "@/lib/server/guard"
import { deleteProfile, updateProfile } from "@/lib/server/llm"
import { llmWriteLimit } from "@/lib/server/llm-limits"
import { llmView, unmaskProfile } from "@/lib/server/llm-view"
import { errorText } from "@/lib/server/mask"

type Ctx = { params: Promise<{ id: string }> }
const NO_STORE = { "Cache-Control": "no-store" }

/** PUT { name, provider, model, host, apiKey? } -> updates a profile; the active one is synced into services. */
export async function PUT(req: Request, { params }: Ctx) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  const used = new Map<string, string>()
  try {
    const { id } = await params
    const result = await updateProfile(id, await unmaskProfile(await req.json(), id, used))
    return NextResponse.json({ ...(await llmView()), ...result }, { headers: NO_STORE })
  } catch (e) {
    return fail(errorText(e, used), 400)
  }
}

/** DELETE (JSON content type required) -> removes an inactive profile and its .env key line. */
export async function DELETE(req: Request, { params }: Ctx) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  try {
    const result = await deleteProfile((await params).id)
    return NextResponse.json({ ...(await llmView()), ...result }, { headers: NO_STORE })
  } catch (e) {
    return fail(errorText(e), 400)
  }
}
