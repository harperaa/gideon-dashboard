import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import {
  DEFAULT_ENDPOINTS,
  DEFAULT_GLOBAL,
  DEFAULT_LLM,
  KEY_VAR_RE,
  profileKeyVar,
  usesLlm,
  type LlmGlobal,
  type LlmProfile,
  type LlmProfileInput,
  type LlmProvider,
  type LlmResponse,
  type LlmSettings,
  type LlmStore,
} from "@/lib/llm"
import type { ServiceConfig } from "@/lib/types"
import { st } from "./lang"
import { atomicWrite, listServices, readService, writeService } from "./config"
import { gideonEnv } from "./paths"
import { hideSecretUrl } from "./secrets"

const DIR = process.env.DASHBOARD_DATA_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "data")
const SETTINGS_FILE = path.join(/*turbopackIgnore: true*/ DIR, "llm.json")
/**
 * gideon's .env. When set, each profile's API key is kept there under the profile's
 * keyVar (never in llm.json or service YAML) and services reference the active one as
 * openAISecretKey: "${<keyVar>}".
 */
const ENV_FILE = gideonEnv("ENV_FILE")
/**
 * Key variable of the pre-profiles single setting, used for the migrated "Default"
 * profile. GIDEON_LLM_KEY_VAR picks another name (gideon resolves "${NAME}" references
 * for OPEN_AI_SECRET_KEY and *_API_KEY); default OPEN_AI_SECRET_KEY.
 */
const ENV_KEY = (() => {
  const name = gideonEnv("LLM_KEY_VAR")?.trim()
  return name && KEY_VAR_RE.test(name) ? name : "OPEN_AI_SECRET_KEY"
})()
/** A "${VAR}" (or "${VAR:-default}") reference, resolved by gideon from its environment. */
const isEnvRef = (v: unknown) => typeof v === "string" && /^\$\{[A-Za-z0-9_]+(:-[^}]*)?\}$/.test(v.trim())

const MAX_PROFILES = 20
const DEFAULT_ID = "default"

// ---- llm.json -----------------------------------------------------------------

const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : d)

function cleanGlobal(g: Partial<LlmGlobal>): LlmGlobal {
  return {
    rateLimitEnabled: g.rateLimitEnabled === undefined ? DEFAULT_GLOBAL.rateLimitEnabled : !!g.rateLimitEnabled,
    rateLimitRequests: num(g.rateLimitRequests, DEFAULT_GLOBAL.rateLimitRequests),
    rateLimitWindowSeconds: num(g.rateLimitWindowSeconds, DEFAULT_GLOBAL.rateLimitWindowSeconds),
    excluded: Array.isArray(g.excluded) ? g.excluded.map(String) : [],
  }
}

const provider = (v: unknown): LlmProvider => (v === "ollama" ? "ollama" : "openai")

/** A profile as read from disk; ids / key variables that fail validation are dropped. */
function storedProfile(p: Partial<LlmProfile>): LlmProfile | null {
  const id = String(p.id ?? "")
  const keyVar = String(p.keyVar ?? "")
  if (!/^[a-z0-9]{1,32}$/.test(id) || !KEY_VAR_RE.test(keyVar)) return null
  return {
    id,
    name: String(p.name ?? "").slice(0, 80) || id,
    provider: provider(p.provider),
    model: String(p.model ?? ""),
    host: String(p.host ?? ""),
    keyVar,
  }
}

/** The pre-profiles shape: { provider, model, host, rateLimit…, excluded }. */
function migrate(legacy: Record<string, unknown>): LlmStore {
  const s = { ...DEFAULT_LLM, ...legacy } as LlmSettings
  return {
    activeProfile: DEFAULT_ID,
    profiles: [{ id: DEFAULT_ID, name: "Default", provider: provider(s.provider), model: String(s.model), host: String(s.host ?? ""), keyVar: ENV_KEY }],
    ...cleanGlobal(s),
  }
}

async function readStore(): Promise<LlmStore | null> {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(await fs.readFile(SETTINGS_FILE, "utf8"))
  } catch {
    return null
  }
  if (!raw || typeof raw !== "object") return null
  delete raw.apiKey // written by early versions; ignored and dropped on the next save
  if (!Array.isArray(raw.profiles)) return migrate(raw)
  const profiles = (raw.profiles as Partial<LlmProfile>[]).map(storedProfile).filter((p): p is LlmProfile => !!p)
  if (!profiles.length) return null
  const active = profiles.some((p) => p.id === raw.activeProfile) ? String(raw.activeProfile) : profiles[0].id
  return { activeProfile: active, profiles, ...cleanGlobal(raw as Partial<LlmGlobal>) }
}

/** Before the first save: one unsaved "Default" profile with the built-in defaults. */
function virtualStore(): LlmStore {
  return migrate({})
}

async function writeStore(store: LlmStore) {
  const out: LlmStore = {
    activeProfile: store.activeProfile,
    profiles: store.profiles.map(({ id, name, provider, model, host, keyVar }) => ({ id, name, provider, model, host, keyVar })),
    ...cleanGlobal(store),
  }
  await fs.mkdir(DIR, { recursive: true })
  await atomicWrite(SETTINGS_FILE, JSON.stringify(out, null, 2) + "\n")
}

const activeOf = (s: LlmStore) => s.profiles.find((p) => p.id === s.activeProfile) ?? s.profiles[0]

/** Effective settings a following service gets from the store. */
function effective(store: LlmStore): LlmSettings {
  const p = activeOf(store)
  return { ...cleanGlobal(store), provider: p.provider, model: p.model, host: p.host, keyVar: p.keyVar }
}

/** Serialises read-modify-write cycles on llm.json and .env. */
let chain: Promise<unknown> = Promise.resolve()
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => {})
  return run
}

// ---- .env handling ---------------------------------------------------------------

function parseEnvValue(raw: string) {
  const v = raw.trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1)
  return v
}

async function readEnvLines(): Promise<string[]> {
  if (!ENV_FILE) return []
  return (await fs.readFile(ENV_FILE, "utf8").catch(() => "")).split("\n")
}

async function readEnvKey(name: string): Promise<string> {
  const line = (await readEnvLines()).find((l) => l.startsWith(`${name}=`))
  return line ? parseEnvValue(line.slice(name.length + 1)) : ""
}

async function writeEnvLines(lines: string[]) {
  if (!ENV_FILE) throw new Error(st("未配置 GIDEON_ENV_FILE"))
  // Keep the existing file's mode, capped at 0600 (0600 for a new file). It is set on
  // the temp file before the rename, so the keys are never readable by others, even
  // for a moment or after a crash mid-write.
  const mode = (await fs.stat(ENV_FILE).catch(() => null))?.mode ?? 0o600
  await atomicWrite(ENV_FILE, lines.join("\n"), mode & 0o600)
}

async function writeEnvKey(name: string, key: string) {
  if (!ENV_FILE) throw new Error(st("未配置 GIDEON_ENV_FILE"))
  if (!KEY_VAR_RE.test(name)) throw new Error(st("无效的变量名"))
  if (/[\r\n]/.test(key)) throw new Error(st("API Key 不能包含换行"))
  const value = /^[A-Za-z0-9_\-.:/+=]+$/.test(key) ? key : `'${key.replace(/'/g, "")}'`
  const lines = await readEnvLines()
  const i = lines.findIndex((l) => l.startsWith(`${name}=`))
  if (i >= 0) lines[i] = `${name}=${value}`
  else lines.splice(lines.at(-1) === "" ? lines.length - 1 : lines.length, 0, `${name}=${value}`)
  if (lines.at(-1) !== "") lines.push("")
  await writeEnvLines(lines)
}

async function removeEnvKey(name: string) {
  if (!ENV_FILE) return
  const lines = await readEnvLines()
  const kept = lines.filter((l) => !l.startsWith(`${name}=`))
  if (kept.length !== lines.length) await writeEnvLines(kept)
}

const hint = (k: string) => (k ? `••••${k.slice(-4)}` : null)

// ---- sync into service YAML ------------------------------------------------------

/**
 * Rewrites one service's plugin block to the active profile + global settings, editing
 * the YAML document in place so comments and formatting elsewhere are preserved.
 * Returns the content unchanged when the service doesn't follow the global settings.
 */
export async function applyGlobalLlm(file: string, content: string, settings?: LlmSettings | null): Promise<string> {
  let s = settings
  if (s === undefined) {
    const store = await readStore()
    s = store ? effective(store) : null
  }
  if (!s || s.excluded.includes(file)) return content
  const doc = YAML.parseDocument(content)
  if (doc.errors.length || !usesLlm(doc.toJS() as ServiceConfig)) return content

  const p = (k: string) => ["plugin", k]
  // A "${VAR}" host or model is supplied by gideon's environment: keep it, so a
  // save on this page never replaces (or deletes) an environment-managed value.
  const envManaged = (k: string) => isEnvRef(doc.getIn(p(k)))
  doc.setIn(p("llmProvider"), s.provider)
  if (!envManaged("llmModel")) doc.setIn(p("llmModel"), s.model)
  if (!envManaged("host")) {
    if (s.host) doc.setIn(p("host"), s.host)
    else doc.deleteIn(p("host"))
  }
  if (s.rateLimitEnabled) {
    doc.setIn(p("rateLimitEnabled"), true)
    doc.setIn(p("rateLimitRequests"), s.rateLimitRequests)
    doc.setIn(p("rateLimitWindowSeconds"), s.rateLimitWindowSeconds)
  } else {
    for (const k of ["rateLimitEnabled", "rateLimitRequests", "rateLimitWindowSeconds"]) doc.deleteIn(p(k))
  }
  // With keys in .env, reference the active profile's variable instead of inlining a
  // key: gideon resolves "${<keyVar>}" at runtime. A key is never written into
  // service YAML: without ENV_FILE, openAISecretKey is left as it is.
  const keyVar = s.keyVar && KEY_VAR_RE.test(s.keyVar) ? s.keyVar : ENV_KEY
  if (ENV_FILE) doc.setIn(p("openAISecretKey"), `\${${keyVar}}`)
  return doc.toString({ lineWidth: 0 })
}

/** Writes the effective settings into every following service; returns the files changed. */
async function syncServices(settings: LlmSettings) {
  const applied: string[] = []
  for (const svc of await listServices()) {
    if (!usesLlm(svc.config) || settings.excluded.includes(svc.file)) continue
    const cur = await readService(svc.file)
    if (!cur) continue
    const next = await applyGlobalLlm(svc.file, cur.raw, settings)
    if (next !== cur.raw) {
      await writeService(svc.file, { raw: next }, { trusted: true })
      applied.push(svc.file)
    }
  }
  return applied
}

// ---- API surface ---------------------------------------------------------------

export async function getLlm(): Promise<LlmResponse> {
  const saved = await readStore()
  const store = saved ?? virtualStore()
  const settings = effective(store)
  const envLines = await readEnvLines()
  const keyOf = (name: string) => {
    const line = envLines.find((l) => l.startsWith(`${name}=`))
    return line ? parseEnvValue(line.slice(name.length + 1)) : ""
  }
  const services = (await listServices())
    .filter((s) => usesLlm(s.config))
    .map((s) => ({
      file: s.file,
      enabled: s.enabled,
      description: s.config?.description,
      follows: !!saved && !settings.excluded.includes(s.file),
      provider: s.config?.plugin?.llmProvider,
      model: s.config?.plugin?.llmModel,
      host: typeof s.config?.plugin?.host === "string" ? hideSecretUrl(s.config.plugin.host) : undefined,
      inlineKey: !!s.config?.plugin?.openAISecretKey && !isEnvRef(s.config.plugin.openAISecretKey),
      envManaged: { host: isEnvRef(s.config?.plugin?.host), model: isEnvRef(s.config?.plugin?.llmModel) },
    }))
  return {
    stored: !!saved,
    activeProfile: store.activeProfile,
    profiles: store.profiles.map((p) => {
      const key = ENV_FILE ? keyOf(p.keyVar) : ""
      return { ...p, keySet: !!key, keyHint: hint(key) }
    }),
    global: cleanGlobal(store),
    settings,
    keyStore: ENV_FILE ? "env" : "yaml",
    services,
  }
}

function cleanProfileInput(input: Partial<LlmProfileInput>) {
  const name = String(input.name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim()
  if (!name) throw new Error(st("请填写配置名称"))
  if (name.length > 80) throw new Error(st("配置名称过长"))
  const model = String(input.model ?? "").trim()
  if (!model) throw new Error(st("请填写模型名称"))
  if (model.length > 200 || /[\s]/.test(model)) throw new Error(st("模型名称无效"))
  const host = String(input.host ?? "").trim()
  if (host && (!/^https?:\/\/\S+$/.test(host) || host.length > 500)) throw new Error(st("接口地址需以 http:// 或 https:// 开头"))
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : ""
  return { name, provider: provider(input.provider), model, host, apiKey }
}

/** Global settings (rate limit, exclusions) and, for older clients, a key for the active profile. */
export async function saveLlm(input: { global?: Partial<LlmGlobal>; settings?: Partial<LlmGlobal>; apiKey?: string | null }) {
  return locked(async () => {
    const store = (await readStore()) ?? virtualStore()
    const newKey = input.apiKey?.trim()
    // Keys go to ENV_FILE only; never into llm.json or service YAML (throws without ENV_FILE).
    if (newKey) await writeEnvKey(activeOf(store).keyVar, newKey)
    const next: LlmStore = { ...store, ...cleanGlobal({ ...store, ...(input.global ?? input.settings) }) }
    await writeStore(next)
    return { applied: await syncServices(effective(next)), keyChanged: !!newKey }
  })
}

export async function createProfile(input: Partial<LlmProfileInput>) {
  return locked(async () => {
    const store = (await readStore()) ?? virtualStore()
    if (store.profiles.length >= MAX_PROFILES) throw new Error(st("配置数量已达上限"))
    const p = cleanProfileInput(input)
    let id = ""
    do id = randomBytes(4).toString("hex")
    while (store.profiles.some((x) => x.id === id))
    const profile: LlmProfile = { id, name: p.name, provider: p.provider, model: p.model, host: p.host, keyVar: profileKeyVar(id) }
    if (p.apiKey) await writeEnvKey(profile.keyVar, p.apiKey)
    await writeStore({ ...store, profiles: [...store.profiles, profile] })
    return { id, applied: [] as string[], keyChanged: !!p.apiKey }
  })
}

export async function updateProfile(id: string, input: Partial<LlmProfileInput>) {
  return locked(async () => {
    const store = (await readStore()) ?? virtualStore()
    const cur = store.profiles.find((x) => x.id === id)
    if (!cur) throw new Error(st("配置不存在"))
    const p = cleanProfileInput(input)
    if (p.apiKey) await writeEnvKey(cur.keyVar, p.apiKey)
    const next: LlmStore = {
      ...store,
      profiles: store.profiles.map((x) => (x.id === id ? { ...x, name: p.name, provider: p.provider, model: p.model, host: p.host } : x)),
    }
    await writeStore(next)
    // Only the active profile is written into services.
    const applied = next.activeProfile === id ? await syncServices(effective(next)) : []
    return { id, applied, keyChanged: !!p.apiKey }
  })
}

export async function activateProfile(id: string) {
  return locked(async () => {
    const store = (await readStore()) ?? virtualStore()
    if (!store.profiles.some((x) => x.id === id)) throw new Error(st("配置不存在"))
    const next = { ...store, activeProfile: id }
    await writeStore(next)
    return { id, applied: await syncServices(effective(next)), keyChanged: false }
  })
}

export async function deleteProfile(id: string) {
  return locked(async () => {
    const store = await readStore()
    const cur = store?.profiles.find((x) => x.id === id)
    if (!store || !cur) throw new Error(st("配置不存在"))
    if (store.activeProfile === id) throw new Error(st("不能删除正在使用的配置"))
    const profiles = store.profiles.filter((x) => x.id !== id)
    await writeStore({ ...store, profiles })
    // The key line goes too, unless another profile shares the variable.
    if (!profiles.some((x) => x.keyVar === cur.keyVar)) await removeEnvKey(cur.keyVar)
    return { id, applied: [] as string[], keyChanged: false }
  })
}

/**
 * Sends a one-line prompt through a profile's endpoint to check model + key. The saved
 * key is only sent to the profile's saved endpoint; testing an edited endpoint needs
 * the key to be typed again.
 */
/** Masks every occurrence of the key in text that came back from the provider. */
function redactKey(text: string, key: string): string {
  return key ? text.split(key).join("••••") : text
}

export async function testLlm(input: {
  profileId?: string
  settings?: Partial<Pick<LlmProfile, "provider" | "model" | "host">>
  apiKey?: string | null
}) {
  const store = (await readStore()) ?? virtualStore()
  const saved = store.profiles.find((p) => p.id === input.profileId) ?? (input.profileId ? undefined : activeOf(store))
  const s = {
    provider: provider(input.settings?.provider ?? saved?.provider),
    model: String(input.settings?.model ?? saved?.model ?? DEFAULT_LLM.model),
    host: String(input.settings?.host ?? saved?.host ?? "").trim(),
  }
  const sameEndpoint = !!saved && saved.host === s.host && saved.provider === s.provider
  const key = input.apiKey?.trim() || (sameEndpoint && ENV_FILE ? await readEnvKey(saved.keyVar) : "")
  const url = s.host || DEFAULT_ENDPOINTS[s.provider]
  if (!/^https?:\/\/\S+$/.test(url)) return { ok: false, latencyMs: 0, error: st("接口地址需以 http:// 或 https:// 开头") }
  const messages = [{ role: "user", content: "Reply with exactly: OK" }]
  const started = Date.now()
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(s.provider === "openai" && key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(
        s.provider === "ollama" ? { model: s.model, messages, stream: false } : { model: s.model, messages, max_tokens: 10 },
      ),
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    })
    const text = await res.text()
    if (!res.ok) return { ok: false, latencyMs: Date.now() - started, error: `HTTP ${res.status}: ${redactKey(text, key).slice(0, 300)}` }
    const j = JSON.parse(text)
    const reply = s.provider === "ollama" ? j.message?.content : j.choices?.[0]?.message?.content
    return {
      ok: true,
      latencyMs: Date.now() - started,
      reply: redactKey(String(reply ?? ""), key).slice(0, 200),
      model: redactKey(String(j.model ?? s.model), key),
    }
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, error: redactKey((e as Error).message, key) }
  }
}
