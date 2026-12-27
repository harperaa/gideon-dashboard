import { connection } from "next/server"
import { NextResponse } from "@/lib/server/response"
import { clientLimiter, clientOf } from "@/lib/server/analyst"
import { st } from "@/lib/server/lang"
import { purgeCount } from "@/lib/server/purge"

const NO_STORE = { "Cache-Control": "no-store" }
/** Each open tab asks once a minute, and at most every few seconds while events come in. */
const allow = clientLimiter(30, 90)

/** How many records "Purge own test data" would delete now, all of it selected. Numbers only; deletes nothing. */
export async function GET(req: Request) {
  await connection()
  const wait = allow(clientOf(req))
  if (wait) {
    return NextResponse.json({ error: st("请求过于频繁，请稍后再试") }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.ceil(wait / 1000)) } })
  }
  try {
    return NextResponse.json(await purgeCount(), { headers: NO_STORE })
  } catch (e) {
    console.error("purge count:", (e as NodeJS.ErrnoException).code ?? (e as Error).name)
    return NextResponse.json({ error: st("无法统计") }, { status: 500, headers: NO_STORE })
  }
}
