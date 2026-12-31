import { MAX_CANARY_BODY, parseMint } from "@/lib/canary"
import { mapStrings, plainMasks } from "@/lib/mask-ref"
import { resolveTree } from "@/lib/server/always-mask"
import { parseObject, readBounded } from "@/lib/server/analyst"
import { canaryFailure, canaryJson, guardCanary, listCanaries, mintCanary } from "@/lib/server/canary"

/** The metadata of all canaries, never a value. */
export async function GET(req: Request) {
  const refused = guardCanary(req, false)
  if (refused) return refused
  const r = await listCanaries({ signal: req.signal })
  return r.ok ? canaryJson({ canaries: r.data }) : canaryFailure(r.code, r.retryAfterMs)
}

/** Creates a canary. The only answer that has its value; it can't be asked for again. */
export async function POST(req: Request) {
  const refused = guardCanary(req, true)
  if (refused) return refused
  if (Number(req.headers.get("content-length")) > MAX_CANARY_BODY) return canaryFailure("too_large")
  const text = await readBounded(req.body, MAX_CANARY_BODY).catch(() => "")
  if (text === null) return canaryFailure("too_large")
  const mint = parseMint(mapStrings(resolveTree(parseObject(text)), plainMasks))
  if (!mint) return canaryFailure("invalid")
  const r = await mintCanary(mint)
  return r.ok ? canaryJson(r.data, 201) : canaryFailure(r.code, r.retryAfterMs)
}
