import { constants } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import { BAIT_TEMPLATES } from "@/lib/bait"
import { listenPorts } from "@/lib/decoys/plan"
import { buildExposure } from "@/lib/exposure"
import { arrange, isObj, pointer, type SpecIssue } from "@/lib/infra/schema"
import {
  checkSpec,
  HIDDEN_VALUE,
  MAX_SPEC_BYTES,
  portWarnings,
  SPEC_FILE,
  specToYaml,
  type CurrentListener,
  type InfraState,
  type OpenedSpec,
  type PortWarning,
  type Spec,
  type SpecContext,
} from "@/lib/infra/spec"
import { PERSONAS } from "@/lib/personas"
import { atomicWrite, listServicesRedacted, parseDisk, readCoreRedacted } from "./config"
import { st } from "./lang"
import { GIDEON_ROOT } from "./paths"
import { writing } from "./shutdown"

// Specs in gideon's specs/ directory, for the operator to build with `gideon infra
// build`. Nothing here runs gideon, or touches its services or core configuration.

const SPECS_DIR = path.join(/*turbopackIgnore: true*/ GIDEON_ROOT, "specs")
const MAX_LISTED = 200

const CONTEXT: SpecContext = {
  personas: new Set(PERSONAS.keys()),
  templates: new Map([...BAIT_TEMPLATES.values()].map((x) => [x.name, x.file])),
}

export class InvalidSpec extends Error {
  constructor(readonly issues: SpecIssue[]) {
    super(st("配置有 {n} 处问题。{first}", { n: issues.length, first: `${pointer(issues[0].at)}: ${issues[0].message}` }))
  }
}
/** The file exists and overwriting it was not confirmed. Nothing was written. */
export class SpecExists extends Error {
  constructor(readonly file: string) {
    super(st("{file} 已存在，需要确认覆盖", { file }))
  }
}
export class NoSpec extends Error {
  constructor() {
    super(st("未找到文件"))
  }
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code
const lstat = (p: string) =>
  fs.lstat(p).catch((e) => {
    if (code(e) === "ENOENT") return null
    throw e
  })

function safeName(file: unknown): string {
  if (typeof file !== "string" || !SPEC_FILE.test(file)) throw new Error(st("文件名只能包含字母、数字和 . _ -，并以 .yaml 结尾"))
  return file
}

/** Whether the directory exists. A link in its place is refused, because it could lead anywhere. */
async function hasDirectory(): Promise<boolean> {
  const stat = await lstat(SPECS_DIR)
  if (stat && !stat.isDirectory()) throw new Error(st("gideon 目录中的 specs 不是普通目录"))
  return !!stat
}

async function listSpecs(): Promise<InfraState["specs"]> {
  if (!(await hasDirectory())) return []
  const entries = await fs.readdir(SPECS_DIR, { withFileTypes: true })
  const names = entries.filter((e) => e.isFile() && SPEC_FILE.test(e.name)).map((e) => e.name).sort().slice(0, MAX_LISTED)
  const stats = await Promise.all(names.map((name) => lstat(path.join(/*turbopackIgnore: true*/ SPECS_DIR, name))))
  return names.flatMap((file, i) => {
    const s = stats[i]
    return s ? [{ file, size: s.size, modified: s.mtime.toISOString() }] : []
  })
}

/** What the current configuration listens on, when enabled. */
async function currentListeners(): Promise<CurrentListener[]> {
  const [{ config }, services] = await Promise.all([readCoreRedacted(), listServicesRedacted()])
  return buildExposure(config.core, services, null)
    .filter((l) => l.enabled && l.bind.port !== null)
    .map((l) => ({ source: l.source, ports: listenPorts({ address: `:${l.bind.port}`, ftp: { passivePorts: l.passivePorts } }) }))
}

export async function readInfra(): Promise<InfraState> {
  const [specs, listeners] = await Promise.all([listSpecs(), currentListeners()])
  return {
    specs,
    listeners,
    personas: [...PERSONAS.values()],
    templates: [...BAIT_TEMPLATES.values()].map(({ name, file, description }) => ({ name, file, description })),
  }
}

/** Reads a regular file only: no link, device or pipe. */
async function readFile(file: string): Promise<string> {
  if (!(await hasDirectory())) throw new NoSpec()
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await fs.open(path.join(/*turbopackIgnore: true*/ SPECS_DIR, file), flags).catch((e) => {
    if (code(e) === "ENOENT") throw new NoSpec()
    if (code(e) === "ELOOP") throw new Error(st("{file} 不是普通文件", { file }))
    throw e
  })
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error(st("{file} 不是普通文件", { file }))
    if (stat.size > MAX_SPEC_BYTES) throw new Error(st("{file} 超过 1 MiB", { file }))
    return await handle.readFile("utf8")
  } finally {
    await handle.close()
  }
}

/** A saved spec for the composer. One whose structure is wrong can only be repaired in the file. */
export async function openSpec(name: unknown): Promise<OpenedSpec> {
  const file = safeName(name)
  const raw = await readFile(file)
  let spec: unknown
  try {
    parseDisk(raw, file)
    // gideon's parser knows merge keys. Too many aliases throw here.
    spec = YAML.parse(raw, { merge: true, logLevel: "silent" })
  } catch {
    throw new Error(st("服务器上的 {file} 不是有效的 YAML，请先在服务器上修复", { file }))
  }
  const { issues } = checkSpec(spec, CONTEXT, st)
  const broken = issues.filter((i) => i.kind === "type")
  if (broken.length) throw new InvalidSpec(broken)
  // gideon refuses these fields. Their names are kept, so that none disappears unnoticed.
  for (const { at, kind } of issues) if (kind === "unknown") hide(spec, at)
  return { file, spec: spec as Spec, hasComments: /^\s*#|\s#/m.test(raw) }
}

function hide(root: unknown, at: SpecIssue["at"]) {
  let node = root as Record<string | number, unknown>
  for (const key of at.slice(0, -1)) node = node[key] as typeof node
  const last = at[at.length - 1]
  if (isObj(node) && Object.hasOwn(node, last)) node[last] = HIDDEN_VALUE
}

/**
 * Checks and saves a spec under specs/. An existing file is replaced only with
 * `overwrite`. The YAML is always made here from the checked values.
 */
export async function saveSpec(input: Record<string, unknown>): Promise<{ file: string; yaml: string; warnings: PortWarning[] }> {
  const file = safeName(input.file)
  const spec = arrange(input.spec)
  const { issues, services } = checkSpec(spec, CONTEXT, st)
  if (issues.length) throw new InvalidSpec(issues)
  const yaml = specToYaml(spec)
  if (Buffer.byteLength(yaml) > MAX_SPEC_BYTES) throw new Error(st("{file} 超过 1 MiB", { file }))
  const warnings = portWarnings(services, await currentListeners())

  if (!(await hasDirectory())) await fs.mkdir(SPECS_DIR)
  const target = path.join(/*turbopackIgnore: true*/ SPECS_DIR, file)
  const existing = await lstat(target)
  if (existing && !existing.isFile()) throw new Error(st("{file} 不是普通文件", { file }))
  if (existing && input.overwrite !== true) throw new SpecExists(file)
  // The rename replaces the name itself, and "wx" fails on anything that appeared since.
  if (existing) await atomicWrite(target, yaml)
  else {
    await writing(() => fs.writeFile(target, yaml, { flag: "wx" })).catch((e) => {
      throw code(e) === "EEXIST" ? new SpecExists(file) : e
    })
  }
  return { file, yaml, warnings }
}
