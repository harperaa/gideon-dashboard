import fs from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import type { CoreConfig, ServiceConfig, ServiceFile } from "@/lib/types"
import { serviceToYaml, stringifyOpts } from "@/lib/yaml"
import { describeSecrets, redactCore, restoreSecrets } from "./core-secrets"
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

/** Parses the file on disk. YAML errors quote the source, so they are not passed on. */
function parseDisk(raw: string): YAML.Document {
  const doc = YAML.parseDocument(raw)
  if (doc.errors.length || (doc.contents && !YAML.isMap(doc.contents) && doc.toJS() !== null)) {
    throw new Error(st("服务器上的 gideon.yaml 不是有效的 YAML，请先在服务器上修复"))
  }
  return doc
}

/** The real configuration, for server code only: it can contain secrets. */
export async function readCore(): Promise<{ config: CoreConfig }> {
  return { config: mergeCore(parseDisk(await readRaw(coreConfigPath())).toJS()) }
}

/**
 * The configuration for the browser: `config` has a SecretStatus in place of each
 * secret, `raw` a placeholder in place of each literal one.
 */
export async function readCoreRedacted(): Promise<{ config: CoreConfig; raw: string; path: string }> {
  const file = coreConfigPath()
  const raw = await readRaw(file)
  const safe = redactCore(parseDisk(raw), raw)
  return { config: describeSecrets(mergeCore(safe.value)) as CoreConfig, raw: safe.raw, path: file }
}

/**
 * Saves the form (`config`) or the YAML text (`raw`). Secrets can't be edited from
 * the browser: both kinds of save always keep the on-disk value of every secret,
 * whatever was submitted for it (see restoreSecrets). An unparsable file on disk is
 * not overwritten, because its secrets could not be kept.
 */
export async function writeCore(input: { config?: CoreConfig; raw?: string }) {
  const file = coreConfigPath()
  const disk = parseDisk(await readRaw(file))
  let content: string
  if (typeof input.raw === "string") {
    const doc = YAML.parseDocument(input.raw)
    if (doc.errors.length) throw doc.errors[0]
    if (doc.contents && !YAML.isMap(doc.contents) && doc.toJS() !== null) throw new Error(st("YAML 顶层必须是对象"))
    content = restoreSecrets(doc, disk) ? doc.toString(stringifyOpts) : input.raw
  } else {
    const plain = (v: unknown) => new YAML.Document(v, { aliasDuplicateObjects: false }) as YAML.Document
    const onDisk = disk.toJS()
    const doc = plain(mergeCore(input.config ?? null, onDisk))
    restoreSecrets(doc, plain(onDisk))
    content = doc.toString(stringifyOpts)
  }
  parseDisk(content) // validate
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
