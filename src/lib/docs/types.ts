// The docs page's content is data: the page renders it, the search and the docs chat read it.

/**
 * A text in Chinese and English. The Chinese one is the i18n key, as everywhere else;
 * src/lib/i18n/en/docs.ts makes the English dictionary from these pairs.
 */
export type Text = readonly [zh: string, en: string]

/** Where the UI shows a term. */
export type PlaceId =
  | "overview" | "events" | "event" | "replay" | "profile" | "sessions" | "thread" | "attack" | "artifacts" | "analyst" | "notebook" | "rules" | "history" | "exposure" | "share"
  | "services" | "editor" | "persona" | "decoys" | "canaries" | "infra" | "llm" | "core" | "purge" | "header" | "voice" | "docs"

export type GroupId = "events" | "sessions" | "files" | "analysis" | "detonation" | "source" | "notebook" | "alerts" | "bait" | "services" | "config" | "exposure" | "dashboard"

export interface GlossaryEntry {
  /** Its anchor is #term-<id>. */
  id: string
  group: GroupId
  term: Text
  /**
   * The labels in the UI this entry explains, as written in the code: i18n keys, or the
   * English text of the few that aren't translated. A test checks that none is missing.
   */
  labels: readonly string[]
  places: readonly PlaceId[]
  /** What it is. */
  def: Text
  /** Why it matters in an analysis, with an example. */
  why: Text
  /** More words that find it. */
  also?: string
}
