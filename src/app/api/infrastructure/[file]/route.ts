import { NextResponse } from "next/server"
import { InvalidSpec, NoSpec, openSpec } from "@/lib/server/infra"

/** One saved spec, for the composer. */
export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  try {
    return NextResponse.json(await openSpec((await params).file))
  } catch (e) {
    const issues = e instanceof InvalidSpec ? { issues: e.issues } : {}
    return NextResponse.json({ error: (e as Error).message, ...issues }, { status: e instanceof NoSpec ? 404 : 400 })
  }
}
