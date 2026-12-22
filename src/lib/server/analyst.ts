// Client for gideon's operator chat (`POST /analyst/ask`), called only from the server.
// The bearer token goes in the Authorization header to the configured host and nowhere
// else: not to the browser, not into errors, not into logs (they name origin and path).
import type { AskAnswer, AskErrorCode, AskRequest } from "@/lib/analyst"
import { endpointConfig, parseRetryAfter, type EndpointResult } from "./endpoint"

/**
 * GIDEON_ANALYST_URL (base URL, or the full `…/analyst/ask` URL) and GIDEON_ANALYST_TOKEN.
 * gideon never runs the chat without a token, so a missing one is a config error.
 */
export function analystConfig(env: Record<string, string | undefined> = process.env): EndpointResult {
  const r = endpointConfig("GIDEON_ANALYST", "/analyst/ask", env)
  if (r?.ok && !r.config.token) return { ok: false, error: "GIDEON_ANALYST_TOKEN is not set" }
  return r
}

/** gideon gives the model up to 20 s. */
const TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 64 * 1024

export type AskResult = { ok: true; answer: AskAnswer } | { ok: false; code: AskErrorCode; retryAfterMs?: number | null }

/** Reads a body, or null once it is larger than `max` (the rest is not read). Throws when `signal` aborts first. */
export async function readBytes(body: ReadableStream<Uint8Array> | null, max: number, signal?: AbortSignal): Promise<Buffer<ArrayBuffer> | null> {
  signal?.throwIfAborted()
  if (!body) return Buffer.alloc(0)
  const reader = body.getReader()
  const cancel = () => void reader.cancel().catch(() => {}) // ends a pending read
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) return Buffer.concat(chunks)
      size += value.byteLength
      if (size > max) {
        cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    signal?.removeEventListener("abort", cancel)
  }
}

/** The same, as text. */
export async function readBounded(body: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  return (await readBytes(body, max))?.toString("utf8") ?? null
}

/** A JSON object, or null for anything else. */
export function parseObject(text: string | null): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text ?? "")
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export async function askAnalyst(
  ask: AskRequest,
  opts: { config?: EndpointResult; fetch?: typeof fetch; signal?: AbortSignal; log?: (m: string) => void; timeoutMs?: number } = {},
): Promise<AskResult> {
  const cfg = opts.config === undefined ? analystConfig() : opts.config
  const log = opts.log ?? ((m: string) => console.log(m))
  if (cfg === null) return { ok: false, code: "off" }
  if (!cfg.ok) {
    log(`analyst: ${cfg.error}`)
    return { ok: false, code: "misconfigured" }
  }
  const { url, token, label } = cfg.config
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)
  let status: number
  let retryAfter: string | null
  let body: Record<string, unknown> | null
  try {
    const res = await (opts.fetch ?? fetch)(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ question: ask.question, ...(ask.sessionId ? { sessionId: ask.sessionId } : {}), ...(ask.sha256 ? { sha256: ask.sha256 } : {}) }),
      signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
      cache: "no-store",
      // Never follow a redirect: the token must only ever go to the configured host.
      redirect: "error",
    })
    status = res.status
    retryAfter = res.headers.get("retry-after")
    body = parseObject(await readBounded(res.body, MAX_RESPONSE_BYTES))
  } catch {
    if (opts.signal?.aborted) return { ok: false, code: "unreachable" } // the browser left; nobody reads this
    log(timeout.aborted ? `analyst: ${label} timed out` : `analyst: cannot reach ${label}`)
    return { ok: false, code: timeout.aborted ? "timeout" : "unreachable" }
  }

  if (status === 200) {
    if (typeof body?.answer !== "string") {
      log(`analyst: ${label} sent an answer that is not valid`)
      return { ok: false, code: "misconfigured" }
    }
    const text = (v: unknown) => (typeof v === "string" ? v : "")
    return { ok: true, answer: { answer: body.answer, provider: text(body.provider), model: text(body.model) } }
  }
  // The status only: an upstream error text is neither logged nor passed on.
  log(`analyst: ${label} answered ${status}`)
  switch (status) {
    case 400:
      return { ok: false, code: "invalid" }
    case 401:
    case 403:
      return { ok: false, code: "unauthorized" }
    case 404:
      // gideon's own 404 is JSON; a wrong path answers with something else.
      return { ok: false, code: typeof body?.error === "string" && (ask.sessionId || ask.sha256) ? "not_found" : "misconfigured" }
    case 413:
      return { ok: false, code: "too_large" }
    case 429:
      return { ok: false, code: "rate_limited", retryAfterMs: parseRetryAfter(retryAfter) }
    case 503:
      return { ok: false, code: "busy", retryAfterMs: parseRetryAfter(retryAfter) }
    default:
      return { ok: false, code: status >= 500 ? "model_failed" : "misconfigured" }
  }
}

/** Sliding-window limit per client, plus one for all of them (a client can claim any address). */
export function clientLimiter(perClient: number, total: number, windowMs = 60_000) {
  let hits: { at: number; client: string }[] = []
  /** 0 when allowed (and recorded), else the milliseconds to wait. */
  return (client: string, now = Date.now()): number => {
    hits = hits.filter((h) => now - h.at < windowMs)
    const own = hits.filter((h) => h.client === client)
    const oldest = own.length >= perClient ? own[0] : hits.length >= total ? hits[0] : null
    if (oldest) return Math.max(1, oldest.at + windowMs - now)
    hits.push({ at: now, client })
    return 0
  }
}
