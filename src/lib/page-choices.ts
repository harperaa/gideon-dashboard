// The parameters of a page's URL that hold a choice the dashboard offers, not something
// found in the log. A choice is never masked, even when a username is the same word.
import { SEVERITIES } from "@/lib/alerts/types"
import { ANALYSIS_SORT_TYPES } from "@/lib/analysis-list"
import { ARTIFACT_SORT_TYPES } from "@/lib/artifacts"
import { EVENT_SORT_TYPES } from "@/lib/event-sort"
import { PROTOCOL_KINDS } from "@/lib/protocols"
import { DRIVER_IDS } from "@/lib/threads/automation-report"
import { ATTACK_STAGES } from "@/lib/threads/stages"
import { ATTACKER_SORT_TYPES, SESSION_SORT_TYPES, THREAD_RANGES } from "@/lib/threads/types"

const CHOICES: Record<string, readonly string[]> = {
  range: THREAD_RANGES,
  view: ["attackers", "sessions"],
  tab: ["attack", "atlas", "ai"],
  sort: [ATTACKER_SORT_TYPES, SESSION_SORT_TYPES, EVENT_SORT_TYPES, ARTIFACT_SORT_TYPES, ANALYSIS_SORT_TYPES].flatMap((t) => Object.keys(t)),
  dir: ["asc", "desc"],
  stage: ATTACK_STAGES,
  protocol: ["all", ...PROTOCOL_KINDS],
  status: ["all", "start", "interaction", "end", "stateless"],
  severity: SEVERITIES.map((s) => s.value),
  driver: DRIVER_IDS,
  lang: ["zh", "en"],
}
const BY_NAME = new Map(Object.entries(CHOICES).map(([name, values]) => [name, new Set(values.map((v) => v.toLowerCase()))]))

/** Whether every part of a value, "a" or "a,b", is one of the choices of that parameter. */
export function isPageChoice(name: string, value: string): boolean {
  const known = BY_NAME.get(name)
  return !!known && value.split(",").every((v) => known.has(v.toLowerCase()))
}
