import { translator } from "@/lib/i18n"
import { GLOSSARY } from "./glossary"
import type { GlossaryEntry } from "./types"

const en = translator("en")
/** Each entry's names (term, id, labels) and all its text, in both languages. */
const INDEX = GLOSSARY.map((entry) => {
  const names = [...entry.term, entry.id, ...entry.labels, ...entry.labels.map((l) => en(l)), entry.also ?? ""].join("\n").toLowerCase()
  return { entry, names, all: [names, ...entry.def, ...entry.why].join("\n").toLowerCase() }
})

/**
 * The entries with every word of the query, in either language and in the page's order.
 * When some have all of them in their names, only those: "port" isn't every text that
 * mentions a port.
 */
export function searchGlossary(query: string): GlossaryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const having = (key: "names" | "all") => INDEX.filter((x) => words.every((w) => x[key].includes(w))).map((x) => x.entry)
  const named = having("names")
  return named.length ? named : having("all")
}
