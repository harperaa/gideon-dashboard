import type { GideonEvent } from "@/lib/types"
import { kindOf, LLM_PLUGIN, LLM_SUFFIX, serviceUsesLlm } from "@/lib/protocols"
import { listServices } from "./config"

/**
 * Events name their service only by its `Description` (the decoy's listening port is
 * not in the event), so an LLM-backed service is recognised by description:
 *  1. any service config whose rules (or plugin section) use the LLM plugin, and
 *  2. any description seen on an event answered by the LLM handler (covers services
 *     whose config is not on this host, and keeps a session's login attempts with it).
 */
const TTL = 15_000
let cached: { at: number; set: Set<string> } | null = null

export async function llmServiceDescriptions(): Promise<Set<string>> {
  if (cached && Date.now() - cached.at < TTL) return cached.set
  const set = new Set<string>()
  try {
    for (const s of await listServices()) {
      if (serviceUsesLlm(s.config) && s.config?.description) set.add(s.config.description)
    }
  } catch {
    // no readable service configs: rely on the event handler fallback
  }
  cached = { at: Date.now(), set }
  return set
}

/** Sets the derived `Kind` (SSH / SSH-LLM / …) on every event, in place. Returns the LLM description set used. */
export function annotateKinds(events: GideonEvent[], configured: Set<string>): Set<string> {
  const llm = new Set(configured)
  for (const e of events) if (e.Handler === LLM_PLUGIN && e.Description) llm.add(e.Description)
  for (const e of events) {
    const base = kindOf({ Protocol: e.Protocol })
    e.Kind = base && llm.has(e.Description) ? base + LLM_SUFFIX : base
  }
  return llm
}

const sig = (s: Set<string>) => [...s].sort().join("\u0000")

/** Annotates a cached event array only when the LLM description set changed. */
export async function ensureKinds(events: GideonEvent[], state: { kindSig?: string }) {
  const configured = await llmServiceDescriptions()
  const key = sig(configured)
  if (state.kindSig === key) return
  annotateKinds(events, configured)
  state.kindSig = key
}
