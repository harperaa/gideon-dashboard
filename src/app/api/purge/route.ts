import { NextResponse } from "@/lib/server/response"
import { PurgeFileError, RunWaitingError } from "@/lib/purge/core"
import { st } from "@/lib/server/lang"
import {
  describeFileError,
  purgeConfirm,
  purgePreview,
  PurgeSelectionError,
  purgeStatus,
  PurgeTokenError,
  rateLimit,
  type TokenProblem,
} from "@/lib/server/purge"
import { HandOverError } from "@/lib/server/purge-stores"
import { isJson, isSameOrigin } from "@/lib/server/same-origin"

const TOKEN_ERRORS: Record<TokenProblem, string> = {
  invalid: "预览令牌无效，请重新预览",
  expired: "预览已过期，请重新预览",
  file_changed: "标识符文件已更改，请重新预览",
  used: "该预览已确认过，请重新预览",
}

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

/**
 * Purge own test data. POST only (other methods get 405), behind the proxy's
 * Basic auth and a same-origin check. The browser never sends identifier values:
 * the server reads them from its lists. This is the only way the dashboard deletes anything.
 *   {action:"status"}                  whether the purge is configured
 *   {action:"preview"}                 what was found, masked, with counts + a preview token
 *   {action:"confirm", previewToken, selected: [row, ...]}
 *                                      delete what these rows match, request the raw-log purge
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail(st("拒绝跨站请求"), 403)
  if (!isJson(req)) return fail(st("请求必须是 JSON"), 415)
  const body = (await req.json().catch(() => null)) as { action?: unknown; previewToken?: unknown; selected?: unknown } | null
  const action = body?.action

  if (action === "status") return NextResponse.json(await purgeStatus())
  if (action !== "preview" && action !== "confirm") return fail(st("未知操作"), 400)
  if (!rateLimit()) return fail(st("请求过于频繁，请稍后再试"), 429)

  try {
    if (action === "preview") return NextResponse.json(await purgePreview())
    return NextResponse.json(await purgeConfirm(body?.previewToken, body?.selected))
  } catch (e) {
    if (e instanceof RunWaitingError) return fail(st("未删除任何内容：上一次确认仍在等待宿主机清除日志。完成后或一小时后可再次确认。"), 409)
    if (e instanceof HandOverError) return fail(st("未删除任何内容：无法在 GIDEON_PURGE_FILE 所在目录读写 purge-run.json"), 500)
    if (e instanceof PurgeSelectionError) return fail(st("请至少选择一项"), 400)
    if (e instanceof PurgeFileError) return fail(describeFileError(e), 400)
    if (e instanceof PurgeTokenError) return fail(st(TOKEN_ERRORS[e.problem]), 409)
    console.error("purge:", (e as Error).message)
    return fail(st("清除失败"), 500)
  }
}
