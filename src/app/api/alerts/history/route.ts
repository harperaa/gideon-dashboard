import { connection, NextRequest, NextResponse } from "next/server"
import { readHistory } from "@/lib/server/alerts/store"
import { filterHistory } from "@/lib/search"

/** Fired alerts, newest first; with `q` (the global search) only the matching ones. */
export async function GET(req: NextRequest) {
  await connection()
  return NextResponse.json(filterHistory(await readHistory(), req.nextUrl.searchParams.get("q") ?? ""))
}
