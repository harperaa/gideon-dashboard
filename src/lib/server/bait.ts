import fs from "node:fs/promises"
import path from "node:path"
import { BAIT_TEMPLATES } from "@/lib/bait"
import { baitRefs, type BaitState } from "@/lib/bait/types"
import { getSetting } from "@/lib/core-fields"
import { secretStatus } from "@/lib/secrets"
import type { ServiceConfig } from "@/lib/types"
import { readCore } from "./config"
import { envKeysDefined } from "./env-file"
import { st } from "./lang"
import { gideonEnv, GIDEON_ROOT } from "./paths"

const SUFFIX = ".tmpl"
/** As in gideon (internal/bait/templates.go). */
const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/
const MAX_OPERATOR = 200

type Operator = Pick<BaitState, "operator" | "directory">

/** Names of the "<name>.tmpl" files in the operator's directory. Nothing in them is read. */
async function listOperator(configured: string): Promise<Operator> {
  const dir = path.resolve(/*turbopackIgnore: true*/ GIDEON_ROOT, configured)
  try {
    const names = (await fs.readdir(dir)).filter((f) => f.endsWith(SUFFIX) && NAME.test(f.slice(0, -SUFFIX.length)))
    const files = await Promise.all(
      names.slice(0, MAX_OPERATOR).map(async (f) => {
        const stat = await fs.stat(path.join(/*turbopackIgnore: true*/ dir, f)).catch(() => null)
        return stat?.isFile() ? f.slice(0, -SUFFIX.length) : ""
      }),
    )
    return { operator: files.filter((name) => name && !BAIT_TEMPLATES.has(name)).sort(), directory: "ok" }
  } catch {
    return { operator: [], directory: "unreadable" }
  }
}

export async function readBait(): Promise<BaitState> {
  const [{ config }, env] = await Promise.all([readCore(), envKeysDefined(["GIDEON_BAIT_SEED", "GIDEON_BAIT_TEMPLATES_DIRECTORY"])])
  const seed = secretStatus(getSetting(config, "core.bait.seed"))
  const own = gideonEnv("BAIT_TEMPLATES_DIRECTORY")
  const directory = own || String(getSetting(config, "core.bait.templatesDirectory") ?? "").trim()
  // gideon's environment wins over gideon.yaml.
  const listed: Operator =
    !own && env?.GIDEON_BAIT_TEMPLATES_DIRECTORY
      ? { operator: [], directory: "env" }
      : directory ? await listOperator(directory) : { operator: [], directory: "none" }
  return {
    templates: [...BAIT_TEMPLATES.values()],
    ...listed,
    seed: seed.set && seed.source === "literal" ? true : (env?.GIDEON_BAIT_SEED ?? null),
  }
}

/**
 * Refuses templates gideon would not start with: used where they are not allowed, or
 * unknown. An unknown one that the file on disk already uses is kept, because the
 * dashboard may not see every directory gideon does.
 */
export async function checkBait(config: ServiceConfig, disk: ServiceConfig | null) {
  const refs = baitRefs(config, st)
  const bad = refs.find((r) => r.error)
  if (bad) throw new Error(`${bad.at} bait: ${bad.error}`)
  const known = new Set<unknown>([...BAIT_TEMPLATES.keys(), ...baitRefs(disk).map((r) => r.bait)])
  const unknown = refs.filter((r) => !known.has(r.bait))
  if (!unknown.length) return
  const { operator } = await readBait()
  const missing = unknown.find((r) => !operator.includes(r.bait as string))
  if (!missing) return
  const error = st("未知的诱饵模板 {name}", { name: String(missing.bait).slice(0, 80) })
  throw new Error(`${missing.at} bait: ${error}`)
}
