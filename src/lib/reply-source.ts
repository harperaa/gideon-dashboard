// How a decoy that uses a language model came to its reply: `ReplySource`, which gideon sets
// on SSH, Telnet and TCP events.
import { clipText } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"

const REFUSAL = "refusal"

/** Anything else is shown as it is. */
export const REPLY_SOURCES: Record<string, string> = {
  static: "固定回复",
  cache: "缓存回复",
  model: "模型回复",
  fallback: "备用回复",
  [REFUSAL]: "模型拒绝回答",
}

const MAX_TEXT = 100

/** "" when gideon didn't say. */
export const replySourceOf = (e: Pick<GideonEvent, "ReplySource">): string => clipText(e.ReplySource, MAX_TEXT)
/** The model refused, and the visitor saw an error in place of that. */
export const isRefusal = (source: string) => source === REFUSAL
