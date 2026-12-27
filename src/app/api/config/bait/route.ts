import { connection, NextResponse } from "@/lib/server/response"
import { readBait } from "@/lib/server/bait"
import { errorText, maskValue } from "@/lib/server/mask"

/** The bait templates: gideon's built-in ones, and the names of the operator's own. */
export async function GET() {
  await connection() // always read the files at request time
  try {
    const bait = await readBait()
    // Masked like the `bait` settings that use them.
    return NextResponse.json({ ...bait, operator: bait.operator.map((name) => maskValue(name, "bait")) })
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 500 })
  }
}
