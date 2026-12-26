// Builds the question the docs chat sends to gideon's analyst: fixed instructions, the
// parts of the docs that share words with the question, and the question itself. Everything
// but the question comes from this repository.
import { byteLength, MAX_QUESTION_BYTES } from "@/lib/analyst"
import { translator, type Lang } from "@/lib/i18n"
import { GLOSSARY } from "./glossary"
import { CONCEPTS, HOWTOS } from "./guide"
import type { Text } from "./types"

/** Comes before the operator's own words. */
export const QUESTION_MARK = "\n\nOperator question:\n"
const INSTRUCTIONS =
  "You help an operator use a honeypot dashboard. Answer from the documentation excerpts below plus general security knowledge. " +
  "When the excerpts don't cover something about the dashboard, say so instead of guessing. " +
  "No session or file is attached: never claim to have seen captured data. " +
  "Plain text only, no markdown and no links. At most 150 words, in the language of the question.\n\nDocumentation excerpts:"
const NO_MATCH = "\n(none of the documentation matches this question)"
const MAX_EXCERPTS = 8

/**
 * gideon has no per-request limit for the length of an answer, only its configured
 * maxResponseTokens. This is about 600 tokens of English.
 */
export const MAX_ANSWER_CHARS = 2400

export function clipAnswer(answer: string): { answer: string; clipped?: true } {
  const chars = [...answer]
  return chars.length > MAX_ANSWER_CHARS ? { answer: `${chars.slice(0, MAX_ANSWER_CHARS).join("").trimEnd()}…`, clipped: true } : { answer }
}

interface Excerpt {
  /** What it is called, in lower case and both languages: a match here counts most. */
  names: string[]
  /** Labels and other words for it. */
  also: string
  body: string
  text: Record<Lang, string>
}

const lower = (t: Text) => t.map((s) => s.toLowerCase())
const en = translator("en")
const EXCERPTS: readonly Excerpt[] = [
  ...GLOSSARY.map((e): Excerpt => ({
    names: [...lower(e.term), e.id.replaceAll("-", " ")],
    also: [...e.labels, ...e.labels.map((l) => en(l)), e.also ?? ""].join(" ").toLowerCase(),
    body: [...e.def, ...e.why].join(" ").toLowerCase(),
    text: { zh: `${e.term[0]}: ${e.def[0]}${e.why[0]}`, en: `${e.term[1]}: ${e.def[1]} ${e.why[1]}` },
  })),
  ...CONCEPTS.map((c): Excerpt => ({
    names: lower(c.title), also: "", body: c.body.flat().join(" ").toLowerCase(),
    text: { zh: `${c.title[0]}: ${c.body.map((b) => b[0]).join("")}`, en: `${c.title[1]}: ${c.body.map((b) => b[1]).join(" ")}` },
  })),
  ...HOWTOS.map((h): Excerpt => ({
    names: lower(h.title), also: "", body: h.steps.flatMap((s) => s.text).join(" ").toLowerCase(),
    text: { zh: `${h.title[0]}: ${h.steps.map((s) => s.text[0]).join("")}`, en: `${h.title[1]}: ${h.steps.map((s) => s.text[1]).join(" ")}` },
  })),
]

const STOP = new Set(
  ("a about an and are as at be by can could do does for from had has have how i if in is it its me mean means my no not of on or should so tell than that the their then there " +
    "these they this to use used was what when where which who why will with would you your").split(" "),
)
const CJK = /[\u3400-\u9fff]/

/** The words of a question to look for. Chinese has no spaces: pairs of characters. */
export function keywords(question: string): string[] {
  const s = question.toLowerCase()
  const words = (s.match(/[a-z0-9][a-z0-9&-]*/g) ?? []).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => (w.length > 3 ? w.replace(/(?<!s)s$/, "") : w))
  const pairs = (s.match(/[\u3400-\u9fff]{2,}/g) ?? []).flatMap((run) => Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2)))
  return [...new Set([...words, ...pairs])]
}

/** Whether `word` starts a word of `text` ("byte" finds "bytes", not "megabyte"). */
function has(text: string, word: string) {
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) if (i === 0 || CJK.test(word) || !/[a-z0-9]/.test(text[i - 1])) return true
  return false
}

function score(x: Excerpt, words: string[], question: string): number {
  let n = x.names.some((name) => name.length > 1 && has(question, name)) ? 12 : 0
  for (const w of words) {
    if (x.names.some((name) => has(name, w))) n += 6
    else if (has(x.also, w)) n += 3
    else if (has(x.body, w)) n += 1
  }
  return n
}

/** The whole question for gideon, at most MAX_QUESTION_BYTES for a question within MAX_DOCS_QUESTION_BYTES. */
export function docsPrompt(question: string): string {
  const lang: Lang = CJK.test(question) ? "zh" : "en"
  const words = keywords(question)
  const q = question.toLowerCase()
  const found = EXCERPTS.map((x) => ({ x, n: score(x, words, q) }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n)
  let room = MAX_QUESTION_BYTES - byteLength(INSTRUCTIONS + QUESTION_MARK + question)
  const picked: string[] = []
  for (const { x } of found) {
    const line = `\n- ${x.text[lang]}`
    const size = byteLength(line)
    if (size > room) continue
    picked.push(line)
    room -= size
    if (picked.length === MAX_EXCERPTS) break
  }
  return INSTRUCTIONS + (picked.join("") || NO_MATCH) + QUESTION_MARK + question
}
