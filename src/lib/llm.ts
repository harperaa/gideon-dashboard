// Shared (client + server) model for the dashboard-wide LLM settings.
import type { ServiceConfig } from "@/lib/types"

export type LlmProvider = "openai" | "ollama"

export interface LlmSettings {
  provider: LlmProvider
  model: string
  /** Full chat endpoint URL; empty = gideon's built-in default for the provider. */
  host: string
  rateLimitEnabled: boolean
  rateLimitRequests: number
  rateLimitWindowSeconds: number
  /** Service files that keep their own plugin settings instead of following these. */
  excluded: string[]
}

export const DEFAULT_LLM: LlmSettings = {
  provider: "openai",
  model: "gpt-4o",
  host: "",
  rateLimitEnabled: true,
  rateLimitRequests: 10,
  rateLimitWindowSeconds: 60,
  excluded: [],
}

export const DEFAULT_ENDPOINTS: Record<LlmProvider, string> = {
  openai: "https://api.openai.com/v1/chat/completions",
  ollama: "http://localhost:11434/api/chat",
}

/** OpenAI-compatible services work through provider=openai + host. */
export const LLM_PRESETS: { label: string; provider: LlmProvider; host: string; model: string }[] = [
  { label: "OpenAI", provider: "openai", host: "", model: "gpt-4o" },
  { label: "DeepSeek", provider: "openai", host: "https://api.deepseek.com/chat/completions", model: "deepseek-chat" },
  { label: "通义千问（百炼）", provider: "openai", host: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", model: "qwen-plus" },
  { label: "Moonshot / Kimi", provider: "openai", host: "https://api.moonshot.cn/v1/chat/completions", model: "moonshot-v1-8k" },
  { label: "OpenRouter", provider: "openai", host: "https://openrouter.ai/api/v1/chat/completions", model: "openai/gpt-4o-mini" },
  { label: "Ollama（自托管）", provider: "ollama", host: "http://localhost:11434/api/chat", model: "llama3" },
]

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
}

export interface LlmResponse {
  settings: LlmSettings
  /**
   * "env": the API key lives in gideon's .env (as keyVar). "yaml": no .env is
   * configured, so the dashboard neither stores keys nor writes them into YAML.
   */
  keyStore: "env" | "yaml"
  /** Variable name of the key in gideon's .env (default OPEN_AI_SECRET_KEY). */
  keyVar: string
  keySet: boolean
  keyHint: string | null
  services: LlmServiceInfo[]
}
