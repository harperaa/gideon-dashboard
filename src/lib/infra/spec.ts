import YAML from "yaml"
import { listenPorts } from "@/lib/decoys/plan"
import { zh, type T } from "@/lib/i18n"
import type { PersonaInfo } from "@/lib/personas/types"
import { docToYaml } from "@/lib/yaml"
import { FTP_TREE, INFRA_MODULES, type InfraModule } from "./modules"
import { arrange, isObj, schemaIssues, type SpecIssue } from "./schema"

// Infrastructure specs, the input of `gideon infra build`. The checks follow gideon's
// internal/infra package and run in the composer and again on the server.

export interface BaitFile {
  template?: string
  path?: string
}
export interface ModuleEntry {
  module?: string
  name?: string
  count?: number
  port?: number
  banner?: string
  bait?: BaitFile[]
}
/** A reference to a canary, never its value. */
export interface CanaryRef {
  id?: string
  label?: string
  type?: string
  service?: string
  path?: string
}
export interface Spec {
  apiVersion?: string
  persona?: { name?: string; directory?: string; overrides?: Record<string, unknown> }
  ports?: { basePort?: number; services?: Record<string, number>; reserved?: number[] }
  modules?: ModuleEntry[]
  bait?: (BaitFile & { service?: string })[]
  canaries?: CanaryRef[]
}

/** gideon refuses a larger spec. */
export const MAX_SPEC_BYTES = 1 << 20
const MAX_SERVICES = 200
const MAX_PORT = 65535
const FIRST_PASSIVE = 50000
const PASSIVE_COUNT = 20
/** The defaults of gideon's metrics and operator endpoints, which no decoy may take. */
const OPERATOR_PORTS = [2112, 2113, 2114, 2115, 2116, 2117]

/** Shown in place of the value of a field gideon does not know: it could be a secret. */
export const HIDDEN_VALUE = "(value not shown)"

/** Names of spec files in gideon's specs/ directory. */
export const SPEC_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.yaml$/

export interface SpecContext {
  /** Names of the built-in personas. */
  personas: ReadonlySet<string>
  /** The built-in bait templates, with the usual file name of each. */
  templates: ReadonlyMap<string, string>
}

export interface PlannedService {
  name: string
  /** Position in `modules`. */
  entry: number
  protocol: InfraModule["protocol"]
  port: number
  /** First of its passive FTP ports. */
  passive?: number
}

/** The name that bait, canaries and the port plan refer to, and the services are called by. */
export const entryName = (m: ModuleEntry) => m.name || m.module || ""

/** The ID gideon's canary registry derives from a label. */
export function labelId(label: string): string {
  const id = (label.toLowerCase().match(/[a-z0-9]+/g) ?? []).join("-")
  return id.slice(0, 63).replace(/-+$/, "")
}

const PERSONA_KEYS = new Set(["company", "domain", "description", "os", "hostnamePattern", "hostRole", "hosts", "departments", "employees", "versions"])
const VERSION_KEYS = new Set(["ssh", "http", "ftp", "telnet", "mysql", "postgresql", "redis", "mssql"])
const EMPLOYEE_KEYS = new Set(["name", "username", "department"])

/** gideon refuses fields a persona file does not have. The schema does not look into the overrides. */
function overrideIssues(overrides: unknown, t: T): SpecIssue[] {
  if (!isObj(overrides)) return []
  const out: SpecIssue[] = []
  const check = (value: unknown, keys: ReadonlySet<string>, at: SpecIssue["at"]) => {
    if (!isObj(value)) return
    for (const key of Object.keys(value)) {
      if (!keys.has(key)) out.push({ at: [...at, key], message: t("gideon 不支持此字段"), kind: "unknown" })
    }
  }
  const at = ["persona", "overrides"]
  check(overrides, PERSONA_KEYS, at)
  check(overrides.versions, VERSION_KEYS, [...at, "versions"])
  if (Array.isArray(overrides.employees)) overrides.employees.forEach((e, i) => check(e, EMPLOYEE_KEYS, [...at, "employees", i]))
  return out
}

/** Everything gideon would refuse, and the services the spec gives when there is nothing. */
export function checkSpec(value: unknown, ctx: SpecContext, t: T = zh): { issues: SpecIssue[]; services: PlannedService[] } {
  const issues = schemaIssues(value, t)
  if (isObj(value) && isObj(value.persona)) issues.push(...overrideIssues(value.persona.overrides, t))
  if (issues.length) return { issues, services: [] }

  const spec = value as Spec
  const add = (at: SpecIssue["at"], message: string) => issues.push({ at, message, kind: "value" })
  if (spec.persona && !ctx.personas.has(spec.persona.name!) && !spec.persona.directory) {
    add(["persona", "name"], t("不是内置画像：请设置包含此画像文件的目录"))
  }
  const files = checkFiles(spec, ctx, t, add)
  const services = plan(spec, files, t, add)
  return { issues, services: issues.length ? [] : services }
}

type Add = (at: SpecIssue["at"], message: string) => void
interface Placed {
  path: string
  at: SpecIssue["at"]
}

/** Checks bait and canaries on their own, and returns the files placed in each entry. */
function checkFiles(spec: Spec, ctx: SpecContext, t: T, add: Add): Map<string, Placed[]> {
  const files = new Map<string, Placed[]>()
  const place = (entry: string, path: string, at: SpecIssue["at"]) => {
    const list = files.get(entry) ?? []
    files.set(entry, list)
    if (path.split("/").some((s) => s === "." || s === "..")) add([...at, "path"], t("路径不能包含 . 或 .."))
    else if (list.some((f) => f.path === path)) add([...at, "path"], t("两个文件的路径相同：{path}", { path }))
    list.push({ path, at })
  }
  const bait = (entry: string, { template, path }: BaitFile, at: SpecIssue["at"]) => {
    const usual = ctx.templates.get(template!)
    if (usual === undefined) add([...at, "template"], t("不是 gideon 内置的诱饵模板"))
    else place(entry, path ?? `/${usual}`, at)
  }
  spec.modules!.forEach((m, i) => m.bait?.forEach((b, j) => bait(entryName(m), b, ["modules", i, "bait", j])))
  spec.bait?.forEach((b, i) => bait(b.service!, b, ["bait", i]))

  const types = new Map<string, string>()
  const seen = new Map<string, Set<string>>()
  spec.canaries?.forEach((c, i) => {
    const at = ["canaries", i]
    const key = c.id === undefined ? "label" : "id"
    const id = c.id ?? labelId(c.label!)
    if (!id) return add([...at, key], t("无法得到有效的 ID：请使用字母和数字"))
    const known = types.get(id)
    if (known && known !== c.type) add([...at, "type"], t("诱饵令牌 {id} 在别处的类型是 {type}", { id, type: known }))
    types.set(id, c.type!)
    // Canaries at the same place share one file.
    const file = JSON.stringify([c.service, c.path])
    const ids = seen.get(file)
    if (ids?.has(id)) add([...at, key], t("诱饵令牌 {id} 在同一个文件中出现了两次", { id }))
    if (ids) ids.add(id)
    else {
      seen.set(file, new Set([id]))
      place(c.service!, c.path!, at)
    }
  })
  return files
}

/** Expands the entries into services and assigns ports, as gideon does. */
function plan(spec: Spec, files: Map<string, Placed[]>, t: T, add: Add): PlannedService[] {
  const services: PlannedService[] = []
  const entries = new Set<string>()
  const names = new Set<string>()
  const owners = new Map<number, string>()
  for (const port of spec.ports?.reserved ?? []) owners.set(port, "ports.reserved")
  for (const port of OPERATOR_PORTS) owners.set(port, t("gideon 的指标和操作接口（保留）"))
  const planned = spec.ports?.services ?? {}
  let next = spec.ports?.basePort
  let passive = FIRST_PASSIVE

  const claim = (at: SpecIssue["at"], owner: string, from: number, count = 1) => {
    const clashes = new Set<string>()
    for (let port = from; port < from + count; port++) {
      const other = owners.get(port)
      if (port > MAX_PORT) add(at, t("{service}：端口 {port} 大于 {max}", { service: owner, port, max: MAX_PORT }))
      else if (other === undefined) owners.set(port, owner)
      else if (!clashes.has(other)) {
        clashes.add(other)
        add(at, t("{service}：端口 {port} 已被 {other} 使用", { service: owner, port, other }))
      }
    }
  }

  spec.modules!.forEach((m, i) => {
    const at = ["modules", i]
    const name = entryName(m)
    const info = INFRA_MODULES.get(m.module!)
    if (entries.has(name)) return add([...at, "name"], t("名称重复：{name}", { name }))
    entries.add(name)
    if (!info) return add([...at, "module"], t("未知的模块"))

    if (m.banner && !info.banner) add([...at, "banner"], t("此模块没有可以替换的版本信息"))
    if (m.banner && info.banner === "persona" && !spec.persona) add([...at, "banner"], t("此模块只有在选择公司画像后才会显示版本信息"))
    const placed = files.get(name) ?? []
    if (placed.length && !info.bait) {
      for (const f of placed) add(f.at, t("只有 HTTP 和 FTP 模块可以放置诱饵文件和诱饵令牌"))
    } else if (info.protocol === "ftp") checkTree(placed, t, add)

    const own = Object.hasOwn(planned, name) ? planned[name] : undefined
    if (own !== undefined && m.port !== undefined) add([...at, "port"], t("端口同时在这里和 ports.services 中设置"))
    const first = m.port ?? own
    const count = m.count ?? 1
    if (services.length + count > MAX_SERVICES) return add([...at, "count"], t("最多 {n} 个服务", { n: MAX_SERVICES }))
    for (let k = 0; k < count; k++) {
      const service: PlannedService = { name: count > 1 ? `${name}-${k + 1}` : name, entry: i, protocol: info.protocol, port: 0 }
      if (names.has(service.name)) {
        add([...at, "name"], t("名称重复：{name}", { name: service.name }))
        break
      }
      names.add(service.name)
      service.port = first !== undefined ? first + k : next !== undefined ? next++ : info.port + k
      claim([...at, "port"], service.name, service.port)
      if (info.protocol === "ftp") {
        service.passive = passive
        claim([...at, "port"], t("{service} 的被动 FTP 端口", { service: service.name }), passive, PASSIVE_COUNT)
        passive += PASSIVE_COUNT
      }
      services.push(service)
    }
  })

  for (const name of Object.keys(planned)) if (!entries.has(name)) add(["ports", "services", name], t("没有名为 {name} 的模块", { name }))
  for (const [name, placed] of files) {
    if (!entries.has(name)) for (const f of placed) add([...f.at, "service"], t("没有名为 {name} 的模块", { name }))
  }
  return services
}

/** A placed file must fit into the tree that the FTP module already has. */
function checkTree(placed: Placed[], t: T, add: Add) {
  const all = new Map<string, boolean>([...FTP_TREE, ...placed.map((f) => [f.path, false] as const)])
  for (const { path, at } of placed) {
    if (FTP_TREE.has(path)) {
      add([...at, "path"], t("此模块已有路径 {path}", { path }))
      continue
    }
    for (const [other, directory] of all) {
      const inside = !directory && path.startsWith(`${other}/`)
      if (inside || other.startsWith(`${path}/`)) {
        add([...at, "path"], t("{path} 是文件，不能包含其他条目", { path: inside ? other : path }))
        break
      }
    }
  }
}

/** Something that already listens, from the current configuration. */
export interface CurrentListener {
  source: string
  ports: [from: number, to: number][]
}

export interface PortWarning {
  service: string
  entry: number
  port: string
  other: string
}

/**
 * Ports that the current services or core listeners use too. That only matters when both
 * environments run on one host, so gideon does not check it and it does not stop a save.
 */
export function portWarnings(services: PlannedService[], current: CurrentListener[]): PortWarning[] {
  return services.flatMap((s) => {
    const own = listenPorts({
      address: `:${s.port}`,
      ftp: s.passive === undefined ? null : { passivePorts: `${s.passive}-${s.passive + PASSIVE_COUNT - 1}` },
    })
    return current.flatMap((c) =>
      own.flatMap(([a, b]) =>
        c.ports.flatMap(([x, y]) => {
          const [from, to] = [Math.max(a, x), Math.min(b, y)]
          return from > to ? [] : [{ service: s.name, entry: s.entry, port: from === to ? String(from) : `${from}-${to}`, other: c.source }]
        }),
      ),
    )
  })
}

/** The spec as gideon reads it. Texts are quoted, because Go's YAML parser takes more of them for numbers or dates. */
export function specToYaml(spec: unknown): string {
  const doc = new YAML.Document(arrange(spec), { aliasDuplicateObjects: false })
  YAML.visit(doc, {
    Pair(_, { key }) {
      if (YAML.isScalar(key) && /^\d/.test(String(key.value))) key.type = "QUOTE_DOUBLE"
    },
  })
  return docToYaml(doc, { defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" })
}

/** One argument for a POSIX shell. */
const shellQuote = (s: string) => (/^[\w./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`)

/** The command for the operator to run. The dashboard itself never runs anything. */
export function buildCommand(file: string, out: string, { force = false, dryRun = false } = {}): string {
  const args = ["gideon infra build", "--spec", `specs/${file}`, "--out", shellQuote(out.startsWith("-") ? `./${out}` : out)]
  if (dryRun) args.push("--dry-run")
  if (force) args.push("--force")
  return args.join(" ")
}

/** GET /api/infrastructure */
export interface InfraState {
  specs: { file: string; size: number; modified: string }[]
  listeners: CurrentListener[]
  personas: PersonaInfo[]
  templates: { name: string; file: string; description: string }[]
}

/** GET /api/infrastructure/[file]: values of unknown fields are replaced by HIDDEN_VALUE. */
export interface OpenedSpec {
  file: string
  spec: Spec
  hasComments: boolean
}
