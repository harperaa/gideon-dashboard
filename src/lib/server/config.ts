import fs from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import type { CoreConfig, ServiceConfig, ServiceFile } from "@/lib/types"
import { serviceToYaml, stringifyOpts } from "@/lib/yaml"
import { st } from "./lang"
import { coreConfigPath, DISABLED_SUFFIX, SERVICES_DIR, safeServiceFile } from "./paths"

const DEFAULT_CORE: CoreConfig = {
  core: {
    logging: { debug: false, debugReportCaller: false, logDisableTimestamp: true, logsPath: "./logs" },
    tracings: { "rabbit-mq": { enabled: false, uri: "" } },
    prometheus: { enabled: false, path: "/metrics", port: ":2112" },
  },
}

type Obj = Record<string, unknown>
const asObj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {})

async function exists(p: string) {
  return fs.access(p).then(
    () => true,
    () => false,
  )
}

/**
 * Writes via a temp file + rename so gideon never reads a half-written file.
 * With `mode`, the temp file is created with it and chmodded (umask can't widen
 * it) before the rename, so the target never exists with looser permissions.
 */
export async function atomicWrite(file: string, content: string, mode?: number) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await fs.writeFile(tmp, content, { encoding: "utf8", mode, flag: "wx" })
    if (mode !== undefined) await fs.chmod(tmp, mode)
    await fs.rename(tmp, file)
  } catch (e) {
    await fs.unlink(tmp).catch(() => {})
    throw e
  }
}

/**
 * Fills the sections the dashboard edits with defaults. Keys the dashboard does
 * not know about (other core sections, other tracings, other top-level keys) are
 * kept as they are, taken from `input` first and then from `keep` (the file on
 * disk), so saving the form never drops settings gideon reads.
 */
export function mergeCore(input: unknown, keep: unknown = null): CoreConfig {
  const src = asObj(input)
  const base = asObj(keep)
  const c = asObj(src.core)
  const baseCore = asObj(base.core)
  const tracings = asObj(c.tracings)
  const d = DEFAULT_CORE.core
  return {
    ...base,
    ...src,
    core: {
      ...baseCore,
      ...c,
      logging: { ...d.logging, ...asObj(c.logging) },
      tracings: {
        ...asObj(baseCore.tracings),
        ...tracings,
        "rabbit-mq": { ...d.tracings["rabbit-mq"], ...asObj(tracings["rabbit-mq"]) },
      },
      prometheus: { ...d.prometheus, ...asObj(c.prometheus) },
    },
  }
}

async function readRaw(file: string) {
  return (await exists(file)) ? await fs.readFile(file, "utf8") : ""
}

export async function readCore(): Promise<{ config: CoreConfig; raw: string; path: string }> {
  const file = coreConfigPath()
  const raw = await readRaw(file)
  return { config: mergeCore(YAML.parse(raw)), raw, path: file }
}

export async function writeCore(input: { config?: CoreConfig; raw?: string }) {
  const file = coreConfigPath()
  let content = input.raw
  if (content === undefined) {
    let onDisk: unknown = null
    try {
      onDisk = YAML.parse(await readRaw(file))
    } catch {
      // An unparsable file has nothing to keep.
    }
    content = YAML.stringify(mergeCore(input.config ?? null, onDisk), stringifyOpts)
  }
  YAML.parse(content) // validate
  await atomicWrite(file, content)
}

function parseService(raw: string): { config: ServiceConfig | null; error?: string } {
  try {
    const config = YAML.parse(raw) as ServiceConfig
    if (!config || typeof config !== "object") return { config: null, error: st("空文件") }
    return { config }
  } catch (e) {
    return { config: null, error: (e as Error).message }
  }
}

export async function listServices(): Promise<ServiceFile[]> {
  if (!(await exists(SERVICES_DIR))) return []
  const entries = await fs.readdir(SERVICES_DIR)
  const out: ServiceFile[] = []
  for (const name of entries.sort()) {
    let file: string
    let enabled: boolean
    if (name.endsWith(".yaml")) {
      file = name
      enabled = true
    } else if (name.endsWith(".yaml" + DISABLED_SUFFIX)) {
      file = name.slice(0, -DISABLED_SUFFIX.length)
      enabled = false
    } else continue
    const raw = await fs.readFile(path.join(/*turbopackIgnore: true*/ SERVICES_DIR, name), "utf8")
    out.push({ file, enabled, ...parseService(raw) })
  }
  return out
}

async function locate(file: string) {
  safeServiceFile(file)
  const on = path.join(/*turbopackIgnore: true*/ SERVICES_DIR, file)
  const off = on + DISABLED_SUFFIX
  if (await exists(on)) return { path: on, enabled: true }
  if (await exists(off)) return { path: off, enabled: false }
  return null
}

export async function readService(file: string) {
  const loc = await locate(file)
  if (!loc) return null
  const raw = await fs.readFile(loc.path, "utf8")
  return { file, enabled: loc.enabled, raw, ...parseService(raw) }
}

export async function writeService(
  file: string,
  input: { config?: ServiceConfig; raw?: string },
  opts: { create?: boolean } = {},
) {
  safeServiceFile(file)
  const content = input.raw ?? serviceToYaml(input.config as ServiceConfig)
  const parsed = parseService(content)
  if (!parsed.config) throw new Error(st("YAML 无效: {error}", { error: parsed.error ?? "" }))
  if (!parsed.config.protocol || !parsed.config.address) throw new Error(st("protocol 和 address 为必填项"))

  const loc = await locate(file)
  if (opts.create && loc) throw new Error(st("{file} 已存在", { file }))
  // Services following the global LLM settings are kept in sync on every write.
  // Dynamic import: ./llm imports this module.
  const { applyGlobalLlm } = await import("./llm")
  const synced = await applyGlobalLlm(file, content)
  await atomicWrite(loc?.path ?? path.join(/*turbopackIgnore: true*/ SERVICES_DIR, file), synced)
}

export async function setServiceEnabled(file: string, enabled: boolean) {
  const loc = await locate(file)
  if (!loc) throw new Error(st("未找到服务"))
  if (loc.enabled === enabled) return
  const on = path.join(/*turbopackIgnore: true*/ SERVICES_DIR, file)
  await fs.rename(loc.path, enabled ? on : on + DISABLED_SUFFIX)
}

export async function deleteService(file: string) {
  const loc = await locate(file)
  if (!loc) throw new Error(st("未找到服务"))
  await fs.unlink(loc.path)
}
