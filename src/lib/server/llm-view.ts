import type { LlmResponse } from "@/lib/llm"
import { LOCKED } from "@/lib/mask"
import { SECRET_URL } from "@/lib/secrets"
import { getLlm } from "./llm"
import { lockedUrl, maskValue, StaleMask, unmaskTree } from "./mask"

// The LLM settings as the browser gets them: masked, see ./mask.

/** A URL with a key or password in it is a secret as a whole. */
const maskHost = (url: string) => (SECRET_URL.test(url) ? lockedUrl(url) : maskValue(url, "address"))
const text = (v: string) => maskValue(v, "text")

export async function llmView(): Promise<LlmResponse> {
  const llm = await getLlm()
  return {
    ...llm,
    profiles: llm.profiles.map((p) => ({ ...p, name: text(p.name), model: text(p.model), host: maskHost(p.host) })),
    settings: { ...llm.settings, model: text(llm.settings.model), host: maskHost(llm.settings.host) },
    services: llm.services.map((s) => ({
      ...s,
      ...(typeof s.description === "string" && { description: text(s.description) }),
      ...(typeof s.model === "string" && { model: text(s.model) }),
      ...(typeof s.host === "string" && { host: maskHost(s.host) }),
    })),
  }
}

/** Submitted profile fields with the real values. A hidden URL is the saved one of profile `id`. */
export async function unmaskProfile<T extends object>(input: T, id: string | undefined, used: Map<string, string>): Promise<T> {
  const host = "host" in input ? input.host : undefined
  if (typeof host !== "string" || !host.includes(LOCKED)) return unmaskTree(input, used)
  const llm = await getLlm()
  const saved = llm.profiles.find((p) => p.id === (id ?? llm.activeProfile))?.host
  if (!saved || host !== lockedUrl(saved)) throw new StaleMask()
  used.set(saved, "••••")
  return { ...unmaskTree({ ...input, host: "" }, used), host: saved }
}
