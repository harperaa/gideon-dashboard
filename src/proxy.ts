import { NextRequest, NextResponse } from "next/server"
import { buildCsp, SECURITY_HEADERS } from "@/lib/security-headers"
import { safeQuery } from "@/lib/server/always-mask"
import { checkLogin, loginRefusal } from "@/lib/server/login"

// Paths that skip the login (static build output). They still get the security headers.
const PUBLIC_ASSET = /^\/(?:_next\/static|favicon\.ico)(?:\/|$)/

function withSecurityHeaders(res: NextResponse, csp: string) {
  res.headers.set("Content-Security-Policy", csp)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v)
  return res
}

/**
 * Nothing but static build output passes without the login; when none is configured, that
 * means nobody gets in. Requests with a body are refused even earlier, by the body gate
 * (src/lib/server/body-gate.ts), because Next.js reads the body before it answers from here.
 *
 * Every response gets a strict CSP plus nosniff / no-referrer / DENY framing.
 * Pages get a fresh per-request script nonce; Next.js reads it from the request's
 * CSP header and stamps it on its own bootstrap and inline RSC scripts.
 */
export function proxy(req: NextRequest) {
  const nonce = btoa(crypto.randomUUID())
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development")

  const access = PUBLIC_ASSET.test(req.nextUrl.pathname) ? "allowed" : checkLogin(req.headers.get("authorization"))
  if (access !== "allowed") {
    const { body, ...init } = loginRefusal(access)
    return withSecurityHeaders(new NextResponse(body, init), csp)
  }

  // A page keeps what is in its URL on the screen. One with a value that is always masked,
  // from an old bookmark or typed by hand, goes to the same page with a reference to it.
  if ((req.method === "GET" || req.method === "HEAD") && !/^\/(?:api|_next)\//.test(req.nextUrl.pathname)) {
    const query = safeQuery(req.nextUrl.searchParams)
    if (query) {
      const url = req.nextUrl.clone()
      url.search = query.toString()
      return withSecurityHeaders(NextResponse.redirect(url, { status: 307, headers: { "Cache-Control": "no-store" } }), csp)
    }
  }

  const requestHeaders = new Headers(req.headers)
  requestHeaders.set("x-nonce", nonce)
  requestHeaders.set("Content-Security-Policy", csp)
  return withSecurityHeaders(NextResponse.next({ request: { headers: requestHeaders } }), csp)
}

// Runs on every path so static assets and API responses carry the headers too.
export const config = { matcher: ["/:path*"] }
