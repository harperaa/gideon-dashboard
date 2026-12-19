import { afterEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { DEFAULT_LLM, type LlmSettings } from "@/lib/llm"

const settings: LlmSettings = {
  ...DEFAULT_LLM,
  provider: "openai",
  model: "example-model",
  host: "https://llm.example.com/v1/chat/completions",
}

const service = (plugin: Record<string, unknown>) =>
  YAML.stringify({
    apiVersion: "v1",
    protocol: "ssh",
    address: ":2222",
    commands: [{ regex: "^(.+)$", plugin: "LLMHoneypot" }],
    plugin: { llmProvider: "openai", ...plugin },
  })

async function load(env: Record<string, string | undefined>) {
  vi.resetModules()
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  return import("@/lib/server/llm")
}

const pluginOf = (yaml: string) => (YAML.parse(yaml) as { plugin: Record<string, unknown> }).plugin

afterEach(() => vi.unstubAllEnvs())

describe("LLM settings sync into service YAML", () => {
  it("references the key variable instead of an inline key when an env file is set", async () => {
    const { applyGlobalLlm } = await load({ GIDEON_ENV_FILE: "/nonexistent/.env", GIDEON_LLM_KEY_VAR: undefined })
    const out = pluginOf(await applyGlobalLlm("a.yaml", service({ openAISecretKey: "sk-inline-0000" }), settings))
    expect(out.openAISecretKey).toBe("${OPEN_AI_SECRET_KEY}")
    expect(out.host).toBe("https://llm.example.com/v1/chat/completions")
    expect(out.llmModel).toBe("example-model")
  })

  it("uses a custom *_API_KEY variable name and rejects other names", async () => {
    let m = await load({ GIDEON_ENV_FILE: "/nonexistent/.env", GIDEON_LLM_KEY_VAR: "EXAMPLE_API_KEY" })
    expect(pluginOf(await m.applyGlobalLlm("a.yaml", service({}), settings)).openAISecretKey).toBe("${EXAMPLE_API_KEY}")
    m = await load({ GIDEON_ENV_FILE: "/nonexistent/.env", GIDEON_LLM_KEY_VAR: "PATH" })
    expect(pluginOf(await m.applyGlobalLlm("a.yaml", service({}), settings)).openAISecretKey).toBe("${OPEN_AI_SECRET_KEY}")
  })

  it("never writes a key into YAML without an env file", async () => {
    const { applyGlobalLlm } = await load({ GIDEON_ENV_FILE: undefined, BEELZEBUB_ENV_FILE: undefined })
    const legacy = { ...settings, apiKey: "sk-legacy-0000" } as LlmSettings
    const out = await applyGlobalLlm("a.yaml", service({}), legacy)
    expect(out).not.toContain("sk-legacy-0000")
    expect(pluginOf(out).openAISecretKey).toBeUndefined()
  })

  it("refuses to save a key without an env file", async () => {
    const { saveLlm } = await load({ GIDEON_ENV_FILE: undefined, BEELZEBUB_ENV_FILE: undefined })
    await expect(saveLlm({ settings, apiKey: "sk-new-0000" })).rejects.toThrow()
  })

  it("keeps environment-managed host and model references", async () => {
    const { applyGlobalLlm } = await load({ GIDEON_ENV_FILE: "/nonexistent/.env" })
    const out = pluginOf(
      await applyGlobalLlm("a.yaml", service({ host: "${LLM_HOST}", llmModel: "${LLM_MODEL:-example-default}" }), {
        ...settings,
        host: "",
      }),
    )
    expect(out.host).toBe("${LLM_HOST}")
    expect(out.llmModel).toBe("${LLM_MODEL:-example-default}")
  })

  it("still replaces or removes literal hosts", async () => {
    const { applyGlobalLlm } = await load({ GIDEON_ENV_FILE: "/nonexistent/.env" })
    const svc = service({ host: "https://old.example.com/v1/chat/completions", llmModel: "old-model" })
    expect(pluginOf(await applyGlobalLlm("a.yaml", svc, settings)).host).toBe("https://llm.example.com/v1/chat/completions")
    expect(pluginOf(await applyGlobalLlm("a.yaml", svc, { ...settings, host: "" })).host).toBeUndefined()
  })
})
