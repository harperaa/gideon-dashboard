import { api, TimeoutError, TIMEOUT_MS } from "@/lib/fetcher"
import type { PersonaState } from "@/lib/personas/types"

/** How long to wait for gideon to come back. */
export const WAIT_MS = 60_000
const POLL_MS = 2_000

/** Asks the host to restart gideon. `log` is where to look for its start from. */
export const requestRestart = () => api<{ log: string | null }>("/api/gideon/restart", { method: "POST" })

/** How many services gideon started. */
interface Started {
  started: number
  total: number
}

export type RestartOutcome =
  | ({ kind: "live"; state: PersonaState } & Started)
  | { kind: "not-saved"; reason: string }
  | { kind: "restart-failed"; reason: string }
  | { kind: "not-back" }

/** Saves the persona. After a timeout, looks whether the save arrived nevertheless. */
async function savePersona(name: string): Promise<PersonaState> {
  try {
    return await api<PersonaState>("/api/config/persona", { method: "PUT", body: JSON.stringify({ name }) })
  } catch (e) {
    if (!(e instanceof TimeoutError)) throw e
    const state = await api<PersonaState>("/api/config/persona").catch(() => null)
    if (state?.name === name) return state
    throw e
  }
}

/**
 * Saves the persona, restarts gideon and waits until it is back. "live" means that gideon
 * logged a start after the restart was requested, and that the saved persona is still the
 * chosen one. gideon itself does not report its persona. Never throws, and always ends.
 */
export async function savePersonaAndRestart(name: string, onStep: { saved: (s: PersonaState) => void; restarting: () => void }): Promise<RestartOutcome> {
  let log: string | null
  try {
    onStep.saved(await savePersona(name))
  } catch (e) {
    return { kind: "not-saved", reason: (e as Error).message }
  }
  try {
    log = (await requestRestart()).log
  } catch (e) {
    return { kind: "restart-failed", reason: (e as Error).message }
  }
  onStep.restarting()

  const end = Date.now() + WAIT_MS
  let back: Started | null = null
  for (;;) {
    const wait = Math.min(POLL_MS, end - Date.now())
    if (wait > 0) await new Promise((done) => setTimeout(done, wait))
    const timeoutMs = Math.min(TIMEOUT_MS, end - Date.now())
    if (timeoutMs <= 0) return { kind: "not-back" }
    try {
      // Without a position (the log can't be read) nothing can confirm the start.
      if (!back && log) back = (await api<{ started: Started | null }>(`/api/gideon/restart?since=${encodeURIComponent(log)}`, { timeoutMs })).started
      if (!back) continue
      const left = end - Date.now()
      if (left <= 0) return { kind: "not-back" }
      const state = await api<PersonaState>("/api/config/persona", { timeoutMs: Math.min(TIMEOUT_MS, left) })
      if (state.name === name) return { kind: "live", state, ...back }
      return { kind: "not-saved", reason: "画像在此期间又被修改了" }
    } catch {
      // The dashboard may be slow or restarting too: try again until the time is up.
    }
  }
}
