// The dashboard's login (HTTP Basic), shared by src/proxy.ts and the body gate.
// It fails closed: without DASHBOARD_USER and DASHBOARD_PASSWORD nothing is served.
import { createHash, timingSafeEqual } from "node:crypto"

export type Access = "allowed" | "denied" | "unconfigured"

const configured = () => !!process.env.DASHBOARD_USER && !!process.env.DASHBOARD_PASSWORD
/**
 * The escape for local development. NODE_ENV is spelled out so that `next build` fixes it to
 * "production": setting it when the built server starts doesn't open the dashboard.
 */
const noAuthRequested = () => process.env.NODE_ENV !== "production" && process.env.DASHBOARD_ALLOW_NO_AUTH === "1"

/** 127.0.0.0/8 or ::1, also written as IPv4 in IPv6. Anything else, or unknown, is not loopback. */
const isLoopback = (address: string | undefined) => !!address && /^(?:(?:::ffff:)?127(?:\.\d{1,3}){3}|::1)$/i.test(address)

/**
 * Only for a server on loopback. scripts/serve.mjs sets DASHBOARD_HOST to the address it
 * passes to Next.js; a bare `next dev` doesn't, and listens on every interface.
 */
const noAuthAllowed = () => noAuthRequested() && (process.env.DASHBOARD_HOST === "localhost" || isLoopback(process.env.DASHBOARD_HOST))

/**
 * Whether a server that really listens on `address` must refuse everything, although
 * DASHBOARD_HOST says loopback. For the body gate, which knows the address. The check above is
 * still needed: Next.js accepts requests a moment before the gate is installed.
 */
export const noAuthExposed = (address: string | undefined) => !configured() && noAuthAllowed() && !isLoopback(address)

/** Constant-time for any two strings: digests have the same length. */
function same(a: string, b: string) {
  const digest = (s: string) => createHash("sha256").update(s).digest()
  return timingSafeEqual(digest(a), digest(b))
}

/** What the Authorization header of a request allows. A configured login is always enforced. */
export function checkLogin(authorization: string | null | undefined): Access {
  if (!configured()) return noAuthAllowed() ? "allowed" : "unconfigured"
  if (!authorization?.startsWith("Basic ")) return "denied"
  const [user, ...rest] = Buffer.from(authorization.slice(6), "base64").toString("utf8").split(":")
  // Both are always compared, so the time doesn't tell which one was wrong.
  const userOk = same(user, process.env.DASHBOARD_USER!)
  const passwordOk = same(rest.join(":"), process.env.DASHBOARD_PASSWORD!)
  return userOk && passwordOk ? "allowed" : "denied"
}

export interface Refusal {
  status: number
  headers: Record<string, string>
  body: string
}

const TEXT = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }

/** The answer to a request that may not pass. */
export function loginRefusal(access: Exclude<Access, "allowed">): Refusal {
  return access === "denied"
    ? { status: 401, headers: { ...TEXT, "WWW-Authenticate": 'Basic realm="gideon-dashboard"' }, body: "Authentication required" }
    : { status: 503, headers: TEXT, body: "The dashboard login is not configured. Set DASHBOARD_USER and DASHBOARD_PASSWORD, then restart." }
}

/** What the operator should know about the login when the server starts. */
export function loginWarnings(): string[] {
  const warnings: string[] = []
  if (process.env.NODE_ENV === "production" && process.env.DASHBOARD_ALLOW_NO_AUTH) {
    warnings.push("DASHBOARD_ALLOW_NO_AUTH is ignored in production: the dashboard is never served without a login.")
  }
  if (!configured()) {
    if (noAuthRequested() && !noAuthAllowed()) {
      warnings.push(`DASHBOARD_ALLOW_NO_AUTH is refused: it needs a loopback address, and DASHBOARD_HOST is ${process.env.DASHBOARD_HOST || "not set"}. Use \`pnpm dev:local\`.`)
    }
    warnings.push(
      noAuthAllowed()
        ? "DASHBOARD_ALLOW_NO_AUTH=1: the dashboard is open to everyone on this computer. For local development only."
        : "The dashboard login is not configured: every request gets a 503 until DASHBOARD_USER and DASHBOARD_PASSWORD are set.",
    )
  }
  return warnings
}
