import { connection, NextRequest, NextResponse } from "@/lib/server/response"
import type { PersonaState } from "@/lib/personas/types"
import { guardOrigin } from "@/lib/server/guard"
import { errorText, maskValue, unmaskTree } from "@/lib/server/mask"
import { readPersona, writePersona } from "@/lib/server/persona"

/** The built-in personas are the same for everyone, so they are not masked. */
async function view(): Promise<PersonaState> {
  const state = await readPersona()
  return { ...state, name: maskValue(state.name, "text"), overrides: state.overrides.map((path) => maskValue(path, "bait")) }
}

/** The selected persona and the built-in ones. */
export async function GET() {
  await connection() // always read the files at request time
  try {
    return NextResponse.json(await view())
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 500 })
  }
}

/** Selects a built-in persona: { name }, empty for none. */
export async function PUT(req: NextRequest) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const { name } = await req.json()
    await writePersona(unmaskTree(name))
    return NextResponse.json(await view())
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 400 })
  }
}
