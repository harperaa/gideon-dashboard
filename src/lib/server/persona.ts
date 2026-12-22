import fs from "node:fs/promises"
import YAML from "yaml"
import { getSetting } from "@/lib/core-fields"
import { PERSONAS } from "@/lib/personas"
import type { PersonaState } from "@/lib/personas/types"
import { docToYaml } from "@/lib/yaml"
import { parseDisk, writeCore } from "./config"
import { envKeysDefined } from "./env-file"
import { st } from "./lang"
import { coreConfigPath } from "./paths"

const ENV_NAME = "GIDEON_PERSONA_NAME"

async function readDoc() {
  const raw = await fs.readFile(coreConfigPath(), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return ""
    throw e
  })
  return parseDisk(raw)
}

/** The paths of the values in a map; only names, because a value could be anything. */
function leaves(value: unknown, path: string[] = []): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return path.length ? [path.join(".")] : []
  return Object.entries(value).flatMap(([key, v]) => leaves(v, [...path, key]))
}

const selected = (doc: YAML.Document) => {
  const core = getSetting(doc.toJS(), "core")
  return {
    name: String(getSetting(core, "persona.name") ?? "").trim(),
    overrides: leaves(getSetting(core, "persona.overrides")),
  }
}

export async function readPersona(): Promise<PersonaState> {
  const [doc, env] = await Promise.all([readDoc(), envKeysDefined([ENV_NAME])])
  return { ...selected(doc), env: env?.[ENV_NAME] ?? false, personas: [...PERSONAS.values()] }
}

/**
 * Selects a built-in persona, or none with an empty name. Only `core.persona.name` is
 * edited, in the YAML text, so comments and all other settings are kept.
 */
export async function writePersona(name: unknown) {
  if (typeof name !== "string" || (name !== "" && !PERSONAS.has(name))) {
    throw new Error(st("未知的公司画像。可用的值：{values}", { values: [...PERSONAS.keys()].join(", ") }))
  }
  const doc = await readDoc()
  const current = selected(doc)
  if (current.name === name) return
  // gideon refuses to start with overrides of no persona.
  if (!name && current.overrides.length) {
    throw new Error(st("gideon.yaml 中设置了 core.persona.overrides，它需要一个画像。请先在服务器上删除这些覆盖值"))
  }
  for (const path of [["core"], ["core", "persona"]]) {
    const node = doc.getIn(path, true)
    if (YAML.isMap(node)) continue
    if (doc.getIn(path) != null) throw new Error(st("服务器上的 gideon.yaml 中 {key} 不是对象，请先在服务器上修复", { key: path.join(".") }))
    doc.setIn(path, doc.createNode({}))
  }
  doc.setIn(["core", "persona", "name"], name)
  await writeCore({ raw: docToYaml(doc) })
}
