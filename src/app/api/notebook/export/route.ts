import { isLang, translator } from "@/lib/i18n"
import { plainMasks } from "@/lib/mask-ref"
import { exportJson, exportMarkdown } from "@/lib/notebook/export"
import { maskOut } from "@/lib/server/always-mask"
import { SERVER_LANG } from "@/lib/server/lang"
import { NO_STORE, notebookFailure } from "@/lib/server/notebook/http"
import { listOf } from "@/lib/server/notebook/marks"
import { investigationOf } from "@/lib/server/notebook/ops"
import { NotebookError, shownNotebook } from "@/lib/server/notebook/store"
import { NextRequest, NextResponse } from "@/lib/server/response"

/**
 * Downloads one `investigation`, or without it the whole notebook with the bookmarks.
 * `format`: md or json. Addresses are defanged unless `raw=1`. `lang` is that of the headings.
 * What is always masked is masked here too, also with `raw=1`.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const id = sp.get("investigation")
  const format = sp.get("format") ?? "md"
  const lang = sp.get("lang")
  try {
    if (format !== "md" && format !== "json") throw new NotebookError("invalid")
    const nb = await shownNotebook(id === null ? {} : { investigation: id })
    // Masked as the pages have them, for which the positions of the marks are.
    const investigations = (id === null ? nb.investigations : [investigationOf(nb, id)]).map((inv) => maskOut(inv))
    const bookmarks = id === null ? maskOut(listOf(nb)).bookmarks : null
    const now = new Date().toISOString()
    const options = { raw: sp.get("raw") === "1", now }
    const body = format === "json" ? exportJson(investigations, bookmarks, options) : exportMarkdown(investigations, bookmarks, translator(isLang(lang) ? lang : SERVER_LANG), options)
    // Only the date and our own ID: a title could hold anything.
    const name = `${id === null ? "ir-notebook" : `investigation-${investigations[0].id.replace(/[^\w-]/g, "").slice(0, 8)}`}-${now.slice(0, 10)}.${format}`
    return new NextResponse(plainMasks(body), {
      headers: {
        ...NO_STORE,
        "Content-Type": format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}"`,
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch (e) {
    return notebookFailure(e)
  }
}
