import fs from "node:fs/promises"
import { gideonEnv } from "./paths"

/** gideon's .env (GIDEON_ENV_FILE), if the dashboard was told where it is. */
export const ENV_FILE = gideonEnv("ENV_FILE")

export function parseEnvValue(raw: string) {
  const v = raw.trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1)
  return v
}

/**
 * Which of the variables gideon's env file gives a value. Only that is returned, never
 * a value. Null when the file is not configured or not readable, so nothing is known.
 */
export async function envKeysDefined<K extends string>(names: readonly K[]): Promise<Record<K, boolean> | null> {
  if (!ENV_FILE) return null
  const text = await fs.readFile(ENV_FILE, "utf8").catch(() => null)
  if (text === null) return null
  const defined = new Map<string, boolean>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=(.*)$/.exec(line)
    if (m) defined.set(m[1], !/^\s*(#|$)/.test(m[2]) && parseEnvValue(m[2]).trim() !== "")
  }
  return Object.fromEntries(names.map((n) => [n, defined.get(n) ?? false])) as Record<K, boolean>
}
