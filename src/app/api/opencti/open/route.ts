import { fail } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { entryPage } from "@/lib/server/opencti/client"
import { connection, NextResponse, type NextRequest } from "@/lib/server/response"

/**
 * Goes to the page of an entry (`id`) at the configured OpenCTI server. Links lead here, so that
 * a page of the dashboard never has the server's address in it, not even while the mouse is over
 * a link. Only an ID in OpenCTI's own form is taken, so this leads nowhere else.
 */
export async function GET(req: NextRequest) {
  await connection()
  const page = entryPage(new URL(req.url).searchParams.get("id") ?? "")
  if (!page) return fail(st("未找到"), 404)
  return new NextResponse(null, { status: 302, headers: { Location: page, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } })
}
