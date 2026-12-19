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
    "beelzebub-cloud": { enabled: false, uri: "", "auth-token": "" },
  },
}

async function exists(p: string) {
  return fs.access(p).then(
    () => true,
    () => false,
  )
}

/** Writes via a temp file + rename so gideon never reads a half-written file. */
export async function atomicWrite(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await fs.writeFile(tmp, content, "utf8")
  await fs.rename(tmp, file)
}

function mergeCore(raw: Partial<CoreConfig> | null): CoreConfig {
  const c = raw?.core ?? ({} as Partial<CoreConfig["core"]>)
  const d = DEFAULT_CORE.core
  return {
    core: {
      logging: { ...d.logging, ...c.logging },
      tracings: { "rabbit-mq": { ...d.tracings["rabbit-mq"], ...c.tracings?.["rabbit-mq"] } },
      prometheus: { ...d.prometheus, ...c.prometheus },
      "beelzebub-cloud": { ...d["beelzebub-cloud"], ...c["beelzebub-cloud"] },
    },
  }
}

export async function readCore(): Promise<{ config: CoreConfig; raw: string; path: string }> {
  const file = coreConfigPath()
  const raw = (await exists(file)) ? await fs.readFile(file, "utf8") : ""
  return { config: mergeCore(YAML.parse(raw) ?? null), raw, path: file }
}

export async function writeCore(input: { config?: CoreConfig; raw?: string }) {
  const content = input.raw ?? YAML.stringify(mergeCore(input.config ?? null), stringifyOpts)
  YAML.parse(content) // validate
  await atomicWrite(coreConfigPath(), content)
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
