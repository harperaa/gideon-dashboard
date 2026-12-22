import { connection, NextResponse } from "next/server"
import { readBait } from "@/lib/server/bait"

/** The bait templates: gideon's built-in ones, and the names of the operator's own. */
export async function GET() {
  await connection() // always read the files at request time
  try {
    return NextResponse.json(await readBait())
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
