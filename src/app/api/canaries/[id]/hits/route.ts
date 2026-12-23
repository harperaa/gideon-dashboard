import { MAX_HITS } from "@/lib/canary"
import { canaryFailure, canaryHits, canaryJson, guardCanary } from "@/lib/server/canary"

/** The latest uses of a canary, newest first (`limit`: 1 to 100, the default). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = guardCanary(req, false)
  if (refused) return refused
  const limit = new URL(req.url).searchParams.get("limit") ?? String(MAX_HITS)
  if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > MAX_HITS) return canaryFailure("invalid")
  const r = await canaryHits((await params).id, Number(limit), { signal: req.signal })
  return r.ok ? canaryJson({ hits: r.data }) : canaryFailure(r.code, r.retryAfterMs)
}
