import type { OpenctiOutcome, SharedList, ShareResult } from "@/lib/share"
import { fail, guardWrite, limiter } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import type { TokenProblem } from "@/lib/server/purge"
import { connection, NextResponse } from "@/lib/server/response"
import { LedgerError } from "@/lib/server/share/ledger"
import { openctiCheck, openctiForget, openctiList, openctiRemove, openctiRetry } from "@/lib/server/share/opencti"
import { sharedList, ShareError, shareCheck, shareForget, shareRemove, shareRetry, type ShareProblem } from "@/lib/server/share/remove"
import { shareConfirm, sharePreview, ShareTokenError, type Confirmation } from "@/lib/server/share/share"

const NO_STORE = { headers: { "Cache-Control": "no-store" } }
const allow = limiter(20)

const TOKEN_ERRORS: Record<TokenProblem, string> = {
  invalid: "预览令牌无效，请重新预览",
  expired: "预览已过期，请重新预览",
  file_changed: "没有发送任何内容：预览之后遮盖列表或仪表盘的配置已更改，请重新预览",
  used: "该预览已确认过，请重新预览",
}
const ERRORS: Record<ShareProblem, [string, number]> = {
  choice: ["请求无效", 400],
  name: ["没有发送任何内容：名称须为 5 到 64 个字符，且不能含有地址、哈希值、被遮盖的内容或遮盖列表中的值", 400],
  changed: ["没有发送任何内容：所选内容中有些已不能共享，请重新预览", 409],
  blocked: ["没有发送任何内容：安全检查未通过，请重新预览", 409],
  off: ["没有发送请求：OTX Key 未设置、被拒绝，或安全检查未通过", 409],
  rejected: ["OTX 拒绝了此 Key", 502],
  limited: ["OTX 要求稍后再试", 502],
  unavailable: ["OTX 没有响应", 502],
  invalid: ["OTX 没有接受此内容", 502],
  gone: ["此记录已不存在或已处理，请刷新", 404],
  open: ["尚不清楚 OTX 是否收到了此内容，请先在 OTX 中查找", 409],
  account: ["没有发送任何内容：OTX 没有说明此 Key 属于哪个账户，因此之后无法可靠地移除", 502],
  withdrawn: ["OTX 创建的脉冲与所选的公开设置或 TLP 标记不符，因此已被移除。在此期间可能已有人看到它", 502],
  altered: ["OTX 创建的脉冲与所选的公开设置或 TLP 标记不符，而且 OTX 尚未移除它。请在「已共享的内容」中重试移除", 502],
  masked: ["没有生成文件：遮盖列表中的值也出现在文件的固定文字中（例如 TLP 标记），遮盖会损坏文件。请选择其他标记，或更改该条目", 409],
  held: ["其中有内容已被清除，但 OTX 上可能仍有。请在共享 10 分钟之后用同一 OTX 账户的 Key 查找；确认没有之后才能删除此记录", 409],
  opencti_off: ["没有发送请求：OpenCTI 未设置、未通过测试，或安全检查未通过", 409],
  opencti_down: ["没有共享任何内容：OpenCTI 没有响应", 502],
  opencti_rights: ["没有共享任何内容：OpenCTI 的令牌或版本不满足共享的要求。请在核心配置页测试连接", 409],
  opencti_damaged: ["OpenCTI 的共享记录文件已损坏。修复之前无法共享到 OpenCTI，也无法从那里移除任何内容。", 500],
}
const textOf = (problem: ShareProblem | undefined) => problem && st(ERRORS[problem][0])

async function confirm(body: Confirmation): Promise<ShareResult | { bundle: object }> {
  const { bundle, result, problem, opencti, openctiProblem } = await shareConfirm(body)
  return bundle ? { bundle } : { result, error: textOf(problem), opencti, openctiError: textOf(openctiProblem) }
}

/** The actions on what was shared to OpenCTI. */
async function onOpencti(body: { action?: unknown; id?: unknown; n?: unknown; anyway?: unknown }): Promise<OpenctiOutcome | undefined | null> {
  try {
    switch (body.action) {
      case "forget":
        await openctiForget(body.id, body.anyway)
        return undefined
      case "remove":
        return await openctiRemove(body.id, body.n)
      case "retry":
        return await openctiRetry(body.id)
      case "check":
        return await openctiCheck(body.id)
      default:
        return null
    }
  } catch (e) {
    throw e instanceof LedgerError ? new ShareError("opencti_damaged") : e
  }
}

/**
 * Sharing indicators to AlienVault OTX and to an OpenCTI server, and taking them back. Behind the
 * proxy's Basic auth. The browser names rows and items by number and never by value.
 *   GET                                                    -> SharedList: what was shared
 *   POST { action: "preview" }                             -> SharePreview, with a token that counts once
 *   POST { action: "confirm", token, selected, choice, to: "otx" | "opencti" | "both" }  shares these rows -> ShareResult
 *   POST { action: "confirm", token, selected, choice, to: "stix" }  -> { bundle }, and sends nothing
 * About what was shared; with `service: "opencti"` for that one, where "forget" always needs `anyway`:
 *   POST { action: "remove", id, n? }                      one item of a pulse, or all of it -> { outcome }
 *   POST { action: "retry", id }                           what still has to be removed -> { outcome }
 *   POST { action: "check", id }                           whether an unclear request came through -> { outcome }
 *   POST { action: "forget", id, anyway? }                 drops the record of one that didn't. `anyway`: see shareForget
 */
export async function GET() {
  await connection()
  return NextResponse.json({ ...(await sharedList()), opencti: await openctiList() } satisfies SharedList, NO_STORE)
}

export async function POST(req: Request) {
  const refused = guardWrite(req, allow)
  if (refused) return refused
  const body = (await req.json().catch(() => null)) as ({ action?: unknown; service?: unknown; id?: unknown; n?: unknown; anyway?: unknown } & Confirmation) | null
  try {
    if (body?.service === "opencti") {
      const outcome = await onOpencti(body)
      return outcome === null ? fail(st("请求无效"), 400) : NextResponse.json({ outcome }, NO_STORE)
    }
    switch (body?.action) {
      case "preview":
        return NextResponse.json(await sharePreview(), NO_STORE)
      case "confirm":
        return NextResponse.json(await confirm(body), NO_STORE)
      case "remove":
        return NextResponse.json({ outcome: await shareRemove(body.id, body.n) }, NO_STORE)
      case "retry":
        return NextResponse.json({ outcome: await shareRetry(body.id) }, NO_STORE)
      case "check":
        return NextResponse.json({ outcome: await shareCheck(body.id) }, NO_STORE)
      case "forget":
        await shareForget(body.id, body.anyway)
        return NextResponse.json({}, NO_STORE)
      default:
        return fail(st("请求无效"), 400)
    }
  } catch (e) {
    if (e instanceof ShareTokenError) return fail(st(TOKEN_ERRORS[e.problem]), 409)
    if (e instanceof ShareError) return fail(st(ERRORS[e.problem][0]), ERRORS[e.problem][1])
    if (e instanceof LedgerError) return fail(st("共享记录文件已损坏。修复之前无法共享或移除任何内容。"), 500)
    console.error("share:", (e as NodeJS.ErrnoException).code ?? "error")
    return fail(st("请求失败"), 500)
  }
}
