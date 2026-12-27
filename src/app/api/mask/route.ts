import { resolveText } from "@/lib/server/always-mask"
import { fail, guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { NextResponse } from "@/lib/server/response"

const MAX_CHARS = 4000

/**
 * POST { text } -> { text }: the text with everything masked that always is, for the search
 * box and for values in a URL. Nothing is stored. The answer is masked like any other.
 */
export async function POST(req: Request) {
  const refused = guardOrigin(req)
  if (refused) return refused
  const body = (await req.json().catch(() => null)) as { text?: unknown } | null
  if (typeof body?.text !== "string" || body.text.length > MAX_CHARS) return fail(st("请求无效"), 400)
  return NextResponse.json({ text: resolveText(body.text) }, { headers: { "Cache-Control": "no-store" } })
}
