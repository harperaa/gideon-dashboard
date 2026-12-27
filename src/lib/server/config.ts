import fs from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import { coreProblems, ENV_ONLY_KEYS, FORM_KEYS, trimLists, type EnvOnlyKey } from "@/lib/core-fields"
import type { CoreConfig, ServiceConfig, ServiceFile } from "@/lib/types"
import { ownPortError } from "@/lib/validate"
import { docToYaml, serviceToYaml, stringifyOpts } from "@/lib/yaml"
import { envKeysDefined } from "./env-file"
import { st } from "./lang"
import { coreConfigPath, DISABLED_SUFFIX, SERVICES_DIR, safeServiceFile } from "./paths"
import { CORE_SECRETS, describeSecrets, findLiteralSecret, redactYaml, restoreSecrets, SERVICE_SECRETS } from "./secrets"
import { writing } from "./shutdown"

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
export const atomicWrite = (file: string, content: string, mode?: number): Promise<void> =>
  writing(async () => {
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
  })

const isPlainObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v)

/**
 * `input` plus every key of `keep` it lacks, at any depth, in the order of `keep`. A
 * setting of the form (FORM_KEYS) that is missing next to submitted ones was cleared
 * there, so it is not brought back.
 */
function keepUnknown(input: Obj, keep: Obj, path: string[] = []): Obj {
  const out: Obj = {}
  for (const [key, kept] of Object.entries(keep)) {
    const at = [...path, key]
    if (!Object.hasOwn(input, key) || input[key] === undefined) {
      if (at[0] !== "core" || !FORM_KEYS.has(at.slice(1).join("."))) out[key] = kept
    } else {
      const value = input[key]
      // A whole section is never replaced by a single value or null.
      out[key] = isPlainObj(kept) ? keepUnknown(asObj(value), kept, at) : value
    }
  }
  for (const [key, value] of Object.entries(input)) if (!Object.hasOwn(keep, key)) out[key] = value
  return out
}

/**
 * Fills logging, Prometheus and RabbitMQ with defaults; the other sections are left
 * as they are, because gideon has its own defaults for what is missing. Keys the
 * dashboard does not know about are kept, taken from `input` first and then from
 * `keep` (the file on disk), so saving the form never drops settings gideon reads.
 */
export function mergeCore(input: unknown, keep: unknown = null): CoreConfig {
  const src = keepUnknown(asObj(input), asObj(keep))
  const c = asObj(src.core)
  const tracings = asObj(c.tracings)
  const d = DEFAULT_CORE.core
  return {
    ...src,
    core: {
      ...c,
      logging: { ...d.logging, ...asObj(c.logging) },
      tracings: {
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

/** Parses a file on disk. YAML errors quote the source, so they are not passed on. */
export function parseDisk(raw: string, file = "gideon.yaml"): YAML.Document {
  const doc = YAML.parseDocument(raw)
  if (doc.errors.length || (doc.contents && !YAML.isMap(doc.contents) && doc.toJS() !== null)) {
    throw new Error(st("服务器上的 {file} 不是有效的 YAML，请先在服务器上修复", { file }))
  }
  return doc
}

const plainDoc = (v: unknown) => new YAML.Document(v, { aliasDuplicateObjects: false }) as YAML.Document

/** The real configuration, for server code only: it can contain secrets. */
export async function readCore(): Promise<{ config: CoreConfig }> {
  return { config: mergeCore(parseDisk(await readRaw(coreConfigPath())).toJS()) }
}

/**
 * The configuration for the browser: `config` has a SecretStatus in place of each
 * secret, `raw` a placeholder in place of each literal one. `envKeys` tells which of
 * the secrets without a setting are in gideon's env file; null when that is unknown.
 */
export async function readCoreRedacted(): Promise<{
  config: CoreConfig
  raw: string
  path: string
  envKeys: Record<EnvOnlyKey, boolean> | null
}> {
  const file = coreConfigPath()
  const raw = await readRaw(file)
  const safe = redactYaml(parseDisk(raw), raw, CORE_SECRETS)
  const config = describeSecrets(mergeCore(safe.value), CORE_SECRETS) as CoreConfig
  return { config, raw: safe.raw, path: file, envKeys: await envKeysDefined(ENV_ONLY_KEYS) }
}

/**
 * The form only shows `core.persona`, which is saved on its own (see ./persona). What a
 * form that was loaded earlier has for it is dropped, so the one on disk is kept.
 */
function withoutPersona(form: unknown): unknown {
  if (!isPlainObj(form) || !isPlainObj(form.core)) return form
  const core = { ...form.core }
  delete core.persona
  return { ...form, core }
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
    content = restoreSecrets(doc, disk, CORE_SECRETS) ? doc.toString(stringifyOpts) : input.raw
  } else {
    const onDisk = disk.toJS()
    const merged = mergeCore(withoutPersona(input.config ?? null), onDisk)
    const doc = plainDoc({ ...merged, core: trimLists(merged.core) })
    restoreSecrets(doc, plainDoc(onDisk), CORE_SECRETS)
    content = doc.toString(stringifyOpts)
  }
  // Checked with the secrets back in place, so a message must not repeat a value.
  const problem = coreProblems(asObj(parseDisk(content).toJS()).core)[0]
  if (problem) throw new Error(`core.${problem.path}: ${st(problem.message, problem.vars)}`)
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

/**
 * A service file for the browser, without its secrets. A broken file is not shown at
 * all, because what is secret in it can't be told.
 */
function redactService(raw: string, file: string): { raw: string; config: ServiceConfig | null; error?: string } {
  try {
    const safe = redactYaml(parseDisk(raw, file), raw, SERVICE_SECRETS)
    if (!safe.value) return { raw: safe.raw, config: null, error: st("空文件") }
    return { raw: safe.raw, config: describeSecrets(safe.value, SERVICE_SECRETS) as ServiceConfig }
  } catch (e) {
    return { raw: "", config: null, error: (e as Error).message }
  }
}

/** All services, for server code only: the configs can contain secrets. */
export const listServices = () => readServices(parseService)

/** All services for the browser, with a SecretStatus in place of each secret. */
export const listServicesRedacted = () =>
  readServices((raw, file) => {
    const { config, error } = redactService(raw, file)
    return { config, error }
  })

async function readServices(parse: (raw: string, file: string) => Pick<ServiceFile, "config" | "error">): Promise<ServiceFile[]> {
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
    out.push({ file, enabled, ...parse(raw, file) })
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

/** One service, for server code only: it can contain secrets. */
export async function readService(file: string) {
  const loc = await locate(file)
  if (!loc) return null
  const raw = await fs.readFile(loc.path, "utf8")
  return { file, enabled: loc.enabled, raw, ...parseService(raw) }
}

/** One service for the browser (see redactService). */
export async function readServiceRedacted(file: string) {
  const loc = await locate(file)
  if (!loc) return null
  return { file, enabled: loc.enabled, ...redactService(await fs.readFile(loc.path, "utf8"), file) }
}

/**
 * Saves a service submitted by the browser, from the form (`config`) or as YAML text
 * (`raw`). As in writeCore, an existing file always keeps its on-disk secrets. In a new
 * file a secret may only be a "${VAR}" reference. With `trusted`, for the server's own
 * edits such as the LLM settings sync, the content is written as it is.
 */
export async function writeService(
  file: string,
  input: { config?: ServiceConfig; raw?: string },
  opts: { create?: boolean; trusted?: boolean } = {},
) {
  safeServiceFile(file)
  let content = input.raw ?? serviceToYaml(input.config as ServiceConfig)
  const parsed = parseService(content)
  if (!parsed.config) throw new Error(st("YAML 无效: {error}", { error: parsed.error ?? "" }))
  if (!parsed.config.protocol || !parsed.config.address) throw new Error(st("protocol 和 address 为必填项"))

  const loc = await locate(file)
  if (opts.create && loc) throw new Error(st("{file} 已存在", { file }))
  if (!opts.trusted) {
    const clash = ownPortError(parsed.config, st)
    if (clash) throw new Error(`ftp.passivePorts: ${clash}`)
    const raw = loc && (await fs.readFile(loc.path, "utf8"))
    const { checkBait } = await import("./bait") // imports this module, like ./llm below
    await checkBait(parsed.config, raw === null ? null : parseService(raw).config)
    if (raw !== null) {
      const disk = parseDisk(raw, file)
      const doc = YAML.parseDocument(content)
      // The form's YAML has no anchors, so aliased secrets are restored by value.
      const source = typeof input.raw === "string" ? disk : plainDoc(disk.toJS())
      if (restoreSecrets(doc, source, SERVICE_SECRETS)) content = docToYaml(doc)
    } else {
      const key = findLiteralSecret(parsed.config, SERVICE_SECRETS)
      if (key) throw new Error(st("{key} 只能写成 ${VAR} 引用，请把值放在服务器的环境变量文件中", { key }))
    }
  }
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
  await writing(() => fs.rename(loc.path, enabled ? on : on + DISABLED_SUFFIX))
}

export async function deleteService(file: string) {
  const loc = await locate(file)
  if (!loc) throw new Error(st("未找到服务"))
  await writing(() => fs.unlink(loc.path))
}
