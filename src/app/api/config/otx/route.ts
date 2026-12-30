import type { OtxStatus } from "@/lib/otx"
import { fail, guardWrite, limiter } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { gate, removeKey, setKey, testKey } from "@/lib/server/otx/client"
import { forgetCounts, queueStatus, resumeCounts } from "@/lib/server/otx/counts"
import { isKey } from "@/lib/server/otx/store"
import { brokenEntries } from "@/lib/server/owner-check"
import { connection, NextResponse } from "@/lib/server/response"
import { writing } from "@/lib/server/shutdown"

const NO_STORE = { headers: { "Cache-Control": "no-store" } }
const allow = limiter(10)

function status(): OtxStatus {
  const { set, problems, paused } = gate()
  return { set, problems, broken: brokenEntries(), paused, ...queueStatus() }
}

/**
 * The API key for AlienVault OTX, edited on the core config page. Behind the proxy's Basic
 * auth. The key only ever goes in: no answer has any part of it.
 *   GET                       -> OtxStatus
 *   POST { action: "set", key }  stores the key in place of the one before -> OtxStatus
 *   POST { action: "remove" }    deletes it with all that was looked up, and ends every request -> OtxStatus
 *   POST { action: "test" }      asks OTX who the key belongs to -> { result, status }
 */
export async function GET() {
  await connection()
  return NextResponse.json(status(), NO_STORE)
}

export async function POST(req: Request) {
  const refused = guardWrite(req, allow)
  if (refused) return refused
  const body = (await req.json().catch(() => null)) as { action?: unknown; key?: unknown } | null
  try {
    switch (body?.action) {
      case "set": {
        const { key } = body
        if (!isKey(key)) return fail(st("Key 无效：需要 8 到 256 个可见的 ASCII 字符，不含空格和换行"), 400)
        await writing(async () => {
          setKey(key)
          resumeCounts()
        })
        return NextResponse.json(status(), NO_STORE)
      }
      case "remove":
        await writing(async () => {
          removeKey()
          forgetCounts()
        })
        return NextResponse.json(status(), NO_STORE)
      case "test": {
        const result = await testKey()
        if (result === "ok") resumeCounts()
        return NextResponse.json({ result, status: status() }, NO_STORE)
      }
      default:
        return fail(st("请求无效"), 400)
    }
  } catch (e) {
    console.error("otx key:", (e as NodeJS.ErrnoException).code ?? "error")
    return fail(st("保存失败"), 500)
  }
}
