import { NextResponse } from "next/server"
import { st } from "./lang"
import { isJson, isSameOrigin } from "./same-origin"

const NO_STORE = { "Cache-Control": "no-store" }

export const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE })

/** Sliding-window limiter: records an attempt, false when the limit is exceeded. */
export function limiter(limit: number, windowMs = 60_000) {
  let hits: number[] = []
  return (now = Date.now()): boolean => {
    hits = hits.filter((t) => now - t < windowMs)
    if (hits.length >= limit) return false
    hits.push(now)
    return true
  }
}

/**
 * CSRF guard for a mutating request without a rate limit: same origin (403) and,
 * when the route reads a body, a JSON content type (415). Null when it may proceed.
 */
export function guardOrigin(req: Request, { json = true }: { json?: boolean } = {}): NextResponse | null {
  if (!isSameOrigin(req)) return fail(st("拒绝跨站请求"), 403)
  if (json && !isJson(req)) return fail(st("请求必须是 JSON"), 415)
  return null
}

/**
 * Checks for a mutating API request (behind the proxy's Basic auth): same origin
 * (403), a JSON body (415) and the route's rate limit (429). Returns the error
 * response, or null when the request may proceed.
 */
export function guardWrite(req: Request, allow: () => boolean): NextResponse | null {
  if (!isSameOrigin(req)) return fail(st("拒绝跨站请求"), 403)
  if (!isJson(req)) return fail(st("请求必须是 JSON"), 415)
  if (!allow()) return fail(st("请求过于频繁，请稍后再试"), 429)
  return null
}
