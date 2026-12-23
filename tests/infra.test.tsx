// @vitest-environment jsdom
import fs from "node:fs/promises"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import InfrastructurePage from "@/app/infrastructure/page"
import { setLang } from "@/components/i18n"
import { without } from "@/components/infrastructure/advanced"
import { replaceEntry } from "@/components/infrastructure/modules-editor"
import { SidebarProvider } from "@/components/ui/sidebar"
import { BAIT_TEMPLATES } from "@/lib/bait"
import SCHEMA from "@/lib/infra/infra-spec.schema.json"
import { INFRA_MODULES } from "@/lib/infra/modules"
import { arrange, PATTERN_HINTS, pointer } from "@/lib/infra/schema"
import { buildCommand, checkSpec, HIDDEN_VALUE, labelId, MAX_SPEC_BYTES, portWarnings, SPEC_FILE, specToYaml, type InfraState, type ModuleEntry, type Spec } from "@/lib/infra/spec"
import { PERSONAS } from "@/lib/personas"
import { assertNoLiveMarkup, ATTR_BREAK, SCRIPT } from "./payloads"

// The Infrastructure builder: the checks of a spec, /api/infrastructure and the composer.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }), usePathname: () => "/infrastructure", useSearchParams: () => new URLSearchParams() }))

const CONTEXT = { personas: new Set(PERSONAS.keys()), templates: new Map([...BAIT_TEMPLATES.values()].map((x) => [x.name, x.file])) }
const FULL: Spec = {
  apiVersion: "v1",
  persona: { name: "fintech", overrides: { company: "Example Ltd" } },
  ports: { basePort: 18000, services: { files: 2121 }, reserved: [9000] },
  modules: [
    { module: "wordpress", name: "web", count: 3, port: 8080, banner: "Apache/2.4.62 (Debian)", bait: [{ template: "env" }, { template: "env", path: "/old/.env" }] },
    { module: "ftp-fileserver", name: "files" },
    { module: "redis" },
  ],
  bait: [{ template: "env", service: "files", path: "/www/.env" }],
  canaries: [
    { id: "app-database", type: "credential", service: "files", path: "/it/access.txt" },
    { label: "Maps API", type: "api_key", service: "web", path: "/keys.txt" },
  ],
}
const check = (spec: unknown) => checkSpec(spec, CONTEXT)
/** The places with a problem. */
const places = (spec: unknown) => check(spec).issues.map((i) => pointer(i.at))
const withModules = (...modules: ModuleEntry[]): Spec => ({ apiVersion: "v1", modules })
const web = withModules({ module: "wordpress" })
const withCanary = (canary: object): unknown => ({ ...web, canaries: [{ type: "url", service: "wordpress", path: "/a", ...canary }] })

describe("the vendored schema", () => {
  it("uses only keywords that are checked, and every pattern has a message", () => {
    const known = ["$ref", "type", "enum", "pattern", "minLength", "maxLength", "minimum", "maximum", "items", "minItems", "maxItems", "uniqueItems", "required", "properties", "propertyNames", "additionalProperties", "oneOf"]
    const notes = ["$schema", "$id", "$comment", "title", "description", "default", "examples", "definitions"]
    const visit = (s: Record<string, unknown>) => {
      for (const key of Object.keys(s)) expect([...known, ...notes]).toContain(key)
      if (typeof s.pattern === "string") expect(PATTERN_HINTS).toHaveProperty([s.pattern])
      const children = [s.items, s.propertyNames, s.additionalProperties, ...((s.oneOf as unknown[]) ?? []), ...Object.values(s.properties ?? {}), ...Object.values(s.definitions ?? {})]
      for (const c of children) if (c && typeof c === "object") visit(c as Record<string, unknown>)
    }
    visit(SCHEMA)
  })

  it("names the modules that are vendored", () => {
    expect(INFRA_MODULES.size).toBe(27)
    for (const name of INFRA_MODULES.keys()) expect(places({ apiVersion: "v1", persona: { name: "fintech" }, modules: [{ module: name }] }), name).toEqual([])
    expect(places(withModules({ module: "nope" }))).toEqual(["/modules/0/module"])
  })
})

describe("checking a spec", () => {
  it("accepts a full one, and the YAML gives the same back", () => {
    const { issues, services } = check(FULL)
    expect(issues).toEqual([])
    expect(services.map((s) => [s.name, s.port])).toEqual([["web-1", 8080], ["web-2", 8081], ["web-3", 8082], ["files", 2121], ["redis", 18000]])
    const yaml = specToYaml(FULL)
    expect(YAML.parse(yaml)).toEqual(FULL)
    // Other YAML versions read more texts as numbers or booleans, so all are quoted.
    expect(specToYaml({ ...web, persona: { name: "fintech", overrides: { company: "0o17" } } })).toContain('company: "0o17"')
  })

  it("puts fields in the schema's order and leaves empty sections out", () => {
    expect(JSON.stringify(arrange({ canaries: [], ports: { reserved: [] }, modules: [{ port: 1, module: "redis", bait: [] }], apiVersion: "v1" }))).toBe(
      '{"apiVersion":"v1","modules":[{"module":"redis","port":1}]}',
    )
  })

  it("refuses unknown fields everywhere, with values and seeds among them", () => {
    const cases: [string, unknown][] = [
      ["/seed", { ...web, seed: "x" }],
      ["/modules/0/seed", withModules({ module: "wordpress", seed: "x" } as ModuleEntry)],
      ["/modules/0/bait/0/content", withModules({ module: "wordpress", bait: [{ template: "env", content: "x" } as never] })],
      ["/ports/other", { ...web, ports: { other: 1 } }],
      ["/persona/seed", { ...web, persona: { name: "fintech", seed: "x" } }],
      ["/persona/overrides/seed", { ...web, persona: { name: "fintech", overrides: { seed: "x" } } }],
      ["/persona/overrides/versions/smtp", { ...web, persona: { name: "fintech", overrides: { versions: { smtp: "x" } } } }],
      ...["value", "username", "password", "secret"].map((key): [string, unknown] => [`/canaries/0/${key}`, withCanary({ id: "a", [key]: "x" })]),
    ]
    for (const [at, spec] of cases) {
      expect(check(spec).issues.filter((i) => i.kind === "unknown").map((i) => pointer(i.at)), at).toEqual([at])
    }
  })

  it("enforces the limits", () => {
    const many = (n: number) => withModules(...Array.from({ length: n }, (_, i) => ({ module: "redis", name: `r-${i}`, port: 10000 + i })))
    expect(places(many(0))).toEqual(["/modules"])
    expect(places(many(1))).toEqual([])
    expect(places(many(100))).toEqual([])
    expect(places(many(101))).toEqual(["/modules"])
    for (const count of [1, 20]) expect(places(withModules({ module: "redis", count }))).toEqual([])
    for (const count of [0, 21, 1.5, "2"]) expect(places(withModules({ module: "redis", count: count as number }))).toEqual(["/modules/0/count"])
    for (const port of [0, 65536]) expect(places(withModules({ module: "redis", port }))).toEqual(["/modules/0/port"])
    expect(places(withModules(...Array.from({ length: 11 }, (_, i) => ({ module: "redis", name: `r-${i}`, count: 20, port: 10000 + i * 20 }))))).toEqual(["/modules/10/count"])
    expect(places({ ...web, apiVersion: "v2" })).toEqual(["/apiVersion"])
    expect(places([])).toEqual(["/"])
  })

  it("finds ports used twice within the spec", () => {
    const clash = (spec: Spec) => check(spec).issues.map((i) => i.message).join("\n")
    expect(clash(withModules({ module: "redis", port: 8000 }, { module: "mysql", port: 8000 }))).toContain("8000")
    expect(clash(withModules({ module: "redis", port: 8000, count: 3 }, { module: "mysql", port: 8002 }))).toContain("redis-3")
    // An FTP service also takes 20 passive ports, from 50000.
    expect(places(withModules({ module: "redis", port: 50019 }, { module: "ftp-fileserver" }))).toEqual(["/modules/1/port"])
    expect(places(withModules({ module: "redis", port: 50020 }, { module: "ftp-fileserver" }))).toEqual([])
    expect(places(withModules({ module: "redis", port: 2112 }))).toEqual(["/modules/0/port"])
    expect(places({ ...withModules({ module: "redis", port: 9000 }), ports: { reserved: [9000] } })).toEqual(["/modules/0/port"])
    expect(places(withModules({ module: "redis", port: 65535, count: 2 }))).toEqual(["/modules/0/port"])
    expect(places({ ...withModules({ module: "redis", port: 9000 }), ports: { services: { redis: 9001, nope: 1 } } })).toEqual(["/modules/0/port", "/ports/services/nope"])
  })

  it("only warns about ports of the current configuration", () => {
    const { services } = check(withModules({ module: "redis", port: 3306 }, { module: "ftp-fileserver" }))
    const warnings = portWarnings(services, [
      { source: "tcp-3306.yaml", ports: [[3306, 3306]] },
      { source: "ftp.yaml", ports: [[21, 21], [50010, 50012]] },
    ])
    expect(warnings).toEqual([
      { service: "redis", entry: 0, port: "3306", other: "tcp-3306.yaml" },
      { service: "ftp-fileserver", entry: 1, port: "50010-50012", other: "ftp.yaml" },
    ])
  })

  it("wants exactly one of id and label, and valid ids", () => {
    expect(places(withCanary({}))).toEqual(["/canaries/0"])
    expect(places(withCanary({ id: "a", label: "b" }))).toEqual(["/canaries/0"])
    expect(places(withCanary({ label: "App database" }))).toEqual([])
    for (const id of ["a", "app-database-2", "a".repeat(63)]) expect(places(withCanary({ id })), id).toEqual([])
    for (const id of ["", "App", "a--b", "-a", "a-", "a_b", "a b", "a".repeat(64)]) expect(places(withCanary({ id })), id).toContain("/canaries/0/id")
    expect(places(withCanary({ label: "!!!" }))).toEqual(["/canaries/0/label"])
    expect(places(withCanary({ id: "a", type: "token" }))).toEqual(["/canaries/0/type"])
    expect(labelId("  App Database (prod) ")).toBe("app-database-prod")
    expect(labelId(`${"a".repeat(62)} b`)).toBe("a".repeat(62))
  })

  it("follows gideon in what can hold files, and where", () => {
    const bait = (module: string, path?: string, template = "env") => withModules({ module, bait: [{ template, path }] })
    expect(places(bait("redis"))).toEqual(["/modules/0/bait/0"])
    expect(places(bait("wordpress", "/a", "own-notes"))).toEqual(["/modules/0/bait/0/template"])
    for (const p of ["/../etc/passwd", "/a/../b", "/./a", "a", "/a b", "/"]) expect(places(bait("wordpress", p)), p).toEqual(["/modules/0/bait/0/path"])
    for (const p of ["/README.txt", "/README.txt/a", "/www"]) expect(places(bait("ftp-fileserver", p)), p).toEqual(["/modules/0/bait/0/path"])
    expect(places({ ...web, canaries: ["a", "b"].map((id) => ({ id, type: "url", service: "wordpress", path: "/a" })) })).toEqual([])
    expect(places({ ...web, canaries: ["a", "a"].map((id) => ({ id, type: "url", service: "wordpress", path: "/a" })) })).toEqual(["/canaries/1/id"])
    expect(places(withCanary({ id: "a", service: "nope" }))).toEqual(["/canaries/0/service"])
    expect(places(withModules({ module: "redis" }, { module: "redis" }))).toEqual(["/modules/1/name"])
    expect(places({ ...web, persona: { name: "own" } })).toEqual(["/persona/name"])
    expect(places({ ...web, persona: { name: "own", directory: "./personas" } })).toEqual([])
    expect(places(withModules({ module: "grafana", banner: "Grafana" }))).toEqual(["/modules/0/banner"])
  })
})

describe("the build command", () => {
  it("has the file and directory, and options only when chosen", () => {
    expect(buildCommand("a.yaml", "environments/a")).toBe("gideon infra build --spec specs/a.yaml --out environments/a")
    expect(buildCommand("a.yaml", "x", { force: true, dryRun: true })).toBe("gideon infra build --spec specs/a.yaml --out x --dry-run --force")
  })
  it("quotes the directory for the shell", () => {
    expect(buildCommand("a.yaml", "it's; $(id)")).toBe(`gideon infra build --spec specs/a.yaml --out 'it'\\''s; $(id)'`)
    expect(buildCommand("a.yaml", "--force")).toContain("--out ./--force")
  })
})

it("starts no process anywhere in the dashboard", async () => {
  const entries = await fs.readdir(path.join(process.cwd(), "src"), { recursive: true, withFileTypes: true })
  const sources = entries.filter((e) => e.isFile() && /\.(ts|tsx|js|mjs)$/.test(e.name))
  expect(sources.length).toBeGreaterThan(100)
  for (const e of sources) {
    const file = path.join(e.parentPath, e.name)
    expect(await fs.readFile(file, "utf8"), file).not.toMatch(/child_process|worker_threads|\bexeca\b/)
  }
})

// ---- /api/infrastructure ----

const CORE = "core:\n  prometheus:\n    port: :2112\n"
const SERVICE = 'protocol: tcp\naddress: ":3306"\n'
let base: string
let gideon: string
const specs = (file = "") => path.join(gideon, "specs", file)
beforeAll(async () => {
  await fs.mkdir(path.join(process.cwd(), ".tmp"), { recursive: true })
  base = await fs.mkdtemp(path.join(process.cwd(), ".tmp", "infra-"))
})
afterAll(() => fs.rm(base, { recursive: true, force: true }))
beforeEach(async () => {
  gideon = await fs.mkdtemp(path.join(base, "case-"))
  const services = path.join(gideon, "configurations", "services")
  await fs.mkdir(services, { recursive: true })
  await fs.writeFile(path.join(gideon, "configurations", "gideon.yaml"), CORE)
  await fs.writeFile(path.join(services, "tcp-3306.yaml"), SERVICE)
  vi.resetModules()
  vi.stubEnv("GIDEON_DIR", gideon)
  vi.stubEnv("GIDEON_SERVICES_DIR", services)
  vi.stubEnv("GIDEON_CORE_CONFIG", path.join(gideon, "configurations", "gideon.yaml"))
  vi.stubEnv("GIDEON_ENV_FILE", undefined)
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function save(body: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/infrastructure/route")
  const res = await POST(
    new Request("http://localhost/api/infrastructure", {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }) as never,
  )
  return { status: res.status, body: await res.json() }
}
async function open(file: string) {
  const { GET } = await import("@/app/api/infrastructure/[file]/route")
  const res = await GET(new Request("http://localhost/") as never, { params: Promise.resolve({ file }) })
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) }
}
async function state(): Promise<InfraState> {
  const { GET } = await import("@/app/api/infrastructure/route")
  return (await GET()).json()
}

describe("saving and opening", () => {
  it("round-trips a spec, warns about a port in use and touches nothing else", async () => {
    const spec = { ...FULL, modules: [...FULL.modules!, { module: "mysql", port: 3306 }] }
    const { status, body } = await save({ file: "env.yaml", spec })
    expect(status).toBe(200)
    expect(body.warnings).toEqual([{ service: "mysql", entry: 3, port: "3306", other: "tcp-3306.yaml" }])
    expect(await fs.readFile(specs("env.yaml"), "utf8")).toBe(body.yaml)
    expect(await open("env.yaml")).toMatchObject({ status: 200, body: { file: "env.yaml", spec, hasComments: false } })
    expect((await state()).specs.map((s) => s.file)).toEqual(["env.yaml"])
    expect((await fs.readdir(gideon)).sort()).toEqual(["configurations", "specs"])
    expect(await fs.readdir(path.join(gideon, "configurations", "services"))).toEqual(["tcp-3306.yaml"])
    expect(await fs.readFile(path.join(gideon, "configurations", "gideon.yaml"), "utf8")).toBe(CORE)
    expect(await fs.readFile(path.join(gideon, "configurations", "services", "tcp-3306.yaml"), "utf8")).toBe(SERVICE)
  })

  it("answers 409 for an existing file until overwriting it is confirmed", async () => {
    await fs.mkdir(specs())
    await fs.writeFile(specs("env.yaml"), "# mine\n")
    for (const overwrite of [undefined, false, "true", 1]) {
      expect(await save({ file: "env.yaml", spec: web, overwrite })).toMatchObject({ status: 409, body: { existing: "env.yaml" } })
    }
    expect(await fs.readFile(specs("env.yaml"), "utf8")).toBe("# mine\n")
    expect((await save({ file: "env.yaml", spec: web, overwrite: true })).status).toBe(200)
    expect(YAML.parse(await fs.readFile(specs("env.yaml"), "utf8"))).toEqual(web)
    expect(await fs.readdir(specs())).toEqual(["env.yaml"])
  })

  it("refuses names that are not plain .yaml files", async () => {
    const names = ["../gideon.yaml", "a/b.yaml", "..\\a.yaml", "/etc/a.yaml", ".yaml", ".a.yaml", "a.yml", "a.yaml\n", "a\0.yaml", "", `${"a".repeat(65)}.yaml`]
    for (const file of [...names, undefined, 1, ["a.yaml"]]) {
      expect(SPEC_FILE.test(String(file)) && typeof file === "string", String(file)).toBe(false)
      expect((await save({ file, spec: web, overwrite: true })).status, String(file)).toBe(400)
    }
    for (const file of names) expect((await open(file)).status, file).toBe(400)
    expect(await fs.readdir(gideon)).toEqual(["configurations"])
  })

  it("follows no links", async () => {
    await fs.mkdir(specs())
    const core = path.join(gideon, "configurations", "gideon.yaml")
    await fs.symlink(core, specs("link.yaml"))
    await fs.symlink(path.join(gideon, "new.yaml"), specs("dangling.yaml"))
    await fs.mkdir(specs("folder.yaml"))
    for (const file of ["link.yaml", "dangling.yaml", "folder.yaml"]) {
      expect((await save({ file, spec: web, overwrite: true })).status, file).toBe(400)
      expect((await open(file)).status, file).toBe(400)
    }
    expect((await state()).specs).toEqual([])
    expect(await fs.readFile(core, "utf8")).toBe(CORE)
    // Nor in place of the directory itself.
    await fs.rm(specs(), { recursive: true })
    await fs.symlink(path.join(gideon, "configurations"), specs())
    expect((await save({ file: "a.yaml", spec: web })).status).toBe(400)
    expect((await open("gideon.yaml")).status).toBe(400)
    expect((await fs.readdir(path.join(gideon, "configurations"))).sort()).toEqual(["gideon.yaml", "services"])
  })

  it("validates again on the server and says what is wrong where", async () => {
    const { status, body } = await save({ file: "a.yaml", spec: { ...web, canaries: [{ id: "a", value: "EXAMPLE-SECRET", type: "url", service: "wordpress", path: "/a" }] } })
    expect(status).toBe(400)
    expect(body.issues).toEqual([expect.objectContaining({ at: ["canaries", 0, "value"], kind: "unknown" })])
    expect(JSON.stringify(body)).not.toContain("EXAMPLE-SECRET")
    for (const spec of [undefined, null, "x", [], {}]) expect((await save({ file: "a.yaml", spec })).status).toBe(400)
    expect((await save("not json")).status).toBe(400)
    expect((await save(`{"file":"a.yaml","pad":"${"x".repeat(MAX_SPEC_BYTES)}"}`)).status).toBe(413)
    expect((await save({ file: "a.yaml", spec: web }, { origin: "https://evil.example" })).status).toBe(403)
    await expect(fs.stat(specs())).rejects.toThrow()
  })

  it("opens a spec with unknown fields without their values", async () => {
    await fs.mkdir(specs())
    await fs.writeFile(specs("a.yaml"), "# note\napiVersion: v1\nseed: EXAMPLE-SECRET\nmodules:\n  - module: wordpress\n    future: {key: EXAMPLE-SECRET}\n")
    const { status, text, body } = await open("a.yaml")
    expect(status).toBe(200)
    expect(text).not.toContain("EXAMPLE-SECRET")
    expect(body).toMatchObject({ hasComments: true, spec: { seed: HIDDEN_VALUE, modules: [{ module: "wordpress", future: HIDDEN_VALUE }] } })
    // It stays refused until they are removed, so no value is replaced by the note.
    expect((await save({ file: "b.yaml", spec: body.spec })).status).toBe(400)
  })

  it("refuses files the composer can't show", async () => {
    await fs.mkdir(specs())
    for (const text of ["", "- a\n", "modules: x\n", "a: [\n", "a: 1\n---\nb: 2\n"]) {
      await fs.writeFile(specs("a.yaml"), text)
      expect((await open("a.yaml")).status, text).toBe(400)
    }
    await fs.writeFile(specs("a.yaml"), "#".repeat(MAX_SPEC_BYTES + 1))
    expect((await open("a.yaml")).status).toBe(400)
    expect((await open("missing.yaml")).status).toBe(404)
  })
})

it("seeds the development data with a valid spec", async () => {
  const script = await fs.readFile(path.join(process.cwd(), "scripts", "dev-data.mjs"), "utf8")
  const example = YAML.parse(script.match(/const INFRA_SPEC = `([^`]+)`/)![1])
  expect(check(example).issues).toEqual([])
})

// ---- The composer ----

describe("changing entries", () => {
  it("renames what refers to an entry, unless the name is not unique", () => {
    const out = replaceEntry(FULL, 1, { module: "ftp-fileserver", name: "share" })
    expect(out.bait![0].service).toBe("share")
    expect(out.canaries!.map((c) => c.service)).toEqual(["share", "web"])
    expect(out.ports!.services).toEqual({ share: 2121 })
    const twice: Spec = { ...withModules({ module: "wordpress" }, { module: "wordpress" }), canaries: [{ id: "a", service: "wordpress" }] }
    expect(replaceEntry(twice, 1, { module: "wordpress", name: "b" }).canaries![0].service).toBe("wordpress")
  })
  it("removes one field at a place", () => {
    expect(without(FULL, ["persona", "overrides"]).persona).toEqual({ name: "fintech" })
    expect(FULL.persona!.overrides).toBeDefined()
  })
})

/** Answers the page's requests from the routes, so the page and the server are tested together. */
async function serve(canaries: object[] | null = null) {
  const calls: { url: string; init?: RequestInit }[] = []
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url === "/api/canaries/status") return Response.json({ ready: !!canaries })
    if (url === "/api/canaries") return Response.json({ canaries })
    if (init?.method === "POST") {
      const { status, body } = await save(String(init.body))
      return Response.json(body, { status })
    }
    if (url === "/api/infrastructure") return Response.json(await state())
    const { status, body } = await open(decodeURIComponent(url.split("/").pop()!))
    return Response.json(body, { status })
  })
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  setLang("zh")
  render(<InfrastructurePage />, { wrapper: SidebarProvider })
  await screen.findByTestId("spec-preview")
  return calls
}
const choose = async (trigger: HTMLElement, option: RegExp | string) => {
  fireEvent.click(trigger)
  const item = await screen.findByRole("option", { name: option })
  fireEvent.pointerDown(item)
  fireEvent.click(item)
}
const type = (label: RegExp | string, value: string) => {
  const input = screen.getByLabelText(label)
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}
const preview = () => screen.getByTestId("spec-preview").textContent!

describe("the composer", () => {
  it("composes, saves and shows the command", async () => {
    const calls = await serve()
    const saveButton = screen.getByRole("button", { name: "保存" })
    expect(saveButton).toHaveProperty("disabled", true)
    expect(screen.queryByTestId("build-command")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: /添加模块/ }))
    await choose(await screen.findByLabelText(/^模块/), /^wordpress/)
    type(/^名称/, "site")
    type(/^数量/, "2")
    expect(YAML.parse(preview())).toEqual({ apiVersion: "v1", modules: [{ module: "wordpress", name: "site", count: 2 }] })

    type(/^文件名/, "../x")
    expect(saveButton).toHaveProperty("disabled", true)
    type(/^文件名/, "env")
    fireEvent.click(saveButton)
    const command = await screen.findByTestId("build-command")
    expect(command.textContent).toBe("gideon infra build --spec specs/env.yaml --out environments/env")
    fireEvent.click(screen.getByRole("switch", { name: /覆盖已有文件/ }))
    expect(command.textContent).toMatch(/ --force$/)
    expect(YAML.parse(await fs.readFile(specs("env.yaml"), "utf8")).modules[0].name).toBe("site")
    expect(calls.filter((c) => c.init?.method === "POST")).toHaveLength(1)
  })

  it("asks before replacing a file", async () => {
    await fs.mkdir(specs())
    await fs.writeFile(specs("env.yaml"), specToYaml(web))
    const calls = await serve()
    fireEvent.click(screen.getByRole("button", { name: /添加模块/ }))
    await choose(await screen.findByLabelText(/^模块/), /^redis/)
    type(/^文件名/, "env")
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    const dialog = await screen.findByRole("alertdialog")
    expect(YAML.parse(await fs.readFile(specs("env.yaml"), "utf8"))).toEqual(web)
    fireEvent.click(within(dialog).getByRole("button", { name: "覆盖" }))
    await screen.findByTestId("build-command")
    expect(YAML.parse(await fs.readFile(specs("env.yaml"), "utf8")).modules).toEqual([{ module: "redis" }])
    expect(calls.filter((c) => c.init?.method === "POST").map((c) => JSON.parse(String(c.init!.body)).overwrite)).toEqual([false, true])
  })

  it("keeps what it has no form for, and shows unknown fields without values", async () => {
    await fs.mkdir(specs())
    await fs.writeFile(specs("env.yaml"), YAML.stringify({ ...FULL, seed: "EXAMPLE-SECRET" }))
    await serve()
    await choose(screen.getAllByRole("combobox")[0], "env.yaml")
    await waitFor(() => expect(preview()).toContain("fintech"))
    expect(document.body.textContent).not.toContain("EXAMPLE-SECRET")
    expect(screen.getByRole("button", { name: "保存" })).toHaveProperty("disabled", true)
    fireEvent.click(screen.getByRole("button", { name: "移除 /seed" }))
    expect(YAML.parse(preview())).toEqual(FULL)
    expect(screen.getByRole("button", { name: "移除 bait" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "移除 persona.overrides" }))
    expect(YAML.parse(preview()).persona).toEqual({ name: "fintech" })
  })

  it("offers the registered canaries that are not revoked", async () => {
    const canary = { label: "", createdAt: "", revokedAt: null, placements: [], hitCount: 0, lastHitAt: null }
    await serve([{ ...canary, id: "maps-key", type: "api_key" }, { ...canary, id: "old-key", type: "url", revokedAt: "2026-01-01T00:00:00Z" }])
    fireEvent.click(screen.getByRole("button", { name: /添加诱饵令牌引用/ }))
    const picker = await screen.findByLabelText("已有的诱饵令牌")
    fireEvent.click(picker)
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["maps-key · api_key"])
    const item = screen.getByRole("option")
    fireEvent.pointerDown(item)
    fireEvent.click(item)
    await waitFor(() => expect(YAML.parse(preview()).canaries).toEqual([{ id: "maps-key", type: "api_key" }]))
    type(/^ID/, "old-key")
    expect(screen.getByText("此诱饵令牌已撤销")).toBeTruthy()
  })

  it("shows hostile text in a file as text", async () => {
    await fs.mkdir(specs())
    const hostile = {
      apiVersion: "v1",
      persona: { name: ATTR_BREAK, overrides: { company: SCRIPT } },
      ports: { services: { [SCRIPT]: 1 } },
      modules: [{ module: SCRIPT, name: ATTR_BREAK, banner: SCRIPT, bait: [{ template: SCRIPT, path: ATTR_BREAK }] }],
      bait: [{ template: SCRIPT, service: SCRIPT }],
      canaries: [{ label: SCRIPT, type: ATTR_BREAK, service: SCRIPT, path: ATTR_BREAK }],
      [SCRIPT]: SCRIPT,
    }
    await fs.writeFile(specs("env.yaml"), YAML.stringify(hostile))
    await serve()
    await choose(screen.getAllByRole("combobox")[0], "env.yaml")
    await waitFor(() => expect(preview()).toContain(SCRIPT))
    fireEvent.click(screen.getByRole("button", { name: new RegExp("onerror.*×?", "i"), expanded: false }))
    await screen.findByLabelText(/^版本信息/)
    expect(screen.getByLabelText(/^版本信息/)).toHaveProperty("value", SCRIPT)
    assertNoLiveMarkup(document.body)
  })
})
