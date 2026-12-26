// IDs of MITRE ATT&CK (T1059.004, TA0002) and MITRE ATLAS (AML.T0051.000, AML.TA0005).
//
// Technique IDs come from a language model that read attacker input, and from URLs, so they
// are checked against these patterns before anything is looked up. This file has no data and
// can go in any bundle; the names are in ./catalogue, which is large and loaded on demand.

const TECHNIQUE = /^(?:AML\.)?T\d{4}(?:\.\d{3})?$/
const TACTIC = /^(?:AML\.)?TA\d{4}$/
/** Technique IDs within a text, not as part of a longer word or number. */
const IN_TEXT = /(?<![\w.-])(?:AML\.)?T\d{4}(?:\.\d{3})?(?![\w-]|\.\d)/g

export type Framework = "attack" | "atlas"

export const isTechniqueId = (v: unknown): v is string => typeof v === "string" && TECHNIQUE.test(v)
export const isTacticId = (v: unknown): v is string => typeof v === "string" && TACTIC.test(v)
export const frameworkOf = (id: string): Framework => (id.startsWith("AML.") ? "atlas" : "attack")

/** T1059.004 -> T1059; null for a technique that is not a sub-technique. */
export function parentOf(id: string): string | null {
  const dot = id.lastIndexOf(".")
  return dot > 0 && id.length - dot === 4 ? id.slice(0, dot) : null
}

/** A technique, and its parent when it has one: choosing T1059 finds T1059.004 too. */
export const withParent = (id: string): string[] => {
  const parent = parentOf(id)
  return parent ? [id, parent] : [id]
}

/** More than anyone chooses by hand; bounds what a made-up URL can ask for. */
export const MAX_CHOSEN = 50

/** A comma-separated URL parameter: the valid IDs in it, each once; undefined when there are none. */
export function parseIds(value: string | null, valid: (v: unknown) => v is string): string[] | undefined {
  if (!value) return undefined
  const ids = [...new Set(value.slice(0, 2000).split(",").filter(valid))].slice(0, MAX_CHOSEN)
  return ids.length ? ids : undefined
}

/** A text cut at the technique IDs in it. */
export function splitTechniques(text: string): { text: string; id: boolean }[] {
  const out: { text: string; id: boolean }[] = []
  let last = 0
  for (const m of text.matchAll(IN_TEXT)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), id: false })
    out.push({ text: m[0], id: true })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last), id: false })
  return out
}
