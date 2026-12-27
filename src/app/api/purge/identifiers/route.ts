import { connection, NextResponse } from "@/lib/server/response"
import { countIdentifiers, PurgeFileError } from "@/lib/purge/core"
import { st } from "@/lib/server/lang"
import { maskTree, StaleMask, unmaskTree } from "@/lib/server/mask"
import { describeFileError, readIdentifiersForEdit, saveIdentifiers, saveRateLimit, type IdentifiersView } from "@/lib/server/purge"
import { isJson, isSameOrigin } from "@/lib/server/same-origin"

const NO_STORE = { "Cache-Control": "no-store" }
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE })

/**
 * Purge identifiers (GIDEON_PURGE_FILE), edited on the core config page.
 * Behind the proxy's Basic auth. Responses are never cached.
 *   GET  -> { configured, reason, lists }, with every entry masked
 *   GET ?counts=1 -> { configured, reason, counts }: how many entries each list has
 *   PUT  { ips, usernames, userAgents, strings } -> as GET; validated, written atomically
 */
export async function GET(req: Request) {
  await connection()
  const { lists, ...view } = await readIdentifiersForEdit()
  if (new URL(req.url).searchParams.get("counts") === "1") return NextResponse.json({ ...view, counts: countIdentifiers(lists) }, { headers: NO_STORE })
  return NextResponse.json(masked({ ...view, lists }), { headers: NO_STORE })
}

const masked = (view: IdentifiersView): IdentifiersView => ({
  ...view,
  lists: maskTree(view.lists, ([list]) => (list === "ips" ? "text" : "user")),
})

export async function PUT(req: Request) {
  if (!isSameOrigin(req)) return fail(st("拒绝跨站请求"), 403)
  if (!isJson(req)) return fail(st("请求必须是 JSON"), 415)
  if (!saveRateLimit()) return fail(st("请求过于频繁，请稍后再试"), 429)
  const body = await req.json().catch(() => undefined)
  try {
    return NextResponse.json(masked(await saveIdentifiers(unmaskTree(body))), { headers: NO_STORE })
  } catch (e) {
    if (e instanceof StaleMask) return fail(e.message, 400)
    if (e instanceof PurgeFileError) return fail(describeFileError(e), 400)
    // fs errors name the path, never identifier values
    console.error("purge identifiers save:", (e as NodeJS.ErrnoException).code ?? "error")
    return fail(st("保存失败"), 500)
  }
}
