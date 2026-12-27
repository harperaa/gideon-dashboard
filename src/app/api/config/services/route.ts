import { connection, NextRequest, NextResponse } from "@/lib/server/response"
import { listServicesRedacted, writeService } from "@/lib/server/config"
import { guardOrigin } from "@/lib/server/guard"
import { errorText, maskValue } from "@/lib/server/mask"
import { SERVICES_DIR } from "@/lib/server/paths"
import { maskService, unmaskService } from "@/lib/server/service-view"

export async function GET() {
  await connection() // always read the files at request time
  return NextResponse.json({ dir: maskValue(SERVICES_DIR, "path"), services: (await listServicesRedacted()).map(maskService) })
}

export async function POST(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const used = new Map<string, string>()
  try {
    const { file, config, raw } = await req.json()
    await writeService(file, unmaskService({ config, raw }, used), { create: true })
    return NextResponse.json({ ok: true, file })
  } catch (e) {
    return NextResponse.json({ error: errorText(e, used) }, { status: 400 })
  }
}
