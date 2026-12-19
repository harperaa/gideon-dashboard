import { connection, NextRequest, NextResponse } from "next/server"
import { readCore, writeCore } from "@/lib/server/config"
import { guardOrigin } from "@/lib/server/guard"

export async function GET() {
  await connection() // always read the files at request time
  return NextResponse.json(await readCore())
}

export async function PUT(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    await writeCore(await req.json())
    return NextResponse.json(await readCore())
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }
}
