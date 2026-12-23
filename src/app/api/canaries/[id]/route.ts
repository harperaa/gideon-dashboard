import { canaryFailure, canaryJson, getCanary, guardCanary, handleRevoke } from "@/lib/server/canary"

type Ctx = { params: Promise<{ id: string }> }

/** One canary's metadata, never its value. */
export async function GET(req: Request, { params }: Ctx) {
  const refused = guardCanary(req, false)
  if (refused) return refused
  const r = await getCanary((await params).id, { signal: req.signal })
  return r.ok ? canaryJson(r.data) : canaryFailure(r.code, r.retryAfterMs)
}

/** Revokes a canary, for good. Its uses are still recognized. */
export async function DELETE(req: Request, { params }: Ctx) {
  return handleRevoke(req, (await params).id)
}
