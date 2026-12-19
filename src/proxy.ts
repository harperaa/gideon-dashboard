import { NextRequest, NextResponse } from "next/server"
import { buildCsp, SECURITY_HEADERS } from "@/lib/security-headers"

// Paths that skip Basic auth (static build output). They still get the security headers.
const PUBLIC_ASSET = /^\/(?:_next\/static|_next\/image|favicon\.ico)(?:\/|$)/

function withSecurityHeaders(res: NextResponse, csp: string) {
  res.headers.set("Content-Security-Policy", csp)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v)
  return res
}

function authorized(req: NextRequest) {
  // Optional HTTP Basic auth. The dashboard can rewrite honeypot configs, so set
  // DASHBOARD_USER / DASHBOARD_PASSWORD whenever it is reachable from a network.
  const user = process.env.DASHBOARD_USER
  const pass = process.env.DASHBOARD_PASSWORD
  if (!user || !pass) return true
  if (PUBLIC_ASSET.test(req.nextUrl.pathname)) return true
  const header = req.headers.get("authorization") ?? ""
  if (!header.startsWith("Basic ")) return false
  try {
    const [u, ...rest] = atob(header.slice(6)).split(":")
    return u === user && rest.join(":") === pass
  } catch {
    return false // malformed base64
  }
}

/**
 * Every response gets a strict CSP plus nosniff / no-referrer / DENY framing.
 * Pages get a fresh per-request script nonce; Next.js reads it from the request's
 * CSP header and stamps it on its own bootstrap and inline RSC scripts.
 */
export function proxy(req: NextRequest) {
  const nonce = btoa(crypto.randomUUID())
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development")

  if (!authorized(req)) {
    return withSecurityHeaders(
      new NextResponse("Authentication required", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="gideon-dashboard"', "Content-Type": "text/plain; charset=utf-8" },
      }),
      csp,
    )
  }

  const requestHeaders = new Headers(req.headers)
  requestHeaders.set("x-nonce", nonce)
  requestHeaders.set("Content-Security-Policy", csp)
  return withSecurityHeaders(NextResponse.next({ request: { headers: requestHeaders } }), csp)
}

// Runs on every path so static assets and API responses carry the headers too.
export const config = { matcher: ["/:path*"] }
