import { afterEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { proxy } from "@/proxy"
import { buildCsp } from "@/lib/security-headers"

function directives(csp: string) {
  return Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]))
}

afterEach(() => vi.unstubAllEnvs())

describe("Content-Security-Policy", () => {
  it("is restrictive and nonce-based in production", () => {
    const d = directives(buildCsp("abc123"))
    expect(d["default-src"]).toEqual(["'self'"])
    expect(d["script-src"]).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"])
    expect(d["object-src"]).toEqual(["'none'"])
    expect(d["base-uri"]).toEqual(["'none'"])
    expect(d["frame-ancestors"]).toEqual(["'none'"])
    expect(d["form-action"]).toEqual(["'self'"])
    expect(d["connect-src"]).toEqual(["'self'"])
    expect(d["img-src"]).toEqual(["'self'", "data:"])
    expect(buildCsp("x")).not.toMatch(/unsafe-eval/)
    expect(d["script-src"]).not.toContain("'unsafe-inline'")
  })

  it("only adds 'unsafe-eval' in development", () => {
    expect(directives(buildCsp("x", true))["script-src"]).toContain("'unsafe-eval'")
  })
})

describe("proxy", () => {
  const expectSecurityHeaders = (res: Response) => {
    expect(res.headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/)
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("referrer-policy")).toBe("no-referrer")
    expect(res.headers.get("x-frame-options")).toBe("DENY")
  }

  it("sets the headers and a fresh nonce on every response", () => {
    vi.stubEnv("DASHBOARD_USER", "admin")
    vi.stubEnv("DASHBOARD_PASSWORD", "pw")
    const headers = { authorization: `Basic ${btoa("admin:pw")}` }
    const a = proxy(new NextRequest("http://localhost/events", { headers }))
    const b = proxy(new NextRequest("http://localhost/api/events", { headers }))
    expectSecurityHeaders(a)
    expectSecurityHeaders(b)
    expect(a.headers.get("content-security-policy")).not.toBe(b.headers.get("content-security-policy"))
    // Next.js reads the nonce from the forwarded request CSP header.
    expect(a.headers.get("x-middleware-request-content-security-policy")).toBe(a.headers.get("content-security-policy"))
  })

  it("keeps Basic auth working when credentials are configured", () => {
    vi.stubEnv("DASHBOARD_USER", "admin")
    vi.stubEnv("DASHBOARD_PASSWORD", "s3:cret")
    const denied = proxy(new NextRequest("http://localhost/events"))
    expect(denied.status).toBe(401)
    expect(denied.headers.get("www-authenticate")).toContain("Basic")
    expectSecurityHeaders(denied)

    const wrong = proxy(new NextRequest("http://localhost/", { headers: { authorization: `Basic ${btoa("admin:nope")}` } }))
    expect(wrong.status).toBe(401)
    const garbage = proxy(new NextRequest("http://localhost/", { headers: { authorization: "Basic %%%" } }))
    expect(garbage.status).toBe(401)

    const ok = proxy(new NextRequest("http://localhost/events", { headers: { authorization: `Basic ${btoa("admin:s3:cret")}` } }))
    expect(ok.status).toBe(200)
    expectSecurityHeaders(ok)

    const asset = proxy(new NextRequest("http://localhost/_next/static/chunks/x.js"))
    expect(asset.status).toBe(200)
    expectSecurityHeaders(asset)
  })
})
