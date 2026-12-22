// @vitest-environment jsdom
import fs from "node:fs/promises"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { PersonaCard } from "@/components/persona-card"
import { PERSONAS } from "@/lib/personas"
import { usesPersona, type PersonaState } from "@/lib/personas/types"
import type { ServiceFile } from "@/lib/types"

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

const IDS = ["crypto-exchange", "ecommerce", "fintech", "healthcare", "manufacturing", "startup"]
const SECRET = "EXAMPLE-SECRET"
const CORE = `# Example host
core:
  # Who the decoys belong to
  persona:
    name: "" # empty: none
    directory: "./personas"
    futureKey: 1
  logging:
    logsPath: ./logs # relative
  mcp-deploy:
    auth-token: "${SECRET}"
  future: { a: [ 1, 2 ] }
extra: kept
` // spaced as the YAML library writes lists, the only thing a save may reformat

let dir: string
let file: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "persona-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function routes() {
  vi.resetModules()
  vi.stubEnv("GIDEON_CORE_CONFIG", file)
  vi.stubEnv("GIDEON_ENV_FILE", path.join(dir, ".env"))
  const persona = await import("@/app/api/config/persona/route")
  const core = await import("@/app/api/config/core/route")
  const put = (handler: (r: never) => Promise<Response>, body: unknown) =>
    handler(
      new Request("http://localhost/api/config", {
        method: "PUT",
        headers: { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" },
        body: JSON.stringify(body),
      }) as never,
    )
  return {
    get: async () => (await (await persona.GET()).json()) as PersonaState,
    choose: (name: unknown) => put(persona.PUT, { name }),
    getCore: async () => await (await core.GET()).json(),
    saveCore: (config: unknown) => put(core.PUT, { config }),
  }
}
const disk = () => fs.readFile(file, "utf8")

describe("built-in personas", () => {
  it("are gideon's six, with the values gideon derives", () => {
    expect([...PERSONAS.keys()]).toEqual(IDS)
    expect(PERSONAS.get("healthcare")).toMatchObject({
      company: "Elmsworth Regional Health",
      hostname: "erh-portal-01",
      fqdn: "erh-portal-01.elmsworth-health.example",
      versions: { http: "Apache/2.4.41 (Ubuntu)" },
    })
    for (const p of PERSONAS.values()) {
      expect(p.domain, p.id).toMatch(/\.example$/)
      for (const v of [p.description, p.os, ...Object.values(p.versions)]) expect(v, p.id).toBeTruthy()
      expect(Object.keys(p.versions)).toHaveLength(8)
    }
  })

  it("finds persona variables as gideon does", () => {
    for (const yes of ["{{.Persona.Company}}", "{{ .persona.x }}", "{{persona.Company}}", "a {{ upper .Persona.OS }}"]) {
      expect(usesPersona({ commands: [{ handler: yes }] }), yes).toBe(true)
    }
    for (const no of ["{{ user.name }}", "persona.Company", "{{.Personal}}", 1, null]) expect(usesPersona([no]), String(no)).toBe(false)
  })
})

describe("/api/config/persona", () => {
  beforeEach(async () => {
    file = path.join(dir, `${Math.random().toString(36).slice(2)}.yaml`)
    await fs.writeFile(file, CORE)
    await fs.writeFile(path.join(dir, ".env"), "OTHER=1\n")
  })

  it("round-trips a choice and None, changing only the name", async () => {
    const r = await routes()
    expect(await r.get()).toMatchObject({ name: "", overrides: [], env: false })
    for (const id of IDS) {
      const res = await r.choose(id)
      expect(res.status).toBe(200)
      expect((await res.json()).name).toBe(id)
      expect(YAML.parse(await disk()).core.persona).toEqual({ name: id, directory: "./personas", futureKey: 1 })
    }
    expect((await r.choose("")).status).toBe(200)
    expect((await r.get()).name).toBe("")
    expect(await disk()).toBe(CORE) // comments, unknown keys and the secret included
  })

  it.each([
    ["no file", null],
    ["an empty file", ""],
    ["an empty core", "core:\nextra: kept\n"],
    ["no persona", "core:\n  logging: {}\nextra: kept\n"],
    ["an empty persona", "core:\n  persona:\n  future: 1\n"],
  ])("starts from %s", async (_, text) => {
    if (text === null) await fs.rm(file)
    else await fs.writeFile(file, text)
    const r = await routes()
    expect((await r.choose("")).status).toBe(200) // nothing to unset, nothing written
    expect(await disk().catch(() => null)).toBe(text)
    expect((await r.choose("fintech")).status).toBe(200)
    const before = YAML.parse(text ?? "") ?? {}
    expect(YAML.parse(await disk())).toEqual({ ...before, core: { ...before.core, persona: { name: "fintech" } } })
  })

  it.each([["unknown"], ["Healthcare"], ["../startup"], ["__proto__"], [" "], [null], [undefined], [["startup"]], [{ name: "startup" }]])(
    "refuses %j and writes nothing",
    async (name) => {
      const r = await routes()
      const res = await r.choose(name)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain("healthcare")
      expect(await disk()).toBe(CORE)
    },
  )

  it("refuses None while there are overrides, and names them without their values", async () => {
    const text = 'core:\n  persona:\n    name: startup\n    overrides: { company: "Example Clinic", versions: { http: "x/1" } }\n'
    await fs.writeFile(file, text)
    const r = await routes()
    const state = await r.get()
    expect(state.overrides).toEqual(["company", "versions.http"])
    expect(JSON.stringify(state)).not.toContain("Example Clinic")
    expect((await r.choose("")).status).toBe(400)
    expect(await disk()).toBe(text)
    expect((await r.choose("fintech")).status).toBe(200)
    expect(YAML.parse(await disk()).core.persona.overrides.company).toBe("Example Clinic")
  })

  it("does not overwrite a broken file or a section that is not an object", async () => {
    for (const text of ["core: [", "core:\n  persona: startup\n"]) {
      await fs.writeFile(file, text)
      expect((await (await routes()).choose("fintech")).status, text).toBe(400)
      expect(await disk()).toBe(text)
    }
  })

  it("reports a persona of the operator and one set in the environment", async () => {
    await fs.writeFile(file, "core:\n  persona: { name: my-clinic, directory: ./personas }\n")
    await fs.writeFile(path.join(dir, ".env"), "GIDEON_PERSONA_NAME=startup\n")
    expect(await (await routes()).get()).toMatchObject({ name: "my-clinic", env: true })
  })

  it("is kept by a settings form that was loaded before the choice", async () => {
    const r = await routes()
    const { config } = await r.getCore()
    await r.choose("healthcare")
    config.core.logging.debug = true
    expect((await r.saveCore(config)).status).toBe(200)
    const saved = YAML.parse(await disk())
    expect(saved.core.persona).toEqual({ name: "healthcare", directory: "./personas", futureKey: 1 })
    expect(saved.core.logging.debug).toBe(true)
    expect(saved.core["mcp-deploy"]["auth-token"]).toBe(SECRET)
  })
})

describe("persona card", () => {
  let state: PersonaState
  let sent: unknown[]
  const services: ServiceFile[] = [
    { file: "ssh-22.yaml", enabled: true, config: { protocol: "ssh", address: ":22", description: "{{.Persona.Company}} host" } },
    { file: "off.yaml", enabled: false, config: { protocol: "ssh", address: ":23", description: "{{.Persona.Company}} host" } },
  ]
  beforeEach(() => {
    state = { name: "", overrides: [], env: false, personas: [...PERSONAS.values()] }
    sent = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_: string, init?: RequestInit) => {
        if (init?.body) {
          const body = JSON.parse(String(init.body))
          sent.push(body)
          state = { ...state, ...body }
        }
        return new Response(JSON.stringify(state))
      }),
    )
  })
  const radio = (name: string) => screen.getByRole("radio", { name }) as HTMLInputElement
  const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement

  it("previews the personas, saves a choice, and unsets it", async () => {
    render(<PersonaCard services={services} />)
    fireEvent.click(await screen.findByRole("button", { name: "Choose persona" }))
    expect(screen.getAllByRole("radio")).toHaveLength(7)
    expect(radio("None").checked).toBe(true)
    expect(save().disabled).toBe(true)
    screen.getByText("OpenSSH_8.2p1 Ubuntu-4ubuntu0.11")
    // Only the enabled service with a variable needs a persona.
    expect(screen.getByRole("status").textContent).toMatch(/without a persona: ssh-22\.yaml$/)

    fireEvent.click(radio("Elmsworth Regional Health"))
    expect(screen.queryByRole("status")).toBeNull()
    fireEvent.click(save())
    fireEvent.click(await screen.findByRole("button", { name: "Change persona" }))
    fireEvent.click(radio("None"))
    fireEvent.click(save())
    await screen.findByRole("button", { name: "Choose persona" })
    expect(sent).toEqual([{ name: "healthcare" }, { name: "" }])
  })

  it("shows a persona of the operator, overrides and the environment", async () => {
    state = { ...state, name: "my-clinic", overrides: ["company"], env: true }
    render(<PersonaCard services={[]} />)
    fireEvent.click(await screen.findByRole("button", { name: "Change persona" }))
    expect(radio("my-clinic").checked).toBe(true)
    expect(radio("None").disabled).toBe(true)
    await waitFor(() => expect(screen.getAllByRole("status")).toHaveLength(2))
  })
})
