// Client for gideon's operator upload (`POST /artifacts`), called only from the server.
// As for the analyst, the bearer token goes in the Authorization header to the configured
// host and nowhere else. The file is never written to disk, logged or looked into here.
import { FILENAME_HEADER, readUploadResult, UPLOAD_TYPE, type UploadErrorCode, type UploadResult } from "@/lib/upload"
import { parseObject, readBounded } from "./analyst"
import { endpointConfig, parseRetryAfter, type EndpointResult } from "./endpoint"

/**
 * GIDEON_UPLOAD_URL (base URL, or the full `…/artifacts` URL) and GIDEON_UPLOAD_TOKEN.
 * gideon never runs the upload API without a token, so a missing one is a config error.
 */
export function uploadConfig(env: Record<string, string | undefined> = process.env): EndpointResult {
  const r = endpointConfig("GIDEON_UPLOAD", "/artifacts", env)
  if (r?.ok && !r.config.token) return { ok: false, error: "GIDEON_UPLOAD_TOKEN is not set" }
  return r
}

/** gideon takes up to 60 s to receive a file and 30 s to store it. */
const TIMEOUT_MS = 100_000
const MAX_RESPONSE_BYTES = 16 * 1024

/** gideon's own cap for the label. */
const MAX_NAME_BYTES = 255
const MAX_NAME_HEADER = 4096

/** The file name from the browser's percent-encoded header: one line, cut to gideon's cap. "" when unusable. */
export function fileLabel(header: string | null): string {
  if (!header || header.length > MAX_NAME_HEADER) return ""
  let name: string
  try {
    name = decodeURIComponent(header).replace(/\p{Cc}/gu, "_").trim()
  } catch {
    return ""
  }
  let out = ""
  let bytes = 0
  for (const c of name) {
    bytes += Buffer.byteLength(c)
    if (bytes > MAX_NAME_BYTES) break
    out += c
  }
  return out
}

export type SendResult =
  | { ok: true; result: UploadResult }
  | { ok: false; code: UploadErrorCode; retryAfterMs?: number | null; result?: UploadResult }

/** Hands one complete file to gideon. */
export async function sendSample(
  data: Uint8Array<ArrayBuffer>,
  name: string,
  opts: { config?: EndpointResult; fetch?: typeof fetch; signal?: AbortSignal; log?: (m: string) => void; timeoutMs?: number } = {},
): Promise<SendResult> {
  const cfg = opts.config === undefined ? uploadConfig() : opts.config
  const log = opts.log ?? ((m: string) => console.log(m))
  if (cfg === null) return { ok: false, code: "off" }
  if (!cfg.ok) {
    log(`upload: ${cfg.error}`)
    return { ok: false, code: "misconfigured" }
  }
  const { url, token, label } = cfg.config
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout
  let status: number
  let retryAfter: string | null
  let body: Record<string, unknown> | null
  try {
    const res = await (opts.fetch ?? fetch)(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": UPLOAD_TYPE,
        Accept: "application/json",
        // Header values are bytes: this puts the name on the wire as UTF-8.
        ...(name ? { [FILENAME_HEADER]: Buffer.from(name, "utf8").toString("latin1") } : {}),
      },
      body: data,
      signal,
      cache: "no-store",
      // Never follow a redirect: the token and the file must only ever go to the configured host.
      redirect: "error",
    })
    status = res.status
    retryAfter = res.headers.get("retry-after")
    body = parseObject(await readBounded(res.body, MAX_RESPONSE_BYTES, signal))
  } catch {
    if (opts.signal?.aborted) return { ok: false, code: "unreachable" } // the browser left; nobody reads this
    log(timeout.aborted ? `upload: ${label} timed out` : `upload: cannot reach ${label}`)
    return { ok: false, code: timeout.aborted ? "timeout" : "unreachable" }
  }

  const result = readUploadResult(body)
  if (status === 200 || status === 201) {
    if (result) return { ok: true, result }
    log(`upload: ${label} sent an answer that is not valid`)
    return { ok: false, code: "misconfigured" }
  }
  // The status only: an upstream error text is neither logged nor passed on.
  log(`upload: ${label} answered ${status}`)
  switch (status) {
    case 400:
      return { ok: false, code: "invalid" }
    case 401:
    case 403:
      return { ok: false, code: "unauthorized" }
    case 413:
      return { ok: false, code: "too_large" }
    case 429:
      return { ok: false, code: "rate_limited", retryAfterMs: parseRetryAfter(retryAfter) }
    case 503:
      return { ok: false, code: "busy", retryAfterMs: parseRetryAfter(retryAfter) }
    case 507:
      return { ok: false, code: "full", ...(result ? { result } : {}) }
    default:
      return { ok: false, code: status >= 500 ? "failed" : "misconfigured" }
  }
}
