import { byteLength, MAX_QUESTION_BYTES } from "@/lib/analyst"
import { plainMasks } from "@/lib/mask-ref"
import { askTarget, MAX_ASK_ITEMS, MAX_ENTRIES, type Answer } from "@/lib/notebook/types"
import { areOwnMasks, cutText, resolveTree } from "@/lib/server/always-mask"
import { askAnalyst, parseObject } from "@/lib/server/analyst"
import { admitAsk, askFailure, clipAnswer, countAsk } from "@/lib/server/ask-gate"
import { NO_STORE, notebookFailure } from "@/lib/server/notebook/http"
import { openInvestigation, saveAnswers } from "@/lib/server/notebook/ops"
import { NotebookError, readNotebook } from "@/lib/server/notebook/store"
import { NextResponse } from "@/lib/server/response"

/** Characters kept of each answer. */
const MAX_SAVED_ANSWER = 8000

/**
 * Asks gideon's analyst the operator's question once per chosen item, and saves the answers.
 *
 * What goes to gideon is the question exactly as typed and one ID. gideon marks session and
 * file data as untrusted when it looks the ID up; text of an item put into the question would
 * reach the model as the operator's own words, so none ever is.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const text = await admitAsk(req)
  if (typeof text !== "string") return text
  const { id } = await params
  const { question: q, items: keys } = resolveTree(parseObject(text)) ?? {}
  // The question is saved: not with a mask from before the key changed.
  if (typeof q !== "string" || !q.trim() || !areOwnMasks(q)) return askFailure("invalid")
  const question = q.trim()
  if (byteLength(question) > MAX_QUESTION_BYTES) return askFailure("too_large")
  if (!Array.isArray(keys) || !keys.length || keys.length > MAX_ASK_ITEMS || new Set(keys).size !== keys.length) return askFailure("invalid")

  try {
    const inv = openInvestigation(await readNotebook(), id)
    if (inv.entries.length >= MAX_ENTRIES) throw new NotebookError("too_large") // before the model is asked for nothing
    const items = keys.map((k) => {
      const item = inv.items.find((i) => i.key === k)
      if (!item) throw new NotebookError("not_found")
      return item
    })

    const answers: Answer[] = []
    let asked = 0
    // One after another: gideon answers few questions at a time.
    for (const item of items) {
      const target = askTarget(item)
      if ("unsupported" in target) {
        answers.push({ key: item.key, error: target.unsupported })
        continue
      }
      // admitAsk counted the first one.
      if (asked++ && countAsk(req)) {
        answers.push({ key: item.key, error: "rate_limited" })
        continue
      }
      const r = await askAnalyst({ question: plainMasks(question), ...target }, { signal: req.signal })
      if (!r.ok) answers.push({ key: item.key, error: r.code })
      // An empty one would be stored as a failure anyway.
      else if (!r.answer.answer.trim()) answers.push({ key: item.key, error: "model_bad_reply" })
      else answers.push({ key: item.key, provider: cutText(r.answer.provider, 100) ?? r.answer.provider, model: cutText(r.answer.model, 200) ?? r.answer.model, ...clipAnswer(r.answer.answer, MAX_SAVED_ANSWER) })
      if (req.signal.aborted) break // the page was closed; keep what there is
    }
    const saved = answers.some((a) => a.answer)
    if (saved) await saveAnswers(id, question, answers)
    return NextResponse.json({ answers, saved }, { headers: NO_STORE })
  } catch (e) {
    return notebookFailure(e)
  }
}
