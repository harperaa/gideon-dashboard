import { hasRef } from "@/lib/mask-ref"
import { MAX_REQUEST_BYTES, SNAPSHOT_TEXTS } from "@/lib/notebook/types"
import { normalizeQuery } from "@/lib/search"
import { areOwnMasks, queryOf, resolveTree } from "@/lib/server/always-mask"
import { clientLimiter, clientOf, parseObject, readBounded } from "@/lib/server/analyst"
import { guardOrigin } from "@/lib/server/guard"
import { st } from "@/lib/server/lang"
import { NO_STORE, notebookFailure } from "@/lib/server/notebook/http"
import { changeWith, notebookIndex, searchNotebook } from "@/lib/server/notebook/ops"
import { NotebookError } from "@/lib/server/notebook/store"
import { connection, NextRequest, NextResponse } from "@/lib/server/response"

const allow = clientLimiter(60, 180)

/**
 * The investigations without their content, the bookmarks, and which items are in which
 * investigation. With `q` only the IDs of the investigations that have it anywhere in them.
 */
export async function GET(req: NextRequest) {
  await connection()
  const q = normalizeQuery(queryOf(req).get("q"))
  try {
    return NextResponse.json(q ? { matches: await searchNotebook(q) } : await notebookIndex(), { headers: NO_STORE })
  } catch (e) {
    return notebookFailure(e)
  }
}

const TEXTS = new Set<string>(["title", "summary", "note", "body", ...SNAPSHOT_TEXTS])
/**
 * Whether no mask is left but in a text, where one stays when its value would be readable. What
 * names a record is its real value. And none from before the key changed: nobody could ever tell
 * what it stood for.
 */
const canSave = (v: unknown, field = ""): boolean =>
  typeof v === "string" ? !hasRef(v) || (TEXTS.has(field) && areOwnMasks(v))
    : typeof v !== "object" || v === null || Object.entries(v).every(([k, x]) => !hasRef(k) && canSave(x, k))

/** One change (see NotebookOp). Every write to the notebook but the analyst's answers comes through here. */
export async function POST(req: Request) {
  const refused = guardOrigin(req)
  if (refused) return refused
  const wait = allow(clientOf(req))
  if (wait) {
    return NextResponse.json({ error: st("请求过于频繁，请稍后再试") }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.ceil(wait / 1000)) } })
  }
  try {
    const text = await readBounded(req.body, MAX_REQUEST_BYTES)
    if (text === null) throw new NotebookError("too_large")
    const op = resolveTree(parseObject(text))
    if (!canSave(op)) throw new NotebookError("invalid")
    return NextResponse.json(await changeWith(op), { headers: NO_STORE })
  } catch (e) {
    return notebookFailure(e)
  }
}
