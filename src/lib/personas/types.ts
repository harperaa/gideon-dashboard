/** What the picker shows of a built-in persona. */
export interface PersonaInfo {
  id: string
  company: string
  domain: string
  description: string
  os: string
  hostname: string
  fqdn: string
  versions: Record<"ssh" | "http" | "ftp" | "telnet" | "mysql" | "postgresql" | "redis" | "mssql", string>
}

/** `core.persona` in gideon.yaml, and the personas to choose from. */
export interface PersonaState {
  /** The selected persona; empty for none. Not a built-in one if gideon has its own files. */
  name: string
  /** The values that `core.persona.overrides` replaces, such as "versions.http". */
  overrides: string[]
  /** gideon's env file sets GIDEON_PERSONA_NAME, which wins over gideon.yaml. */
  env: boolean
  personas: PersonaInfo[]
}

// As in gideon (internal/persona/render.go): also finds misspelled variables.
const REFERENCE = /\{\{(?:[^{}]*[^\w)\]{}])?\.persona\b|\{\{-?\s*persona\./i

/** Whether any text of a service has a persona variable. Without a persona, gideon then does not start. */
export function usesPersona(value: unknown): boolean {
  if (typeof value === "string") return REFERENCE.test(value)
  return !!value && typeof value === "object" && Object.values(value).some(usesPersona)
}
