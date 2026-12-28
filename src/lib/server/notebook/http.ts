// What the /api/notebook routes share.
import { NOTEBOOK_ERRORS, type NotebookErrorCode } from "@/lib/notebook/types"
import { st } from "@/lib/server/lang"
import { NextResponse } from "@/lib/server/response"
import { NotebookError } from "./store"

export const NO_STORE = { "Cache-Control": "no-store" }

const STATUS: Record<NotebookErrorCode, number> = { invalid: 400, not_found: 404, closed: 409, exists: 409, has_comments: 409, moved: 409, too_large: 413, marks_full: 413, unreadable: 500, unplaced: 500, marks_unreadable: 500 }

/** The answer for a failure. The reason of an unexpected one goes to the log only: it can name paths. */
export function notebookFailure(e: unknown) {
  const code = e instanceof NotebookError ? e.code : "unreadable"
  if (code === "unreadable") console.error(`notebook: ${(e as Error).message}`)
  return NextResponse.json({ error: st(NOTEBOOK_ERRORS[code]), code }, { status: STATUS[code], headers: NO_STORE })
}
