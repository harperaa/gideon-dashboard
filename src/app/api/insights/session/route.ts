import { NextRequest, NextResponse } from "next/server"
import { sessionDetail } from "@/lib/server/insights"
import { normalizeQuery } from "@/lib/search"

/** All events of one session (SSH, TELNET, TCP, FTP), oldest first (only those matching `q`, if given). */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id")?.trim()
  if (!id || id.length > 128) return NextResponse.json({ error: "id required" }, { status: 400 })
  try {
    const detail = await sessionDetail(id, normalizeQuery(req.nextUrl.searchParams.get("q")))
    if (!detail) return NextResponse.json({ error: "not found" }, { status: 404 })
    return NextResponse.json(detail)
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 })
  }
}
