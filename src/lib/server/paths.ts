import fs from "node:fs"
import path from "node:path"
import { st } from "./lang"

/**
 * Reads a GIDEON_<name> environment variable, falling back to the legacy
 * BEELZEBUB_<name> spelling so existing deployments keep working.
 */
export function gideonEnv(name: string): string | undefined {
  return process.env[`GIDEON_${name}`] ?? process.env[`BEELZEBUB_${name}`]
}

const root = gideonEnv("DIR") ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "gideon")

/**
 * Path of the core configuration: GIDEON_CORE_CONFIG if set, otherwise
 * configurations/gideon.yaml, or the legacy beelzebub.yaml when only that exists.
 */
export function coreConfigPath(): string {
  const override = gideonEnv("CORE_CONFIG")
  if (override) return override
  const dir = path.join(/*turbopackIgnore: true*/ root, "configurations")
  const current = path.join(/*turbopackIgnore: true*/ dir, "gideon.yaml")
  const legacy = path.join(/*turbopackIgnore: true*/ dir, "beelzebub.yaml")
  return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current
}

/** Directory holding one YAML file per honeypot service. */
export const SERVICES_DIR = gideonEnv("SERVICES_DIR") ?? path.join(/*turbopackIgnore: true*/ root, "configurations", "services")

/**
 * JSON log file written by gideon (core.logging.logsPath). When unset we
 * resolve logsPath from gideon.yaml relative to GIDEON_DIR.
 */
export const LOG_FILE_OVERRIDE = gideonEnv("LOG_FILE")
export const GIDEON_ROOT = root

export const DISABLED_SUFFIX = ".disabled"

/** Accepts only plain "<name>.yaml" file names to prevent path traversal. */
export function safeServiceFile(name: string): string {
  if (!/^[A-Za-z0-9._-]+\.yaml$/.test(name) || name.startsWith(".")) {
    throw new Error(st("非法的文件名: {name}", { name }))
  }
  return name
}
