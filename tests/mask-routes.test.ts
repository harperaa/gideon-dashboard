import fs from "node:fs/promises"
import path from "node:path"
import { NextRequest } from "next/server"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AlertsConfig } from "@/lib/alerts/types"
import type { FtpFile } from "@/lib/decoys/content"
import type { ExposureResponse } from "@/lib/exposure"
import type { InfraState, OpenedSpec } from "@/lib/infra/spec"
import type { LlmResponse } from "@/lib/llm"
import { shown } from "@/lib/mask"
import type { PersonaState } from "@/lib/personas/types"
import { proxy } from "@/proxy"
import type { ServiceFile } from "@/lib/types"
import { DOMAIN, EMAIL, FILES, HOST, PRIVATE, SECRET, setupMasked, USER, V4, V6, type Masked } from "./mask-fixture"

// What the configuration routes send holds masks instead of the real values; what comes
// back unchanged keeps the stored value, and what was edited replaces it.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

// The first setup compiles every route.
vi.setConfig({ hookTimeout: 60_000 })

let base: string
let m: Masked
beforeAll(async () => {
  await fs.mkdir(path.join(process.cwd(), ".tmp"), { recursive: true })
  base = await fs.mkdtemp(path.join(process.cwd(), ".tmp", "mask-routes-"))
})
afterAll(() => fs.rm(base, { recursive: true, force: true }))
beforeEach(async () => {
  m = await setupMasked(base)
})
afterEach(() => {
  // Holds for every answer in every test.
  for (const text of m.sent) for (const v of PRIVATE) expect(text).not.toContain(v)
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

type Service = ServiceFile & { raw: string }
type Core = { config: Record<string, unknown>; raw: string; path: string }
type Lists = Record<string, string[]>
const all = async () => Object.fromEntries(await Promise.all(FILES.map(async (f) => [f, await m.read(f)])))

describe("what is sent", () => {
  it.each([
    ["/api/config/core", ["….log", "***.***.***.42:2113", "[****:…:1a2b]:2112", "https://****.net", "c***@***"]],
    ["/api/config/services", ["***.***.***.42:8080", "http://***.***.***.42:11434", "****.net", "….pem"]],
    ["/api/config/services/web.yaml", ["***.***.***.42/24", "Location: https://****.net"]],
    ["/api/config/services/files.yaml", ["/etc/****.conf", "server ***.***.***.42 ****:…:1a2b c***@***"]],
    ["/api/config/services/agent.yaml", ["Asks ****.net", "connected to ****:…:1a2b"]],
    ["/api/config/persona", ["****.net"]],
    ["/api/config/otx", []],
    ["/api/config/opencti", []],
    ["/api/config/bait", []],
    ["/api/config/decoys", []],
    ["/api/infrastructure", []],
    ["/api/infrastructure/lab.yaml", ["/****.net/passwords.txt", "c***@***", "…yops", "…onas"]],
    ["/api/alerts", ["Traffic from ***.***.***.42", "https://****.net", "https://api.example.com", "••••", "…6543"]],
    ["/api/llm", ["Box ***.***.***.42", "http://***.***.***.42:11434", "https://****.net"]],
    ["/api/exposure", ["***.***.***.42:8080", "Edge ***.***.***.42 (****.net)"]],
    ["/api/purge/identifiers", ["***.***.***.42", "****:…:1a2b", "…yops", "….net"]],
  ])("GET %s", async (url, masks) => {
    const res = await m.call(url)
    expect(res.status).toBe(200)
    const text = shown(await res.text())
    for (const mask of masks) expect(text).toContain(mask)
  })

  it("covers every configuration route", async () => {
    const api = path.join(process.cwd(), "src/app/api")
    const found: string[] = []
    for (const area of ["config", "alerts", "llm", "infrastructure", "exposure", "purge/identifiers"]) {
      for (const e of await fs.readdir(path.join(api, area), { withFileTypes: true, recursive: true })) {
        if (e.name === "route.ts") found.push(`/api/${path.relative(api, e.parentPath).split(path.sep).join("/")}`)
      }
    }
    // The history is not configuration: it shows what fired.
    const checked = found.filter((r) => r !== "/api/alerts/history")
    expect(checked.length).toBe(m.routes.length)
    for (const route of checked) expect(m.routes.some(([p]) => p.test(route.replace(/\[\w+\]/, "x"))), route).toBe(true)
  })
})

describe("a service whose description is masked", () => {
  const get = async (route: Promise<unknown>, url: string) => {
    const { GET } = (await route) as { GET: (req: NextRequest) => Promise<Response> }
    return (await GET(new NextRequest(`http://localhost${url}`))).json()
  }

  it("has its activity by file, without any description", async () => {
    const { body } = await m.json("/api/config/services/activity")
    expect(body).toEqual({ "web.yaml": { count: 1, ips: 1, lastSeen: expect.any(String), spark: expect.any(Array), unknown: expect.any(Number) } })
  })

  it("filters Sessions and Events by file, and still by description", async () => {
    for (const service of ["web.yaml", `Front of ${HOST}`]) {
      const query = `range=all&service=${encodeURIComponent(service)}`
      for (const view of ["attackers", "sessions"]) {
        const threads = await get(import("@/app/api/threads/route"), `/api/threads?${query}&view=${view}`)
        expect(threads.items.map((a: { ip: string }) => a.ip)).toEqual(["203.0.113.10"])
      }
      const thread = await get(import("@/app/api/threads/attacker/route"), `/api/threads/attacker?${query}&ip=203.0.113.10`)
      expect(thread.lanes).toHaveLength(1)
      const events = await get(import("@/app/api/events/route"), `/api/events?${query}`)
      expect(events.items.map((e: { ID: string }) => e.ID)).toEqual(["req-1"])
    }
    for (const service of ["files.yaml", "missing.yaml", "../web.yaml"]) {
      expect((await get(import("@/app/api/threads/route"), `/api/threads?range=all&service=${service}`)).items).toEqual([])
    }
  })
})

describe("the reveal route", () => {
  const ask = (text: unknown) => m.json<{ value?: string; error?: string }>("/api/config/reveal", "POST", { text })

  it("gives the real value of one field, uncached", async () => {
    const { body } = await m.json<Service>("/api/config/services/web.yaml")
    const res = await m.call("/api/config/reveal", { method: "POST", body: JSON.stringify({ text: body.config!.address }) })
    expect(await res.json()).toEqual({ value: `${V4}:8080` })
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect((await ask(body.config!.description)).body.value).toBe(`Front of ${HOST}`)
  })

  it("never gives a secret", async () => {
    const alerts = (await m.json<AlertsConfig>("/api/alerts")).body
    const llm = (await m.json<LlmResponse>("/api/llm")).body
    const [hook] = alerts.channels
    for (const text of [hook.url, hook.secret, hook.headers!.Authorization, llm.profiles[1].host, "<redacted>", SECRET, V4, "***.***.***.42", undefined]) {
      const r = await ask(text)
      expect(r.status).toBe(404)
      expect(JSON.stringify(r.body)).not.toContain(SECRET)
    }
  })

  it("refuses other sites, other content types and too many requests, and is behind the login", async () => {
    const [, , route] = m.routes.find(([p]) => p.test("/api/config/reveal"))!
    const post = (headers: Record<string, string>) =>
      route.POST(new Request("http://localhost/api/config/reveal", { method: "POST", headers, body: "{}" }), { params: Promise.resolve({}) })
    const same = { origin: "http://localhost", "sec-fetch-site": "same-origin" }
    expect((await post({ origin: "https://evil.example.com", "sec-fetch-site": "cross-site", "content-type": "application/json" })).status).toBe(403)
    expect((await post({ ...same, "content-type": "text/plain" })).status).toBe(415)
    const codes: number[] = []
    for (let i = 0; i < 31; i++) codes.push((await post({ ...same, "content-type": "application/json" })).status)
    expect(codes.slice(0, 30).every((c) => c === 404)).toBe(true)
    expect(codes[30]).toBe(429)

    vi.stubEnv("DASHBOARD_USER", "admin")
    vi.stubEnv("DASHBOARD_PASSWORD", "pw")
    expect(proxy(new NextRequest("http://localhost/api/config/reveal", { method: "POST" })).status).toBe(401)
  })
})

describe("saving without an edit", () => {
  it("keeps every stored value, on every page", async () => {
    const before = await all()
    const ok = async (url: string, method: string, body: unknown) => expect((await m.json(url, method, body)).body, url).not.toHaveProperty("error")

    const core = (await m.json<Core>("/api/config/core")).body
    await ok("/api/config/core", "PUT", { config: core.config })
    await ok("/api/config/core", "PUT", { raw: core.raw })
    for (const file of ["web.yaml", "files.yaml", "agent.yaml"]) {
      const s = (await m.json<Service>(`/api/config/services/${file}`)).body
      await ok(`/api/config/services/${file}`, "PUT", { config: s.config })
      await ok(`/api/config/services/${file}`, "PUT", { raw: s.raw })
    }
    const files = (await m.json<Service>("/api/config/services/files.yaml")).body.config!.ftp!.files
    await ok("/api/config/services/files.yaml/content", "PUT", { files, base: files })
    const { spec } = (await m.json<OpenedSpec>("/api/infrastructure/lab.yaml")).body
    await ok("/api/infrastructure", "POST", { file: "lab.yaml", spec, overwrite: true })
    await ok("/api/alerts", "PUT", (await m.json("/api/alerts")).body)
    await ok("/api/purge/identifiers", "PUT", (await m.json<{ lists: Lists }>("/api/purge/identifiers")).body.lists)
    const llm = (await m.json<LlmResponse>("/api/llm")).body
    for (const { id, name, provider, model, host } of llm.profiles) await ok(`/api/llm/profiles/${id}`, "PUT", { name, provider, model, host })
    await ok("/api/llm", "PUT", { global: llm.global })

    expect(await all()).toEqual(before)
    expect(await m.text("gideon.yaml")).toContain(`# Runs on ${HOST} (${V4}), ask ${EMAIL}`)
  })

  it("keeps the values around an edited one", async () => {
    const before = await all()
    const core = (await m.json<Core>("/api/config/core")).body
    const c = core.config as { core: { logging: { debug: boolean } } }
    c.core.logging.debug = true
    expect((await m.json("/api/config/core", "PUT", { config: c })).status).toBe(200)
    before["gideon.yaml"].core.logging.debug = true
    expect(await all()).toEqual(before)
  })
})

describe("saving a mask without its ID", () => {
  it("is refused on every page, and changes nothing", async () => {
    const before = await all()
    const mask = "***.***.***.42"
    const refused = async (url: string, method: string, body: unknown) => {
      const r = await m.json<{ error?: string }>(url, method, body)
      expect(r.status, url).toBe(400)
      expect(r.body.error, url).toMatch(/masked value can't be restored/)
    }
    const core = (await m.json<Core>("/api/config/core")).body
    await refused("/api/config/core", "PUT", { raw: shown(core.raw) })
    await refused("/api/config/core", "PUT", { config: { core: { logging: { logsPath: "….log" } } } })
    const web = (await m.json<Service>("/api/config/services/web.yaml")).body
    await refused("/api/config/services/web.yaml", "PUT", { config: { ...web.config, address: `${mask}:8080` } })
    await refused("/api/config/services/web.yaml", "PUT", { raw: shown(web.raw) })
    await refused("/api/config/services", "POST", { file: "new.yaml", config: { ...web.config, plugin: undefined, description: "****.net" } })
    const files = (await m.json<Service>("/api/config/services/files.yaml")).body.config!.ftp!.files as FtpFile[]
    await refused("/api/config/services/files.yaml/content", "PUT", { base: files, files: [{ ...files[0], content: mask }] })
    await refused("/api/config/persona", "PUT", { name: "****.net" })
    await refused("/api/infrastructure", "POST", { file: "new.yaml", spec: { apiVersion: "v1", modules: [{ module: "wordpress", banner: mask }] } })
    const alerts = (await m.json<AlertsConfig>("/api/alerts")).body
    await refused("/api/alerts", "PUT", { ...alerts, rules: [{ ...alerts.rules[0], conditions: [{ field: "SourceIp", op: "eq", value: mask }] }] })
    await refused("/api/alerts", "PUT", { ...alerts, channels: [{ ...alerts.channels[0], url: "https://****.net" }] })
    // A secret of another channel.
    await refused("/api/alerts", "PUT", { ...alerts, channels: [{ ...alerts.channels[1], url: alerts.channels[0].url }] })
    await refused("/api/llm/profiles", "POST", { name: "New", provider: "openai", model: "m", host: `http://${mask}:11434` })
    await refused("/api/llm/profiles/aaaa0001", "PUT", { name: "New", provider: "openai", model: "m", host: "https://****.net" })
    await refused("/api/purge/identifiers", "PUT", { ips: [mask], usernames: [], userAgents: [], strings: [] })
    expect(await all()).toEqual(before)
  })
})

describe("saving an edit", () => {
  const NEW_V4 = [10, 66, 7, 43].join(".")

  it("writes the new value of a core setting and of a service", async () => {
    const { config } = (await m.json<{ config: { core: { tracings: { liveEvents: { listenAddress: string } } } } }>("/api/config/core")).body
    config.core.tracings.liveEvents.listenAddress =`${NEW_V4}:2113`
    const r = await m.json<Core>("/api/config/core", "PUT", { config })
    expect(shown(JSON.stringify(r.body.config))).toContain("***.***.***.43:2113")
    const core = (await m.read("gideon.yaml")).core
    expect(core.tracings.liveEvents).toEqual({ enabled: true, listenAddress: `${NEW_V4}:2113`, bearerToken: SECRET })

    const web = (await m.json<Service>("/api/config/services/web.yaml")).body
    await m.json("/api/config/services/web.yaml", "PUT", { config: { ...web.config, address: `${NEW_V4}:80` } })
    expect(await m.read("services/web.yaml")).toMatchObject({ address: `${NEW_V4}:80`, description: `Front of ${HOST}` })
    // In the text, only a part changes.
    const { raw } = (await m.json<Service>("/api/config/services/web.yaml")).body
    await m.json("/api/config/services/web.yaml", "PUT", { raw: raw.replace("Front of", "Back of") })
    expect(await m.text("services/web.yaml")).toContain(`description: Back of ${HOST}`)
  })

  it("writes new bait, next to what was masked", async () => {
    const { config } = (await m.json<Service>("/api/config/services/files.yaml")).body
    const files = config!.ftp!.files as FtpFile[]
    const put = await m.json("/api/config/services/files.yaml/content", "PUT", { base: files, files: [files[0], { ...files[1], content: `at ${NEW_V4}` }] })
    expect(put.status).toBe(200)
    expect((await m.read("services/files.yaml")).ftp.files).toEqual([
      { path: `/etc/${HOST}.conf`, content: `server ${V4} ${V6} ${EMAIL}` },
      { path: "/readme.txt", content: `at ${NEW_V4}` },
    ])
    const web = (await m.json<Service>("/api/config/services/web.yaml")).body.config!
    const [first] = web.commands!
    const edit = { rule: 0, regex: first.regex, was: first.handler, handler: `new ${EMAIL}` }
    expect((await m.json("/api/config/services/web.yaml/content", "PUT", { responses: [edit] })).status).toBe(200)
    expect((await m.read("services/web.yaml")).commands[0].handler).toBe(`new ${EMAIL}`)
  })

  it("writes a new spec value and the persona", async () => {
    const { spec } = (await m.json<OpenedSpec>("/api/infrastructure/lab.yaml")).body
    spec.modules![0].bait![0].path = `/${NEW_V4}/a.txt`
    expect((await m.json("/api/infrastructure", "POST", { file: "lab.yaml", spec, overwrite: true })).status).toBe(200)
    const saved = await m.read("specs/lab.yaml")
    expect(saved.modules[0].bait[0].path).toBe(`/${NEW_V4}/a.txt`)
    expect(saved.canaries[0].label).toBe(EMAIL)
    expect(saved.persona.overrides.domain).toBe(DOMAIN)

    const state = (await m.json<PersonaState>("/api/config/persona")).body
    expect(shown(state.name)).toBe("****.net")
    expect(state.overrides).toEqual(["domain"])
  })

  it("writes new alert, LLM and purge values", async () => {
    const alerts = (await m.json<AlertsConfig>("/api/alerts")).body
    alerts.rules[0].conditions[0].value = NEW_V4
    alerts.channels[0].name = "Renamed"
    alerts.channels[1].url = `https://api.example.com/bot${SECRET}-2/sendMessage`
    expect((await m.json("/api/alerts", "PUT", alerts)).status).toBe(200)
    const saved = (await m.read("alerts.json")) as AlertsConfig
    expect(saved.rules[0].conditions.map((c) => c.value)).toEqual([NEW_V4, USER, `^https://${HOST.replaceAll(".", "\\.")}/`])
    expect(saved.channels[0]).toMatchObject({ name: "Renamed", url: `https://${HOST}/hooks/${SECRET}?key=${SECRET}`, headers: { Authorization: `Bearer ${SECRET}` } })
    expect(saved.channels[1]).toMatchObject({ url: `https://api.example.com/bot${SECRET}-2/sendMessage`, chatId: "-1009876543" })

    const [box] = (await m.json<LlmResponse>("/api/llm")).body.profiles
    await m.json("/api/llm/profiles/aaaa0001", "PUT", { name: box.name, provider: "ollama", model: "other", host: `http://${NEW_V4}:11434/api/chat` })
    expect((await m.read("llm.json")).profiles[0]).toMatchObject({ name: `Box ${V4}`, model: "other", host: `http://${NEW_V4}:11434/api/chat` })

    const { lists } = (await m.json<{ lists: Lists }>("/api/purge/identifiers")).body
    await m.json("/api/purge/identifiers", "PUT", { ...lists, ips: [...lists.ips, NEW_V4] })
    expect(await m.read("own.purge.yaml")).toMatchObject({ ips: [V4, V6, NEW_V4], usernames: [USER] })
  })
})

describe("masks and secrets of a saved entry", () => {
  it("does not send the headers of a channel to a new URL", async () => {
    const [hook] = (await m.json<AlertsConfig>("/api/alerts")).body.channels
    const fetched = vi.fn(async () => new Response("ok"))
    vi.stubGlobal("fetch", fetched)
    const r = await m.json<{ error: string }>("/api/alerts/test-channel", "POST", { ...hook, url: "https://other.example.com/x" })
    expect(r.status).toBe(400)
    expect(r.body.error).toMatch(/enter the header values again/)
    expect(fetched).not.toHaveBeenCalled()
    // Unchanged, the test goes to the real address.
    expect((await m.json("/api/alerts/test-channel", "POST", hook)).status).toBe(200)
    expect(String((fetched.mock.calls as unknown[][])[0][0])).toBe(`https://${HOST}/hooks/${SECRET}?key=${SECRET}`)
  })

  it("tests an LLM profile at its real address, and masks what it answers", async () => {
    const [box] = (await m.json<LlmResponse>("/api/llm")).body.profiles
    const fetched = vi.fn(async () => {
      throw new Error(`connect ECONNREFUSED ${V4}:11434`)
    })
    vi.stubGlobal("fetch", fetched)
    const { provider, model, host } = box
    const r = await m.json("/api/llm/test", "POST", { profileId: box.id, settings: { provider, model, host } })
    expect(String((fetched.mock.calls as unknown[][])[0][0])).toBe(`http://${V4}:11434/api/chat`)
    expect(r.body.ok).toBe(false)
  })

  it("does not name masked values in an error", async () => {
    const alerts = (await m.json<AlertsConfig>("/api/alerts")).body
    alerts.rules[0].conditions.push({ field: "Command", op: "regex", value: "(" })
    const r = await m.json<{ error: string }>("/api/alerts", "PUT", alerts)
    expect(r.status).toBe(400)
    expect(r.body.error).toContain("Traffic from ***.***.***.42")
  })

  it("masks the listeners but keeps how they are bound, and the checks", async () => {
    const { listeners } = (await m.json<ExposureResponse>("/api/exposure")).body
    const live = listeners.find((l) => l.bind.port === 2113)!
    expect(live.bind.kind).toBe("specific")
    expect(live.problems.length).toBeGreaterThan(0)
    const state = (await m.json<InfraState>("/api/infrastructure")).body
    expect(state.listeners.flatMap((l) => l.ports.map(([p]) => p))).toContain(8080)
  })
})
