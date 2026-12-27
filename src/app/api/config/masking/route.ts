import { LISTS, PurgeFileError } from "@/lib/purge/core"
import { readLists, saveLists, type ListView } from "@/lib/server/always-mask"
import { fail, guardWrite, limiter } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { maskTree, StaleMask, unmaskTree } from "@/lib/server/mask"
import { describeFileError } from "@/lib/server/purge"
import { connection, NextResponse } from "@/lib/server/response"

const NO_STORE = { headers: { "Cache-Control": "no-store" } }
const allow = limiter(10)

/**
 * The values that are masked everywhere (lib/server/always-mask), edited on the core config
 * page. Behind the proxy's Basic auth. Responses are never cached.
 *   GET  -> { configured, reason, defaults, others, lists }, with every entry masked
 *   GET ?counts=1 -> the same with { counts } in place of the lists
 *   PUT  { ips, maskOnlyIps, hostnames, usernames } -> as GET; all four are required, validated, written atomically
 */
export async function GET(req: Request) {
  await connection()
  const view = readLists()
  if (new URL(req.url).searchParams.get("counts") !== "1") return NextResponse.json(answer(view), NO_STORE)
  const { lists, ...rest } = answer(view)
  return NextResponse.json({ ...rest, counts: Object.fromEntries(LISTS.map((k) => [k, lists[k].length])) }, NO_STORE)
}

const answer = ({ lists, others, defaults, problem }: ListView) => ({
  configured: true,
  reason: problem instanceof PurgeFileError ? describeFileError(problem) : null,
  defaults,
  others,
  lists: maskTree(lists, ([list]) => (list === "ips" || list === "maskOnlyIps" ? "text" : list === "hostnames" ? "address" : "user")),
})

export async function PUT(req: Request) {
  const refused = guardWrite(req, allow)
  if (refused) return refused
  const body = await req.json().catch(() => undefined)
  // A list that was left out is not an empty one: that would stop masking it.
  if (!LISTS.every((k) => Array.isArray(body?.[k]))) return fail(st("请求无效"), 400)
  try {
    return NextResponse.json(answer(saveLists(unmaskTree(body))), NO_STORE)
  } catch (e) {
    if (e instanceof StaleMask) return fail(e.message, 400)
    if (e instanceof PurgeFileError) return fail(describeFileError(e), 400)
    console.error("masking lists save:", (e as NodeJS.ErrnoException).code ?? "error")
    return fail(st("保存失败"), 500)
  }
}
