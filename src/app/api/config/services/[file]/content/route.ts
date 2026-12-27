import { NextRequest, NextResponse } from "@/lib/server/response"
import { NoService, saveContent, StaleContent } from "@/lib/server/decoy-content"
import { guardOrigin } from "@/lib/server/guard"
import { errorText, unmaskTree } from "@/lib/server/mask"
import { serviceView } from "@/lib/server/service-view"

/** Saves the bait of a service: { files, base } for FTP, { responses } for HTTP. 409 when it changed on disk. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const used = new Map<string, string>()
  try {
    const { file } = await params
    await saveContent(file, unmaskTree(await req.json(), used))
    return NextResponse.json(await serviceView(file))
  } catch (e) {
    const status = e instanceof StaleContent ? 409 : e instanceof NoService ? 404 : 400
    return NextResponse.json({ error: errorText(e, used) }, { status })
  }
}
