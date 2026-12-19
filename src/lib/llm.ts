// Shared (client + server) model for the dashboard-wide LLM settings.
import type { ServiceConfig } from "@/lib/types"

export type LlmProvider = "openai" | "ollama"

/**
 * One saved LLM provider profile. Exactly one is active; switching profiles keeps the
 * others (and their keys) saved. The key itself is never here: it lives in gideon's
 * .env under `keyVar`, and services reference it as openAISecretKey: "${<keyVar>}".
 */
export interface LlmProfile {
  id: string
  /** Free text, user data. */
  name: string
  provider: LlmProvider
  model: string
  /** Full chat endpoint URL; empty = gideon's built-in default for the provider. */
  host: string
  /** Variable in gideon's .env holding this profile's API key. */
  keyVar: string
}

/** Settings that stay global whichever profile is active. */
export interface LlmGlobal {
  rateLimitEnabled: boolean
  rateLimitRequests: number
  rateLimitWindowSeconds: number
  /** Service files that keep their own plugin settings instead of following the active profile. */
  excluded: string[]
}

/** data/llm.json. */
export interface LlmStore extends LlmGlobal {
  activeProfile: string
  profiles: LlmProfile[]
}

/**
 * The effective settings written into a following service: the active profile's
 * provider/model/host (+ keyVar) and the global rate limit / exclusions.
 */
export interface LlmSettings extends LlmGlobal {
  provider: LlmProvider
  model: string
  host: string
  /** Key variable to reference; defaults to the configured legacy variable. */
  keyVar?: string
}

export const DEFAULT_GLOBAL: LlmGlobal = {
  rateLimitEnabled: true,
  rateLimitRequests: 10,
  rateLimitWindowSeconds: 60,
  excluded: [],
}

export const DEFAULT_LLM: LlmSettings = {
  ...DEFAULT_GLOBAL,
  provider: "openai",
  model: "gpt-4o",
  host: "",
}

export const DEFAULT_ENDPOINTS: Record<LlmProvider, string> = {
  openai: "https://api.openai.com/v1/chat/completions",
  ollama: "http://localhost:11434/api/chat",
}

/** Key variable names gideon resolves in "${NAME}" references. */
export const KEY_VAR_RE = /^(OPEN_AI_SECRET_KEY|[A-Z][A-Z0-9_]*_API_KEY)$/

/** Key variable for a new profile: LLM_PROFILE_<ID>_API_KEY. */
export const profileKeyVar = (id: string) => `LLM_PROFILE_${id.toUpperCase().replace(/[^A-Z0-9]/g, "")}_API_KEY`

export function usesLlm(c: ServiceConfig | null | undefined) {
  return !!c?.commands?.some((cmd) => cmd.plugin === "LLMHoneypot")
}

export interface LlmServiceInfo {
  file: string
  enabled: boolean
  description?: string
  follows: boolean
  provider?: string
  model?: string
  host?: string
  inlineKey: boolean
  /** host / model are "${VAR}" references: a profile switch does not change them. */
  envManaged: { host: boolean; model: boolean }
}

export interface LlmProfileView extends LlmProfile {
  keySet: boolean
  /** "••••abcd" or null. The key itself is never sent to the browser. */
  keyHint: string | null
}

export interface LlmResponse {
  /** llm.json exists (false: showing an unsaved default profile). */
  stored: boolean
  activeProfile: string
  profiles: LlmProfileView[]
  global: LlmGlobal
  /** Effective settings of the active profile (provider/model/host + globals). */
  settings: LlmSettings
  /**
   * "env": API keys live in gideon's .env. "yaml": no .env is configured, so the
   * dashboard neither stores keys nor writes them into YAML.
   */
  keyStore: "env" | "yaml"
  services: LlmServiceInfo[]
}

/** Profile fields the browser may send (never an id or keyVar of its choosing). */
export interface LlmProfileInput {
  name: string
  provider: LlmProvider
  model: string
  host: string
  /** New key; empty/null keeps the saved one. */
  apiKey?: string | null
}
