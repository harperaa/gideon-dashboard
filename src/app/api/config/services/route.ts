import { connection, NextRequest, NextResponse } from "next/server"
import { listServicesRedacted, writeService } from "@/lib/server/config"
import { guardOrigin } from "@/lib/server/guard"
import { SERVICES_DIR } from "@/lib/server/paths"

export async function GET() {
  await connection() // always read the files at request time
  return NextResponse.json({ dir: SERVICES_DIR, services: await listServicesRedacted() })
}

export async function POST(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const { file, config, raw } = await req.json()
    await writeService(file, { config, raw }, { create: true })
    return NextResponse.json({ ok: true, file })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }
}
