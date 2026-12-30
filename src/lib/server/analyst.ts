// Client for gideon's analyst listener (questions, and analysing a file again), called only
// from the server. The bearer token goes in the Authorization header to the configured host
// and nowhere else: not to the browser, not into errors, not into logs (they name origin and path).
import { isSha256, type AskAnswer, type AskErrorCode, type AskRequest, type ReanalyzeErrorCode } from "@/lib/analyst"
import { endpointConfig, parseRetryAfter, type Endpoint, type EndpointResult } from "./endpoint"

const ASK_PATH = "/analyst/ask"

/**
 * GIDEON_ANALYST_URL (base URL, or the full `…/analyst/ask` URL) and GIDEON_ANALYST_TOKEN.
 * gideon never runs the chat without a token, so a missing one is a config error.
 */
export function analystConfig(env: Record<string, string | undefined> = process.env): EndpointResult {
  const r = endpointConfig("GIDEON_ANALYST", ASK_PATH, env)
  if (r?.ok && !r.config.token) return { ok: false, error: "GIDEON_ANALYST_TOKEN is not set" }
  return r
}

/** gideon gives the model up to 20 s. */
const TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 64 * 1024

export type AskResult = { ok: true; answer: AskAnswer } | { ok: false; code: AskErrorCode; retryAfterMs?: number | null }

/**
 * Reads a body, or null once it is larger than `max` (the rest is not read). Throws when `signal` aborts first.
 * Pass the signal of a fetch here too: with `redirect: "error"`, Node 22's fetch can lose it to a
 * garbage collection once the answer has begun, and a body that never ends would be read past its timeout.
 */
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
export async function readBounded(body: ReadableStream<Uint8Array> | null, max: number, signal?: AbortSignal): Promise<string | null> {
  return (await readBytes(body, max, signal))?.toString("utf8") ?? null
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

interface CallOptions {
  config?: EndpointResult
  fetch?: typeof fetch
  signal?: AbortSignal
  log?: (m: string) => void
  timeoutMs?: number
}
interface Reply {
  status: number
  retryAfter: string | null
  /** The answer, when it is a JSON object of an acceptable size. */
  body: Record<string, unknown> | null
}

/** One request to gideon's analyst listener (a GET without a `payload`), or why there was no answer. */
async function callAnalyst({ url, token, label }: Endpoint, payload: unknown, log: (m: string) => void, opts: CallOptions, timeoutMs: number, maxBytes = MAX_RESPONSE_BYTES): Promise<Reply | "timeout" | "unreachable"> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? timeoutMs)
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout
  const auth = { Authorization: `Bearer ${token}`, Accept: "application/json" }
  try {
    const res = await (opts.fetch ?? fetch)(url, {
      ...(payload === undefined ? { method: "GET", headers: auth } : { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(payload) }),
      signal,
      cache: "no-store",
      // Never follow a redirect: the token must only ever go to the configured host.
      redirect: "error",
    })
    return { status: res.status, retryAfter: res.headers.get("retry-after"), body: parseObject(await readBounded(res.body, maxBytes, signal)) }
  } catch {
    if (opts.signal?.aborted) return "unreachable" // the browser left; nobody reads this
    log(timeout.aborted ? `analyst: ${label} timed out` : `analyst: cannot reach ${label}`)
    return timeout.aborted ? "timeout" : "unreachable"
  }
}

/** The codes gideon gives with a 502 or 503 (`{"error": …}`). Older versions send other text. */
const ASK_CODES: Record<string, AskErrorCode> = {
  model_unavailable: "model_unavailable",
  model_timeout: "model_timeout",
  model_rate_limited: "model_rate_limited",
  model_empty_reply: "model_bad_reply",
  model_reply_too_large: "model_bad_reply",
  analysis_unavailable: "analysis_unavailable",
}

export async function askAnalyst(ask: AskRequest, opts: CallOptions = {}): Promise<AskResult> {
  const cfg = opts.config === undefined ? analystConfig() : opts.config
  const log = opts.log ?? ((m: string) => console.log(m))
  if (cfg === null) return { ok: false, code: "off" }
  if (!cfg.ok) {
    log(`analyst: ${cfg.error}`)
    return { ok: false, code: "misconfigured" }
  }
  const { label } = cfg.config
  const payload = { question: ask.question, ...(ask.sessionId ? { sessionId: ask.sessionId } : {}), ...(ask.sha256 ? { sha256: ask.sha256 } : {}) }
  const reply = await callAnalyst(cfg.config, payload, log, opts, TIMEOUT_MS)
  if (typeof reply === "string") return { ok: false, code: reply }
  const { status, retryAfter, body } = reply

  if (status === 200) {
    if (typeof body?.answer !== "string") {
      log(`analyst: ${label} sent an answer that is not valid`)
      return { ok: false, code: "misconfigured" }
    }
    const text = (v: unknown) => (typeof v === "string" ? v : "")
    return { ok: true, answer: { answer: body.answer, provider: text(body.provider), model: text(body.model) } }
  }
  const upstream = (status === 502 || status === 503) && typeof body?.error === "string" && Object.hasOwn(ASK_CODES, body.error) ? body.error : null
  // The status and a known code only: any other upstream text is neither logged nor passed on.
  log(`analyst: ${label} answered ${status}${upstream ? ` (${upstream})` : ""}`)
  if (upstream) {
    const code = ASK_CODES[upstream]
    return { ok: false, code, ...(code === "model_rate_limited" ? { retryAfterMs: parseRetryAfter(retryAfter) } : {}) }
  }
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

export type ReanalyzeResult = { ok: true } | { ok: false; code: ReanalyzeErrorCode; retryAfterMs?: number | null }

/** gideon only queues the file, or reads a report, so it answers at once. */
const ARTIFACT_TIMEOUT_MS = 10_000
const MAX_STATIC_BYTES = 1024 * 1024

/** `/analyst/artifacts/{sha256}/…`, next to the question URL, which always ends in ASK_PATH. */
function artifactEndpoint(config: Endpoint, sha256: string, action: "reanalyze" | "analysis"): Endpoint {
  const at = (url: string) => `${url.slice(0, -ASK_PATH.length)}/analyst/artifacts/${sha256}/${action}`
  return { ...config, url: at(config.url), label: at(config.label) }
}

/** The codes gideon answers with (`{"error": …}`). "not_found" is a path it doesn't know. */
const REANALYZE_CODES: Record<string, ReanalyzeErrorCode> = {
  invalid_sha256: "invalid",
  unknown_artifact: "not_stored",
  no_report: "no_report",
  in_progress: "in_progress",
  rate_limited: "rate_limited",
  queue_full: "queue_full",
  analysis_unavailable: "analysis_unavailable",
  method_not_allowed: "method_not_allowed",
  unsupported_media_type: "unsupported_media_type",
  request_too_large: "request_too_large",
  invalid_request: "invalid_request",
  not_found: "unsupported",
}

/**
 * The static analysis gideon has stored for a file (`GET /analyst/artifacts/{sha256}/analysis`),
 * unchecked, or null: the listener isn't set up, is an older one, or has no such report.
 * "unauthorized" when it refused the token.
 */
export async function fetchStatic(sha256: string, opts: CallOptions = {}): Promise<Record<string, unknown> | "unauthorized" | null> {
  const cfg = opts.config === undefined ? analystConfig() : opts.config
  if (!isSha256(sha256) || !cfg?.ok) return null
  const log = opts.log ?? ((m: string) => console.log(m))
  const target = artifactEndpoint(cfg.config, sha256, "analysis")
  const reply = await callAnalyst(target, undefined, log, opts, ARTIFACT_TIMEOUT_MS, MAX_STATIC_BYTES)
  if (typeof reply === "string") return null
  if (reply.status === 200) return reply.body
  // Neither is a fault: no report yet, or a version without this endpoint.
  if (reply.status !== 404) log(`analyst: ${target.label} answered ${reply.status}`)
  return reply.status === 401 || reply.status === 403 ? "unauthorized" : null
}

/**
 * Asks gideon to analyse a stored file again (`POST /analyst/artifacts/{sha256}/reanalyze`).
 * It only queues the file: the result is logged later, as a new analysis event.
 */
export async function reanalyzeArtifact(sha256: string, opts: CallOptions = {}): Promise<ReanalyzeResult> {
  if (!isSha256(sha256)) return { ok: false, code: "invalid" } // it becomes part of the path
  const cfg = opts.config === undefined ? analystConfig() : opts.config
  const log = opts.log ?? ((m: string) => console.log(m))
  if (cfg === null) return { ok: false, code: "off" }
  if (!cfg.ok) {
    log(`analyst: ${cfg.error}`)
    return { ok: false, code: "misconfigured" }
  }
  const target = artifactEndpoint(cfg.config, sha256, "reanalyze")
  // gideon takes an empty JSON object, and nothing in it.
  const reply = await callAnalyst(target, {}, log, opts, ARTIFACT_TIMEOUT_MS)
  if (typeof reply === "string") return { ok: false, code: reply }
  const { status, retryAfter, body } = reply
  if (status === 202) return { ok: true }
  log(`analyst: ${target.label} answered ${status}`)
  if (status === 401 || status === 403) return { ok: false, code: "unauthorized" }
  const known = status >= 400 && typeof body?.error === "string" && Object.hasOwn(REANALYZE_CODES, body.error) ? REANALYZE_CODES[body.error] : null
  if (known) return { ok: false, code: known, retryAfterMs: parseRetryAfter(retryAfter) }
  switch (status) {
    case 404:
      // An older gideon has no such route, and says so without a code.
      return { ok: false, code: "unsupported" }
    case 409:
      return { ok: false, code: "in_progress" }
    case 429:
      return { ok: false, code: "rate_limited", retryAfterMs: parseRetryAfter(retryAfter) }
    case 501:
      return { ok: false, code: "unsupported" }
    case 503:
      return { ok: false, code: "busy", retryAfterMs: parseRetryAfter(retryAfter) }
    default:
      return { ok: false, code: status >= 500 ? "failed" : "misconfigured" }
  }
}

/** Who a request counts for in clientLimiter: what the proxy in front says, which a client can make up. */
export const clientOf = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0].trim().slice(0, 64) || "direct"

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
