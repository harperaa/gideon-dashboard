import { NextResponse } from "next/server"
import { fail, guardWrite } from "@/lib/server/guard"
import { deleteProfile, getLlm, updateProfile } from "@/lib/server/llm"
import { llmWriteLimit } from "@/lib/server/llm-limits"

type Ctx = { params: Promise<{ id: string }> }
const NO_STORE = { "Cache-Control": "no-store" }

/** PUT { name, provider, model, host, apiKey? } -> updates a profile; the active one is synced into services. */
export async function PUT(req: Request, { params }: Ctx) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  try {
    const result = await updateProfile((await params).id, await req.json())
    return NextResponse.json({ ...(await getLlm()), ...result }, { headers: NO_STORE })
  } catch (e) {
    return fail((e as Error).message, 400)
  }
}

/** DELETE (JSON content type required) -> removes an inactive profile and its .env key line. */
export async function DELETE(req: Request, { params }: Ctx) {
  const denied = guardWrite(req, llmWriteLimit)
  if (denied) return denied
  try {
    const result = await deleteProfile((await params).id)
    return NextResponse.json({ ...(await getLlm()), ...result }, { headers: NO_STORE })
  } catch (e) {
    return fail((e as Error).message, 400)
  }
}
