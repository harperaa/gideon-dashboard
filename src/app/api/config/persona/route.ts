import { connection, NextRequest, NextResponse } from "next/server"
import { guardOrigin } from "@/lib/server/guard"
import { readPersona, writePersona } from "@/lib/server/persona"

/** The selected persona and the built-in ones. */
export async function GET() {
  await connection() // always read the files at request time
  try {
    return NextResponse.json(await readPersona())
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

/** Selects a built-in persona: { name }, empty for none. */
export async function PUT(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const { name } = await req.json()
    await writePersona(name)
    return NextResponse.json(await readPersona())
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 })
  }
}
