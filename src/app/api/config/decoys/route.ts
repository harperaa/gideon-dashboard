import { NextRequest, NextResponse } from "@/lib/server/response"
import { decoyList } from "@/lib/decoys"
import { addDecoys, UnconfirmedOverwrite } from "@/lib/server/decoys"
import { guardOrigin } from "@/lib/server/guard"
import { errorText } from "@/lib/server/mask"

/** The bundled decoy pack. */
export async function GET() {
  return NextResponse.json({ decoys: decoyList() })
}

/** Adds files of the pack as services: { files, overwrite? }. 409 names files that need confirmation. */
export async function POST(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const { files, overwrite } = await req.json()
    return NextResponse.json({ written: await addDecoys(files, overwrite) })
  } catch (e) {
    const error = errorText(e)
    if (e instanceof UnconfirmedOverwrite) return NextResponse.json({ error, existing: e.files }, { status: 409 })
    return NextResponse.json({ error }, { status: 400 })
  }
}
