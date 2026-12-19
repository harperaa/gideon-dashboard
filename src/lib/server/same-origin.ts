/**
 * CSRF guard for mutating API requests. Browsers send HTTP Basic credentials on
 * cross-site requests too, so auth alone does not stop a forged POST. A request
 * passes when the browser marks it same-origin (Sec-Fetch-Site) or its Origin
 * matches the Host it was sent to; requests with neither header are refused.
 */
export function isSameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site")
  if (site && site !== "same-origin") return false
  const origin = req.headers.get("origin")
  if (!origin) return site === "same-origin"
  let originHost: string
  try {
    originHost = new URL(origin).host
  } catch {
    return false // includes the literal "null" origin
  }
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host
  return originHost === host.split(",")[0].trim()
}

/** JSON bodies cannot be sent cross-origin without a CORS preflight. */
export function isJson(req: Request): boolean {
  return (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() === "application/json"
}
