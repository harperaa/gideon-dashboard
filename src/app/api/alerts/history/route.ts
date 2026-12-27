import { filterHistory } from "@/lib/search"
import { readHistory } from "@/lib/server/alerts/store"
import { queryOf } from "@/lib/server/always-mask"
import { connection, NextRequest, NextResponse } from "@/lib/server/response"

/** Fired alerts, newest first; with `q` (the global search) only the matching ones. */
export async function GET(req: NextRequest) {
  await connection()
  return NextResponse.json(filterHistory(await readHistory(), queryOf(req).get("q") ?? ""))
}
