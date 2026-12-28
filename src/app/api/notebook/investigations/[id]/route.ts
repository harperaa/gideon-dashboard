import { NO_STORE, notebookFailure } from "@/lib/server/notebook/http"
import { investigationOf } from "@/lib/server/notebook/ops"
import { shownNotebook } from "@/lib/server/notebook/store"
import { NextResponse } from "@/lib/server/response"

/** One investigation with its items, comments, entries and highlights. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    return NextResponse.json(investigationOf(await shownNotebook({ investigation: id }), id), { headers: NO_STORE })
  } catch (e) {
    return notebookFailure(e)
  }
}
