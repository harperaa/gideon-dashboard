import { NextRequest, NextResponse } from "next/server"
import { readServiceRedacted } from "@/lib/server/config"
import { NoService, saveContent, StaleContent } from "@/lib/server/decoy-content"
import { guardOrigin } from "@/lib/server/guard"

/** Saves the bait of a service: { files, base } for FTP, { responses } for HTTP. 409 when it changed on disk. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const { file } = await params
    await saveContent(file, await req.json())
    return NextResponse.json(await readServiceRedacted(file))
  } catch (e) {
    const status = e instanceof StaleContent ? 409 : e instanceof NoService ? 404 : 400
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
}
