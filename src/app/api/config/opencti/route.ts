import type { OpenctiStatus } from "@/lib/opencti"
import { fail, guardWrite, limiter } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { parseAddress } from "@/lib/server/opencti/address"
import { blocksOf, downFor,gate, isTested, removeServer, resultOf, setServer, testServer } from "@/lib/server/opencti/client"
import { forgetKnown, queueStatus, resumeKnown } from "@/lib/server/opencti/known"
import { canDeleteOf, isToken } from "@/lib/server/opencti/store"
import { connection, NextResponse } from "@/lib/server/response"
import { writing } from "@/lib/server/shutdown"

const NO_STORE = { headers: { "Cache-Control": "no-store" } }
const allow = limiter(10)

function status(): OpenctiStatus {
  const { set, problems, paused, settings } = gate()
  const { version = null, expiresAt = null, sharing = null } = settings ?? {}
  return {
    set, problems, paused: resultOf(paused, expiresAt), down: downFor(), retryAt: queueStatus().retryAt, version, tested: isTested(version), expiresAt,
    sharing: sharing && { blocks: blocksOf({ version, sharing }),canDelete: canDeleteOf(sharing) },
  }
}

/**
 * The OpenCTI server and its API token, edited on the core config page. Behind the proxy's
 * Basic auth. Both only ever go in: no answer has any part of them.
 *   GET                                  -> OpenctiStatus
 *   POST { action: "set", token, address? }  stores both; without an address, the token is for the same server -> OpenctiStatus
 *   POST { action: "remove" }            deletes them with all that was looked up, and ends every request -> OpenctiStatus
 *   POST { action: "test" }              asks the server for its version and the token's rights -> { result, status }
 */
export async function GET() {
  await connection()
  return NextResponse.json(status(), NO_STORE)
}

export async function POST(req: Request) {
  const refused = guardWrite(req, allow)
  if (refused) return refused
  const body = (await req.json().catch(() => null)) as { action?: unknown; token?: unknown; address?: unknown } | null
  try {
    switch (body?.action) {
      case "set": {
        const { token } = body
        const address = body.address === undefined ? undefined : parseAddress(body.address)
        if (address === null) return fail(st("地址无效：需要 https:// 开头的地址，不含凭据、? 和 #"), 400)
        if (!isToken(token)) return fail(st("令牌无效：需要 8 到 512 个可见的 ASCII 字符，不含空格和换行"), 400)
        const isStored = await writing(async () => {
          if (!setServer(token, address)) return false
          if (address !== undefined) forgetKnown() // it was another server's
          return true
        })
        return isStored ? NextResponse.json(status(), NO_STORE) : fail(st("请输入服务器地址"), 400)
      }
      case "remove":
        await writing(async () => {
          removeServer()
          forgetKnown()
        })
        return NextResponse.json(status(), NO_STORE)
      case "test": {
        const result = await testServer()
        if (result === "ok") resumeKnown()
        return NextResponse.json({ result, status: status() }, NO_STORE)
      }
      default:
        return fail(st("请求无效"), 400)
    }
  } catch (e) {
    console.error("opencti settings:", (e as NodeJS.ErrnoException).code ?? "error")
    return fail(st("保存失败"), 500)
  }
}
