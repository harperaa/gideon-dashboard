import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import type { LlmResponse, LlmStore } from "@/lib/llm"

// connection() needs a Next.js request scope; outside one it only has to resolve.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

let dir: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "llm-profiles-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const KEY_A = "example-key-aaaa1111"
const KEY_B = "example-key-bbbb2222"
const HOST_A = "https://llm.example.com/v1/chat/completions"
const HOST_B = "https://llm.example.net/v1/chat/completions"

const SERVICES: Record<string, string> = {
  "ssh-llm.yaml": `# keep this comment
protocol: ssh
address: ":2222"
description: SSH decoy LLM
commands:
  - regex: ^(.+)$
    plugin: LLMHoneypot
plugin:
  llmProvider: openai
  llmModel: old-model
  host: https://old.example.org/v1/chat/completions
  openAISecretKey: sk-inline-0000
  prompt: You are a build server.
`,
  "http-llm.yaml": `protocol: http
address: ":8081"
description: HTTP decoy LLM
commands:
  - regex: ^(.+)$
    plugin: LLMHoneypot
plugin:
  llmProvider: openai
  llmModel: "\${EXAMPLE_MODEL:-example-default}"
  host: "\${EXAMPLE_HOST}"
`,
  "ssh.yaml": `protocol: ssh
address: ":22"
description: SSH decoy
commands:
  - regex: ^(.+)$
    handler: command not found
`,
}

async function setup(opts: { legacy?: object; store?: object; env?: string | null; envMode?: number; keyVar?: string } = {}) {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  const svcDir = path.join(d, "services")
  await fs.mkdir(svcDir)
  for (const [f, y] of Object.entries(SERVICES)) await fs.writeFile(path.join(svcDir, f), y)
  const envFile = path.join(d, ".env")
  if (opts.env !== null) {
    await fs.writeFile(envFile, opts.env ?? "OTHER_SETTING=1\n")
    await fs.chmod(envFile, opts.envMode ?? 0o600)
  }
  if (opts.legacy || opts.store) await fs.writeFile(path.join(d, "llm.json"), JSON.stringify(opts.legacy ?? opts.store))
  vi.resetModules()
  vi.stubEnv("DASHBOARD_DATA_DIR", d)
  vi.stubEnv("GIDEON_SERVICES_DIR", svcDir)
  vi.stubEnv("GIDEON_ENV_FILE", envFile)
  vi.stubEnv("GIDEON_LLM_KEY_VAR", opts.keyVar)
  return {
    d,
    envFile,
    llm: await import("@/app/api/llm/route"),
    profiles: await import("@/app/api/llm/profiles/route"),
    profile: await import("@/app/api/llm/profiles/[id]/route"),
    activate: await import("@/app/api/llm/profiles/[id]/activate/route"),
    test: await import("@/app/api/llm/test/route"),
    readEnv: () => fs.readFile(envFile, "utf8"),
    readStore: async () => JSON.parse(await fs.readFile(path.join(d, "llm.json"), "utf8")) as LlmStore,
    plugin: async (f: string) => (YAML.parse(await fs.readFile(path.join(svcDir, f), "utf8")) as { plugin: Record<string, unknown> }).plugin,
    raw: (f: string) => fs.readFile(path.join(svcDir, f), "utf8"),
  }
}

const same = { "content-type": "application/json", origin: "http://localhost", "sec-fetch-site": "same-origin" }
const req = (p: string, method: string, body?: unknown) =>
  new Request(`http://localhost${p}`, { method, headers: same, body: body === undefined ? "{}" : JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
type Mut = LlmResponse & { id: string; applied: string[]; error?: string }
const body = async (r: Response | Promise<Response>) => (await (await r).json()) as Mut

describe("LLM provider profiles", () => {
  it("starts with one unsaved Default profile on the legacy key variable", async () => {
    const t = await setup()
    const g = await body(t.llm.GET())
    expect(g.stored).toBe(false)
    expect(g.profiles).toEqual([expect.objectContaining({ id: "default", name: "Default", keyVar: "OPEN_AI_SECRET_KEY", keySet: false })])
    expect(g.services.every((s) => !s.follows)).toBe(true)
  })

  it("adds a profile: key into .env under its own variable, never returned or stored in llm.json", async () => {
    const t = await setup()
    const res = await t.profiles.POST(req("/api/llm/profiles", "POST", { name: "Provider A", provider: "openai", model: "model-a", host: HOST_A, apiKey: KEY_A }))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain(KEY_A)
    const r = JSON.parse(text) as Mut
    expect(r.id).toMatch(/^[0-9a-f]{8}$/)
    const p = r.profiles.find((x) => x.id === r.id)!
    expect(p).toMatchObject({ name: "Provider A", keySet: true, keyVar: `LLM_PROFILE_${r.id.toUpperCase()}_API_KEY` })
    expect(p.keyVar).toMatch(/^[A-Z][A-Z0-9_]*_API_KEY$/)
    expect(await t.readEnv()).toBe(`OTHER_SETTING=1\n${p.keyVar}=${KEY_A}\n`)
    expect(JSON.stringify(await t.readStore())).not.toContain(KEY_A)
    // Not active yet: services untouched.
    expect(await t.raw("ssh-llm.yaml")).toBe(SERVICES["ssh-llm.yaml"])
    expect(r.applied).toEqual([])
  })

  it("activating syncs following services, keeps ${VAR} host/model and leaves the rest alone", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("/api/llm/profiles", "POST", { name: "Provider A", provider: "openai", model: "model-a", host: HOST_A, apiKey: KEY_A })))
    const keyVar = a.profiles.find((x) => x.id === a.id)!.keyVar
    const act = await body(t.activate.POST(req(`/api/llm/profiles/${a.id}/activate`, "POST"), ctx(a.id)))
    expect(act.activeProfile).toBe(a.id)
    expect(act.applied.sort()).toEqual(["http-llm.yaml", "ssh-llm.yaml"])

    const ssh = await t.plugin("ssh-llm.yaml")
    expect(ssh).toMatchObject({ llmProvider: "openai", llmModel: "model-a", host: HOST_A, openAISecretKey: `\${${keyVar}}`, prompt: "You are a build server." })
    expect(await t.raw("ssh-llm.yaml")).toContain("# keep this comment")
    expect(await t.raw("ssh-llm.yaml")).not.toContain("sk-inline-0000")

    const http = await t.plugin("http-llm.yaml")
    expect(http.llmModel).toBe("${EXAMPLE_MODEL:-example-default}")
    expect(http.host).toBe("${EXAMPLE_HOST}")
    expect(http.openAISecretKey).toBe(`\${${keyVar}}`)
    expect(act.services.find((s) => s.file === "http-llm.yaml")?.envManaged).toEqual({ host: true, model: true })
    expect(act.services.find((s) => s.file === "ssh-llm.yaml")?.envManaged).toEqual({ host: false, model: false })

    expect(await t.raw("ssh.yaml")).toBe(SERVICES["ssh.yaml"])
  })

  it("switching keeps the other profiles and their keys", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("/api/llm/profiles", "POST", { name: "Provider A", provider: "openai", model: "model-a", host: HOST_A, apiKey: KEY_A })))
    const b = await body(t.profiles.POST(req("/api/llm/profiles", "POST", { name: "Provider B", provider: "openai", model: "model-b", host: HOST_B, apiKey: KEY_B })))
    await t.activate.POST(req("", "POST"), ctx(a.id))
    const sw = await body(t.activate.POST(req("", "POST"), ctx(b.id)))
    expect(sw.profiles.map((p) => [p.name, p.keySet])).toEqual([["Default", false], ["Provider A", true], ["Provider B", true]])
    const env = await t.readEnv()
    expect(env).toContain(KEY_A)
    expect(env).toContain(KEY_B)
    expect((await t.plugin("ssh-llm.yaml")).llmModel).toBe("model-b")
    expect((await t.plugin("ssh-llm.yaml")).openAISecretKey).toBe(`\${LLM_PROFILE_${b.id.toUpperCase()}_API_KEY}`)
  })

  it("editing the active profile re-syncs; an empty key keeps the saved one", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("", "POST", { name: "Provider A", provider: "openai", model: "model-a", host: HOST_A, apiKey: KEY_A })))
    await t.activate.POST(req("", "POST"), ctx(a.id))
    const e = await body(t.profile.PUT(req("", "PUT", { name: "Renamed", provider: "openai", model: "model-a2", host: "", apiKey: "" }), ctx(a.id)))
    expect(e.applied).toContain("ssh-llm.yaml")
    const ssh = await t.plugin("ssh-llm.yaml")
    expect(ssh.llmModel).toBe("model-a2")
    expect(ssh.host).toBeUndefined() // empty host = the provider default
    expect(e.profiles.find((p) => p.id === a.id)).toMatchObject({ name: "Renamed", keySet: true })
    expect(await t.readEnv()).toContain(KEY_A)
  })

  it("editing an inactive profile doesn't touch services", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("", "POST", { name: "A", provider: "openai", model: "model-a", host: HOST_A })))
    const e = await body(t.profile.PUT(req("", "PUT", { name: "A", provider: "ollama", model: "model-x", host: "" }), ctx(a.id)))
    expect(e.applied).toEqual([])
    expect(await t.raw("ssh-llm.yaml")).toBe(SERVICES["ssh-llm.yaml"])
  })

  it("refuses to delete the active profile", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("", "POST", { name: "A", provider: "openai", model: "m", host: HOST_A, apiKey: KEY_A })))
    await t.activate.POST(req("", "POST"), ctx(a.id))
    const res = await t.profile.DELETE(req("", "DELETE"), ctx(a.id))
    expect(res.status).toBe(400)
    expect((await t.readStore()).profiles.some((p) => p.id === a.id)).toBe(true)
    expect(await t.readEnv()).toContain(KEY_A)
  })

  it("deleting a profile removes its .env line, other lines stay", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("", "POST", { name: "A", provider: "openai", model: "m", host: HOST_A, apiKey: KEY_A })))
    const b = await body(t.profiles.POST(req("", "POST", { name: "B", provider: "openai", model: "m", host: HOST_B, apiKey: KEY_B })))
    await t.activate.POST(req("", "POST"), ctx(b.id))
    const del = await t.profile.DELETE(req("", "DELETE"), ctx(a.id))
    expect(del.status).toBe(200)
    const env = await t.readEnv()
    expect(env).not.toContain(KEY_A)
    expect(env).toContain(KEY_B)
    expect(env).toContain("OTHER_SETTING=1")
    expect((await t.readStore()).profiles.map((p) => p.name)).toEqual(["Default", "B"])
    expect((await fs.stat(t.envFile)).mode & 0o777).toBe(0o600)
  })

  it.each([
    ["an existing 0600 file", 0o600 as number | null],
    ["an existing 0644 file", 0o644],
    ["a new file", null],
  ])("a key write never leaves the .env wider than 0600, not even mid-write (%s)", async (_, envMode) => {
    const t = await setup(envMode === null ? { env: null } : { envMode })
    const oldUmask = process.umask(0)
    const atRename: number[] = []
    const rename = fs.rename
    const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to) === t.envFile) atRename.push((await fs.stat(from)).mode & 0o777)
      return rename(from, to)
    })
    try {
      const a = await body(t.profiles.POST(req("", "POST", { name: "A", provider: "openai", model: "m", host: HOST_A, apiKey: KEY_A })))
      expect(a.profiles.find((p) => p.id === a.id)?.keySet).toBe(true)
      expect(atRename).toHaveLength(1)
      for (const mode of [...atRename, (await fs.stat(t.envFile)).mode & 0o777]) {
        expect(mode & 0o177).toBe(0) // nothing for group/other, no execute
      }
      expect((await fs.stat(t.envFile)).mode & 0o777).toBe(0o600)
      expect((await fs.readdir(t.d)).filter((f) => f.endsWith(".tmp"))).toEqual([])
    } finally {
      spy.mockRestore()
      process.umask(oldUmask)
    }
  })

  it("keeps a .env line that another profile still uses", async () => {
    const shared = "EXAMPLE_SHARED_API_KEY"
    const t = await setup({
      env: `${shared}=${KEY_A}\n`,
      store: {
        activeProfile: "aaaa0001",
        profiles: [
          { id: "aaaa0001", name: "One", provider: "openai", model: "m", host: "", keyVar: shared },
          { id: "aaaa0002", name: "Two", provider: "openai", model: "m", host: "", keyVar: shared },
        ],
      },
    })
    expect((await t.profile.DELETE(req("", "DELETE"), ctx("aaaa0002"))).status).toBe(200)
    expect(await t.readEnv()).toContain(`${shared}=${KEY_A}`)
  })

  it("never returns a key or a part of it: GET shows only whether it is set", async () => {
    const t = await setup({ env: `OPEN_AI_SECRET_KEY=${KEY_A}\n` })
    const res = await t.llm.GET()
    const text = await res.text()
    expect(text).not.toContain(KEY_A)
    expect(text).not.toContain(KEY_A.slice(-4))
    expect(JSON.parse(text).profiles[0]).toMatchObject({ keySet: true })
    expect(res.headers.get("cache-control")).toBe("no-store")
  })

  it.each([
    [{ name: "", provider: "openai", model: "m", host: "" }, "name"],
    [{ name: "A", provider: "openai", model: "", host: "" }, "model"],
    [{ name: "A", provider: "openai", model: "m", host: "ftp://example.com" }, "host"],
    [{ name: "A", provider: "openai", model: "m", host: "", apiKey: "line\nbreak" }, "key with a newline"],
  ] as [Record<string, string>, string][])("rejects an invalid profile (%#: %s)", async (input) => {
    const t = await setup()
    expect((await t.profiles.POST(req("", "POST", input))).status).toBe(400)
    expect(await t.readEnv()).toBe("OTHER_SETTING=1\n")
  })

  it("only accepts id/keyVar from the server, never from the request", async () => {
    const t = await setup()
    const r = await body(t.profiles.POST(req("", "POST", { name: "A", provider: "openai", model: "m", host: "", id: "evil", keyVar: "PATH" })))
    const p = r.profiles.find((x) => x.name === "A")!
    expect(p.id).not.toBe("evil")
    expect(p.keyVar).toMatch(/^LLM_PROFILE_[0-9A-F]{8}_API_KEY$/)
  })

  it("saving globals keeps the profiles and syncs rate limit / exclusions", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("", "POST", { name: "A", provider: "openai", model: "model-a", host: HOST_A })))
    await t.activate.POST(req("", "POST"), ctx(a.id))
    const g = await body(t.llm.PUT(req("/api/llm", "PUT", { global: { rateLimitEnabled: false, excluded: ["http-llm.yaml"] } })))
    expect(g.global).toMatchObject({ rateLimitEnabled: false, excluded: ["http-llm.yaml"] })
    expect(g.profiles).toHaveLength(2)
    expect((await t.plugin("ssh-llm.yaml")).rateLimitEnabled).toBeUndefined()
    expect(g.services.find((s) => s.file === "http-llm.yaml")?.follows).toBe(false)
  })
})

describe("migration of an old single-settings llm.json", () => {
  const legacy = {
    provider: "openai",
    model: "legacy-model",
    host: HOST_A,
    apiKey: "sk-legacy-0000",
    rateLimitEnabled: true,
    rateLimitRequests: 5,
    rateLimitWindowSeconds: 30,
    excluded: ["http-llm.yaml"],
  }

  it("reads it as one active Default profile on OPEN_AI_SECRET_KEY", async () => {
    const t = await setup({ legacy, env: `OPEN_AI_SECRET_KEY=${KEY_A}\n` })
    const text = await (await t.llm.GET()).text()
    expect(text).not.toContain("sk-legacy-0000")
    const g = JSON.parse(text) as LlmResponse
    expect(g.stored).toBe(true)
    expect(g.activeProfile).toBe("default")
    expect(g.profiles).toEqual([
      expect.objectContaining({ id: "default", name: "Default", provider: "openai", model: "legacy-model", host: expect.stringMatching(/^‹0\w{9}›https:\/\/llm\.example\.com$/), keyVar: "OPEN_AI_SECRET_KEY", keySet: true }),
    ])
    expect(g.global).toEqual({ rateLimitEnabled: true, rateLimitRequests: 5, rateLimitWindowSeconds: 30, excluded: ["http-llm.yaml"] })
  })

  it("uses GIDEON_LLM_KEY_VAR for the Default profile when it is a valid name", async () => {
    const t = await setup({ legacy, keyVar: "EXAMPLE_API_KEY", env: `EXAMPLE_API_KEY=${KEY_B}\n` })
    const g = await body(t.llm.GET())
    expect(g.profiles[0]).toMatchObject({ keyVar: "EXAMPLE_API_KEY", keySet: true })
  })

  it("falls back to OPEN_AI_SECRET_KEY for an invalid GIDEON_LLM_KEY_VAR", async () => {
    const t = await setup({ legacy, keyVar: "PATH" })
    expect((await body(t.llm.GET())).profiles[0].keyVar).toBe("OPEN_AI_SECRET_KEY")
  })

  it("writes the new shape on the next save and drops the stored key", async () => {
    const t = await setup({ legacy, keyVar: "EXAMPLE_API_KEY" })
    await t.llm.PUT(req("/api/llm", "PUT", { global: { rateLimitRequests: 7 } }))
    const s = await t.readStore()
    expect(s).toEqual({
      activeProfile: "default",
      profiles: [{ id: "default", name: "Default", provider: "openai", model: "legacy-model", host: HOST_A, keyVar: "EXAMPLE_API_KEY" }],
      rateLimitEnabled: true,
      rateLimitRequests: 7,
      rateLimitWindowSeconds: 30,
      excluded: ["http-llm.yaml"],
    })
    expect((await t.plugin("ssh-llm.yaml")).openAISecretKey).toBe("${EXAMPLE_API_KEY}")
  })
})

describe("test connection", () => {
  function capture() {
    const calls: { url: string; auth: string | null }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), auth: new Headers(init.headers).get("authorization") })
        return new Response(JSON.stringify({ model: "m", choices: [{ message: { content: "OK" } }] }), { status: 200 })
      }),
    )
    return calls
  }

  it("sends a saved key only to that profile's saved endpoint", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("", "POST", { name: "A", provider: "openai", model: "m", host: HOST_A, apiKey: KEY_A })))
    const calls = capture()
    const ok = await body(t.test.POST(req("/api/llm/test", "POST", { profileId: a.id })))
    expect(ok).toMatchObject({ ok: true, reply: "OK" })
    await t.test.POST(req("/api/llm/test", "POST", { profileId: a.id, settings: { provider: "openai", model: "m", host: HOST_B } }))
    expect(calls).toEqual([
      { url: HOST_A, auth: `Bearer ${KEY_A}` },
      { url: HOST_B, auth: null },
    ])
  })

  it("masks the key in whatever the provider sends back", async () => {
    const t = await setup()
    const a = await body(t.profiles.POST(req("", "POST", { name: "A", provider: "openai", model: "m", host: HOST_A, apiKey: KEY_A })))
    // The provider echoes the key it got: twice up front, and once straddling the
    // 300-character cut-off, where a mask-after-cut would leak a fragment.
    const echo = (key: string, pad: number) => `{"error":"invalid key ${key}","hint":"${key}","pad":"${"x".repeat(pad)}${key}"}`
    const cases = [
      { key: KEY_A, status: 401, send: { profileId: a.id } }, // saved key
      { key: KEY_B, status: 403, send: { settings: { provider: "openai", model: "m", host: HOST_B }, apiKey: KEY_B } }, // typed key
    ]
    for (const c of cases) {
      const head = echo(c.key, 0).indexOf('"pad"')
      for (const pad of [0, 300 - head - 15, 300 - head - 5]) {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(echo(c.key, pad), { status: c.status })))
        const text = await (await t.test.POST(req("/api/llm/test", "POST", c.send))).text()
        expect(text).not.toContain(c.key)
        expect(text).not.toMatch(/aaaa1|bbbb2|1111|2222/) // no fragment of a key's distinctive tail
        const r = JSON.parse(text) as { ok: boolean; error: string }
        expect(r.ok).toBe(false)
        expect(r.error).toContain(`HTTP ${c.status}: {"error":"invalid key ••••","hint":"••••"`)
      }
    }
    // A successful reply that echoes the key is masked too.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ model: KEY_A, choices: [{ message: { content: `OK ${KEY_A}` } }] }), { status: 200 })))
    const ok = await (await t.test.POST(req("/api/llm/test", "POST", { profileId: a.id }))).text()
    expect(ok).not.toContain(KEY_A)
    expect(JSON.parse(ok)).toMatchObject({ ok: true, reply: "OK ••••" })
  })

  it("uses a typed key for an edited endpoint", async () => {
    const t = await setup()
    const calls = capture()
    await t.test.POST(req("/api/llm/test", "POST", { settings: { provider: "openai", model: "m", host: HOST_B }, apiKey: KEY_B }))
    expect(calls).toEqual([{ url: HOST_B, auth: `Bearer ${KEY_B}` }])
  })
})

describe("dev-only mock endpoint", () => {
  const call = async (env: Record<string, string | undefined>, auth = true) => {
    vi.resetModules()
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
    const { POST } = await import("@/app/api/dev/mock-llm/route")
    return POST(new Request("http://localhost/api/dev/mock-llm", { method: "POST", headers: auth ? { authorization: "Bearer x" } : {}, body: "{}" }))
  }

  it("is 404 in a production build, even with the flag", async () => {
    expect((await call({ NODE_ENV: "production", DASHBOARD_DEV_MOCK_LLM: "1" })).status).toBe(404)
  })

  it("is 404 in development without the flag", async () => {
    expect((await call({ NODE_ENV: "development", DASHBOARD_DEV_MOCK_LLM: undefined })).status).toBe(404)
  })

  it("answers only under next dev with the flag", async () => {
    expect((await call({ NODE_ENV: "development", DASHBOARD_DEV_MOCK_LLM: "1" })).status).toBe(200)
    expect((await call({ NODE_ENV: "development", DASHBOARD_DEV_MOCK_LLM: "1" }, false)).status).toBe(401)
  })
})
