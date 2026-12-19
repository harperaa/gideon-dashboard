import fs from "node:fs/promises"
import path from "node:path"
import YAML from "yaml"
import { DEFAULT_ENDPOINTS, DEFAULT_LLM, usesLlm, type LlmResponse, type LlmSettings } from "@/lib/llm"
import type { ServiceConfig } from "@/lib/types"
import { st } from "./lang"
import { atomicWrite, listServices, readService, writeService } from "./config"
import { gideonEnv } from "./paths"

const DIR = process.env.DASHBOARD_DATA_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "data")
const SETTINGS_FILE = path.join(/*turbopackIgnore: true*/ DIR, "llm.json")
/**
 * gideon's .env. When set, the API key is kept there as OPEN_AI_SECRET_KEY,
 * which gideon prefers over (and which overrides) inline openAISecretKey.
 */
const ENV_FILE = gideonEnv("ENV_FILE")
const ENV_KEY = "OPEN_AI_SECRET_KEY"

type Stored = LlmSettings & { apiKey?: string } // apiKey only used without ENV_FILE

async function readStored(): Promise<Stored | null> {
  try {
    return { ...DEFAULT_LLM, ...JSON.parse(await fs.readFile(SETTINGS_FILE, "utf8")) }
  } catch {
    return null
  }
}

// ---- .env handling -------------------------------------------------------

function parseEnvValue(raw: string) {
  const v = raw.trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1)
  return v
}

async function readEnvKey(): Promise<string> {
  if (!ENV_FILE) return ""
  const text = await fs.readFile(ENV_FILE, "utf8").catch(() => "")
  const line = text.split("\n").find((l) => l.startsWith(`${ENV_KEY}=`))
  return line ? parseEnvValue(line.slice(ENV_KEY.length + 1)) : ""
}

async function writeEnvKey(key: string) {
  if (!ENV_FILE) throw new Error(st("未配置 GIDEON_ENV_FILE"))
  if (/[\r\n]/.test(key)) throw new Error(st("API Key 不能包含换行"))
  const text = await fs.readFile(ENV_FILE, "utf8").catch(() => "")
  const value = /^[A-Za-z0-9_\-.:/+=]+$/.test(key) ? key : `'${key.replace(/'/g, "")}'`
  const lines = text.split("\n")
  const i = lines.findIndex((l) => l.startsWith(`${ENV_KEY}=`))
  if (i >= 0) lines[i] = `${ENV_KEY}=${value}`
  else lines.splice(lines.at(-1) === "" ? lines.length - 1 : lines.length, 0, `${ENV_KEY}=${value}`)
  const mode = (await fs.stat(ENV_FILE).catch(() => null))?.mode ?? 0o600
  await atomicWrite(ENV_FILE, lines.join("\n"))
  await fs.chmod(ENV_FILE, mode & 0o777)
}

const hint = (k: string) => (k ? `••••${k.slice(-4)}` : null)

// ---- sync into service YAML ---------------------------------------------

/**
 * Rewrites one service's plugin block to the global settings, editing the YAML
 * document in place so comments and formatting elsewhere are preserved.
 * Returns the content unchanged when the service doesn't follow the global settings.
 */
export async function applyGlobalLlm(file: string, content: string, stored?: Stored | null): Promise<string> {
  const s = stored === undefined ? await readStored() : stored
  if (!s || s.excluded.includes(file)) return content
  const doc = YAML.parseDocument(content)
  if (doc.errors.length || !usesLlm(doc.toJS() as ServiceConfig)) return content

  const p = (k: string) => ["plugin", k]
  doc.setIn(p("llmProvider"), s.provider)
  doc.setIn(p("llmModel"), s.model)
  if (s.host) doc.setIn(p("host"), s.host)
  else doc.deleteIn(p("host"))
  if (s.rateLimitEnabled) {
    doc.setIn(p("rateLimitEnabled"), true)
    doc.setIn(p("rateLimitRequests"), s.rateLimitRequests)
    doc.setIn(p("rateLimitWindowSeconds"), s.rateLimitWindowSeconds)
  } else {
    for (const k of ["rateLimitEnabled", "rateLimitRequests", "rateLimitWindowSeconds"]) doc.deleteIn(p(k))
  }
  // With the key in .env the inline one is dead config (env wins) — drop it.
  if (ENV_FILE) doc.deleteIn(p("openAISecretKey"))
  else if (s.apiKey) doc.setIn(p("openAISecretKey"), s.apiKey)
  return doc.toString({ lineWidth: 0 })
}

// ---- API surface ---------------------------------------------------------

export async function getLlm(): Promise<LlmResponse> {
  const stored = await readStored()
  const settings: LlmSettings = { ...DEFAULT_LLM, ...stored }
  delete (settings as Stored).apiKey
  const key = ENV_FILE ? await readEnvKey() : (stored?.apiKey ?? "")
  const services = (await listServices())
    .filter((s) => usesLlm(s.config))
    .map((s) => ({
      file: s.file,
      enabled: s.enabled,
      description: s.config?.description,
      follows: !!stored && !settings.excluded.includes(s.file),
      provider: s.config?.plugin?.llmProvider,
      model: s.config?.plugin?.llmModel,
      host: s.config?.plugin?.host,
      inlineKey: !!s.config?.plugin?.openAISecretKey,
    }))
  return { settings, keyStore: ENV_FILE ? "env" : "yaml", keySet: !!key, keyHint: hint(key), services }
}

function sanitize(s: Partial<LlmSettings>): LlmSettings {
  const n = (v: unknown, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : d)
  const host = String(s.host ?? "").trim()
  if (host && !/^https?:\/\/\S+$/.test(host)) throw new Error(st("接口地址需以 http:// 或 https:// 开头"))
  if (!String(s.model ?? "").trim()) throw new Error(st("请填写模型名称"))
  return {
    provider: s.provider === "ollama" ? "ollama" : "openai",
    model: String(s.model).trim(),
    host,
    rateLimitEnabled: !!s.rateLimitEnabled,
    rateLimitRequests: n(s.rateLimitRequests, 10),
    rateLimitWindowSeconds: n(s.rateLimitWindowSeconds, 60),
    excluded: Array.isArray(s.excluded) ? s.excluded.map(String) : [],
  }
}

/** Saves the global settings (and optionally a new API key) and syncs every following service. */
export async function saveLlm(input: { settings: Partial<LlmSettings>; apiKey?: string | null }) {
  const prev = await readStored()
  const settings = sanitize(input.settings)
  const stored: Stored = { ...settings }
  const newKey = input.apiKey?.trim()
  if (ENV_FILE) {
    if (newKey) await writeEnvKey(newKey)
  } else if (newKey || prev?.apiKey) stored.apiKey = newKey || prev?.apiKey

  await atomicWrite(SETTINGS_FILE, JSON.stringify(stored, null, 2))

  const applied: string[] = []
  for (const svc of await listServices()) {
    if (!usesLlm(svc.config) || settings.excluded.includes(svc.file)) continue
    const cur = await readService(svc.file)
    if (!cur) continue
    const next = await applyGlobalLlm(svc.file, cur.raw, stored)
    if (next !== cur.raw) {
      await writeService(svc.file, { raw: next })
      applied.push(svc.file)
    }
  }
  return { applied, keyChanged: !!newKey }
}

/** Sends a one-line prompt through the configured endpoint to check model + key. */
export async function testLlm(input: { settings: Partial<LlmSettings>; apiKey?: string | null }) {
  const s = { ...DEFAULT_LLM, ...input.settings }
  const stored = await readStored()
  const key = input.apiKey?.trim() || (ENV_FILE ? await readEnvKey() : (stored?.apiKey ?? ""))
  const url = s.host || DEFAULT_ENDPOINTS[s.provider]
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
    })
    const text = await res.text()
    if (!res.ok) return { ok: false, latencyMs: Date.now() - started, error: `HTTP ${res.status}: ${text.slice(0, 300)}` }
    const j = JSON.parse(text)
    const reply = s.provider === "ollama" ? j.message?.content : j.choices?.[0]?.message?.content
    return { ok: true, latencyMs: Date.now() - started, reply: String(reply ?? "").slice(0, 200), model: j.model ?? s.model }
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, error: (e as Error).message }
  }
}
