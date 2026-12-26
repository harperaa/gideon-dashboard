import { NextResponse } from "next/server"
import { isSha256, REANALYZE_ERRORS } from "@/lib/analyst"
import { st } from "@/lib/server/lang"
import { storedStatic } from "@/lib/server/static-report"
import type { StoredStatic } from "@/lib/static-analysis"

const NO_STORE = { "Cache-Control": "no-store" }

/** The stored static analysis of a file, checked and capped; null when gideon has none. */
export async function GET(req: Request, { params }: { params: Promise<{ sha256: string }> }) {
  const { sha256 } = await params
  if (!isSha256(sha256)) return NextResponse.json({ error: st(REANALYZE_ERRORS.invalid) }, { status: 400, headers: NO_STORE })
  const body: StoredStatic = { static: await storedStatic(sha256, req.signal) }
  return NextResponse.json(body, { headers: NO_STORE })
}
