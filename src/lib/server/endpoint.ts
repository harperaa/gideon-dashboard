// Address and token of an optional gideon listener (live events, analyst), server-side only.

export interface Endpoint {
  url: string
  token: string
  /** The URL for logs: origin and path only (it never holds credentials). */
  label: string
}
export type EndpointResult = { ok: true; config: Endpoint } | { ok: false; error: string } | null

/**
 * Reads `<prefix>_URL` (a base URL, or the full URL ending in `path`) and `<prefix>_TOKEN`.
 * Empty URL: the feature is off (null). Only http(s), and no credentials, query or
 * fragment in the URL: the token goes in a header.
 */
export function endpointConfig(prefix: string, path: string, env: Record<string, string | undefined> = process.env): EndpointResult {
  const raw = env[`${prefix}_URL`]?.trim()
  if (!raw) return null
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return { ok: false, error: `${prefix}_URL is not a valid URL` }
  }
  // Error messages never repeat the value: it might hold a secret.
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: `${prefix}_URL must be http or https` }
  if (u.username || u.password) return { ok: false, error: `${prefix}_URL must not contain credentials; set ${prefix}_TOKEN` }
  if (u.search || u.hash) return { ok: false, error: `${prefix}_URL must not have a query or fragment; set ${prefix}_TOKEN` }
  const base = u.pathname.replace(/\/+$/, "")
  u.pathname = base.endsWith(path) ? base : `${base}${path}`
  return { ok: true, config: { url: u.toString(), token: env[`${prefix}_TOKEN`]?.trim() ?? "", label: u.origin + u.pathname } }
}

/** Retry-After as milliseconds (seconds or an HTTP date), clamped to 1 s – `max` (10 min); null when absent or unreadable. */
export function parseRetryAfter(v: string | null | undefined, now = Date.now(), max = 600_000): number | null {
  if (!v) return null
  const s = v.trim()
  const ms = /^\d+$/.test(s) ? Number(s) * 1000 : Date.parse(s) - now
  if (!Number.isFinite(ms)) return null
  return Math.min(max, Math.max(1_000, ms))
}
