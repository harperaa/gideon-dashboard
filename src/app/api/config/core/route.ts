import { connection, NextRequest, NextResponse } from "next/server"
import { readCoreRedacted, writeCore } from "@/lib/server/config"
import { guardOrigin } from "@/lib/server/guard"

// Both handlers answer with the redacted configuration: secrets never leave the host.

export async function GET() {
  await connection() // always read the files at request time
  try {
    return NextResponse.json(await readCoreRedacted())
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function PUT(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    await writeCore(await req.json())
    return NextResponse.json(await readCoreRedacted())
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }
}
