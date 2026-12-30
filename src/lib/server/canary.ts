// Client for gideon's canary API (`/canaries`), called only from the server. As for the
// analyst, the bearer token goes in the Authorization header to the configured host and
// nowhere else. A new canary's value passes through once, from gideon's answer to the
// browser: it is never logged, cached or kept.
import {
  CANARY_ERRORS,
  isCanaryId,
  MAX_HITS,
  readCanary,
  readHit,
  readMinted,
  type Canary,
  type CanaryErrorCode,
  type CanaryFailure,
  type CanaryHit,
  type MintedCanary,
  type MintRequest,
} from "@/lib/canary"
import { resolveText } from "./always-mask"
import { clientLimiter, parseObject, readBounded } from "./analyst"
import { endpointConfig, parseRetryAfter, type EndpointResult } from "./endpoint"
import { guardOrigin } from "./guard"
import { st } from "./lang"
import { NextResponse } from "./response"

/**
 * GIDEON_CANARY_URL (base URL, or the full `…/canaries` URL) and GIDEON_CANARY_TOKEN.
 * gideon never runs the API without a token, so a missing one is a config error.
 */
export function canaryConfig(env: Record<string, string | undefined> = process.env): EndpointResult {
  const r = endpointConfig("GIDEON_CANARY", "/canaries", env)
  if (r?.ok && !r.config.token) return { ok: false, error: "GIDEON_CANARY_TOKEN is not set" }
  return r
}

const TIMEOUT_MS = 15_000
/** 500 canaries with their placements, or 100 hits. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

export type CanaryResult<T> = { ok: true; data: T } | { ok: false; code: CanaryErrorCode; retryAfterMs?: number | null }

export interface CallOptions {
  config?: EndpointResult
  fetch?: typeof fetch
  signal?: AbortSignal
  log?: (m: string) => void
  timeoutMs?: number
}

/** One request. `read` picks the known fields of a good answer, or returns null when it isn't one. */
async function call<T>(
  { id: asked, ...req }: { method: "GET" | "POST" | "DELETE"; id?: string; hits?: number; body?: MintRequest },
  read: (body: Record<string, unknown> | null) => T | null,
  opts: CallOptions,
): Promise<CanaryResult<T>> {
  // The browser has an ID with a value on the mask list only with a reference in it.
  const id = asked === undefined ? undefined : resolveText(asked)
  // The ID becomes part of the path, so nothing but gideon's own form gets there.
  if (id !== undefined && !isCanaryId(id)) return { ok: false, code: "not_found" }
  const cfg = opts.config === undefined ? canaryConfig() : opts.config
  const log = opts.log ?? ((m: string) => console.log(m))
  if (cfg === null) return { ok: false, code: "off" }
  if (!cfg.ok) {
    log(`canary: ${cfg.error}`)
    return { ok: false, code: "misconfigured" }
  }
  const { url, token, label } = cfg.config
  const target = url + (id === undefined ? "" : `/${encodeURIComponent(id)}`) + (req.hits === undefined ? "" : `/hits?limit=${req.hits}`)
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout
  let status: number
  let retryAfter: string | null
  let body: Record<string, unknown> | null
  try {
    const res = await (opts.fetch ?? fetch)(target, {
      method: req.method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(req.body ? { "Content-Type": "application/json" } : {}) },
      ...(req.body ? { body: JSON.stringify(req.body) } : {}),
      signal,
      cache: "no-store",
      // Never follow a redirect: the token must only ever go to the configured host.
      redirect: "error",
    })
    status = res.status
    retryAfter = res.headers.get("retry-after")
    body = parseObject(await readBounded(res.body, MAX_RESPONSE_BYTES, signal))
  } catch {
    if (opts.signal?.aborted) return { ok: false, code: "unreachable" } // the browser left; nobody reads this
    log(timeout.aborted ? `canary: ${label} timed out` : `canary: cannot reach ${label}`)
    return { ok: false, code: timeout.aborted ? "timeout" : "unreachable" }
  }

  if (status === (req.method === "GET" ? 200 : req.method === "POST" ? 201 : 204)) {
    const data = read(body)
    if (data !== null) return { ok: true, data }
    log(`canary: ${label} sent an answer that is not valid`)
    return { ok: false, code: "misconfigured" }
  }
  // The status only: an upstream error text is neither logged nor passed on.
  log(`canary: ${label} answered ${status}`)
  switch (status) {
    case 400:
      return { ok: false, code: "invalid" }
    case 401:
    case 403:
      return { ok: false, code: "unauthorized" }
    case 404:
      // gideon's own 404 is JSON; a wrong path answers with something else.
      return { ok: false, code: id !== undefined && typeof body?.error === "string" ? "not_found" : "misconfigured" }
    case 409:
      return { ok: false, code: "exists" }
    case 413:
      return { ok: false, code: "too_large" }
    case 429:
      return { ok: false, code: "rate_limited", retryAfterMs: parseRetryAfter(retryAfter) }
    default:
      return status >= 500 ? { ok: false, code: "unavailable", retryAfterMs: parseRetryAfter(retryAfter) } : { ok: false, code: "misconfigured" }
  }
}

const readAll =
  <T>(key: string, read: (v: unknown) => T | null) =>
  (body: Record<string, unknown> | null): T[] | null => {
    const list = body?.[key]
    return Array.isArray(list) ? list.flatMap((x) => read(x) ?? []) : null
  }

export const listCanaries = (opts: CallOptions = {}): Promise<CanaryResult<Canary[]>> => call({ method: "GET" }, readAll("canaries", readCanary), opts)
export const getCanary = (id: string, opts: CallOptions = {}): Promise<CanaryResult<Canary>> => call({ method: "GET", id }, readCanary, opts)
export const canaryHits = (id: string, limit = MAX_HITS, opts: CallOptions = {}): Promise<CanaryResult<CanaryHit[]>> =>
  call({ method: "GET", id, hits: limit }, readAll("hits", readHit), opts)
/** The only call whose answer has a value. */
export const mintCanary = (body: MintRequest, opts: CallOptions = {}): Promise<CanaryResult<MintedCanary>> => call({ method: "POST", body }, readMinted, opts)
export const revokeCanary = (id: string, opts: CallOptions = {}): Promise<CanaryResult<true>> => call({ method: "DELETE", id }, () => true, opts)

// ---- Shared by the routes under /api/canaries ----

const NO_STORE = { "Cache-Control": "no-store" }

/** As for the analyst: gideon rejecting our token is a 502 here, never a 401. */
const STATUS: Record<CanaryErrorCode, number> = {
  off: 404, invalid: 400, not_found: 404, exists: 409, too_large: 413, rate_limited: 429, unavailable: 503,
  unauthorized: 502, misconfigured: 502, unreachable: 502, timeout: 504,
}

export function canaryFailure(code: CanaryErrorCode, retryAfterMs?: number | null) {
  const retryAfter = retryAfterMs ? Math.ceil(retryAfterMs / 1000) : undefined
  const body: CanaryFailure = { error: st(CANARY_ERRORS[code]), code, ...(retryAfter ? { retryAfter } : {}) }
  return NextResponse.json(body, { status: STATUS[code], headers: { ...NO_STORE, ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } })
}

export const canaryJson = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE })

/** gideon allows 30 requests a minute by default, for reads and writes together. */
const allowRead = clientLimiter(20, 30)
const allowWrite = clientLimiter(10, 20)

/** The checks before any request to gideon. Null when it may proceed. */
export function guardCanary(req: Request, write: boolean) {
  const refused = write ? guardOrigin(req) : null
  if (refused) return refused
  if (canaryConfig() === null) return canaryFailure("off")
  const client = req.headers.get("x-forwarded-for")?.split(",")[0].trim().slice(0, 64) || "direct"
  const wait = (write ? allowWrite : allowRead)(client)
  return wait ? canaryFailure("rate_limited", wait) : null
}

export async function handleRevoke(req: Request, id: string) {
  const refused = guardCanary(req, true)
  if (refused) return refused
  const r = await revokeCanary(id)
  return r.ok ? new NextResponse(null, { status: 204, headers: NO_STORE }) : canaryFailure(r.code, r.retryAfterMs)
}
