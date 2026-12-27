// The bundled ATT&CK Enterprise and ATLAS data (see scripts/build-attack-data.mjs). About
// 350 KB: import it on the server only. The browser loads it as a chunk of its own when the
// first technique is shown, through useCatalogue in components/attack.tsx.
import data from "./attack-data.json"
import { frameworkOf, isTacticId, isTechniqueId, type Framework } from "./ids"

export interface Tactic {
  id: string
  name: string
  url: string
}

export interface Technique {
  id: string
  /** A sub-technique's own name, e.g. "Unix Shell". */
  name: string
  /** With the parent's: "Command and Scripting Interpreter: Unix Shell". */
  fullName: string
  parent: string | null
  tactics: Tactic[]
  text: string
  /** Its page on MITRE's site. From the bundled data, never made from an ID in the log. */
  url: string
}

export interface FrameworkInfo {
  key: Framework
  /** "ATT&CK" or "ATLAS". */
  label: string
  name: string
  version: string
  /** The attribution MITRE asks for. */
  notice: string
  /** In the order of the matrix. */
  tactics: Tactic[]
  techniques: Technique[]
}

const LABELS: Record<Framework, string> = { attack: "ATT&CK", atlas: "ATLAS" }

function read(key: Framework): FrameworkInfo {
  const f = data[key]
  const tactics = new Map(f.tactics.map((t) => [t.id, t]))
  const names = new Map(f.techniques.map((t) => [t.id, t.name]))
  return {
    key, label: LABELS[key], name: f.name, version: f.version, notice: f.notice, tactics: f.tactics,
    techniques: f.techniques.map((t: { id: string; name: string; tactics: string[]; text: string; url: string; parent?: string }) => ({
      id: t.id, name: t.name, fullName: t.parent ? `${names.get(t.parent)}: ${t.name}` : t.name, parent: t.parent ?? null,
      tactics: t.tactics.map((id) => tactics.get(id)!), text: t.text, url: t.url,
    })),
  }
}

export const FRAMEWORKS: Record<Framework, FrameworkInfo> = { attack: read("attack"), atlas: read("atlas") }

const TECHNIQUES = new Map(Object.values(FRAMEWORKS).flatMap((f) => f.techniques.map((t) => [t.id, t] as const)))
const TACTICS = new Map(Object.values(FRAMEWORKS).flatMap((f) => f.tactics.map((t) => [t.id, t] as const)))

/** Technique IDs MITRE revoked, and the current one in place of each (ATLAS has no such list). */
const REVOKED = new Map(data.attack.revoked.map((r) => [r.id, r.by]))

/**
 * Null for anything that is not an ID, or not in the bundled versions. For a revoked ID, the
 * technique that replaced it: its `id` is then another than the one asked for.
 */
export const findTechnique = (id: unknown): Technique | null => (isTechniqueId(id) ? (TECHNIQUES.get(REVOKED.get(id) ?? id) ?? null) : null)
export const findTactic = (id: unknown): Tactic | null => (isTacticId(id) ? (TACTICS.get(id) ?? null) : null)
export const infoFor = (id: string): FrameworkInfo => FRAMEWORKS[frameworkOf(id)]

/** Tactics in matrix order, ATT&CK before ATLAS; unknown ones last. */
const ORDER = new Map([...TACTICS.keys()].map((id, i) => [id, i]))
export const tacticOrder = (id: string) => ORDER.get(id) ?? ORDER.size
