import { NextResponse } from "next/server"
import { clientLimiter, clientOf, parseObject, readBounded } from "@/lib/server/analyst"
import { fail, guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { reveal } from "@/lib/server/mask"

/** More than any single setting, such as the body of a decoy page, needs. */
const MAX_BYTES = 2 * 1024 * 1024
const limit = clientLimiter(30, 60)

/**
 * POST { text } -> { value }: the real value of one masked field, for its eye button.
 * Behind the proxy's Basic auth. Secrets have no value here, so they can't be asked for.
 */
export async function POST(req: Request) {
  const denied = guardOrigin(req)
  if (denied) return denied
  const wait = limit(clientOf(req))
  if (wait) {
    const res = fail(st("请求过于频繁，请稍后再试"), 429)
    res.headers.set("Retry-After", String(Math.ceil(wait / 1000)))
    return res
  }
  const body = await readBounded(req.body, MAX_BYTES).catch(() => "")
  if (body === null) return fail(st("请求过大"), 413)
  const value = reveal(parseObject(body)?.text)
  if (value === null) return fail(st("无法显示此值，请重新加载页面"), 404)
  return NextResponse.json({ value }, { headers: { "Cache-Control": "no-store" } })
}
