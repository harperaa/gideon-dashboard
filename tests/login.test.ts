import fs from "node:fs"
import path from "node:path"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parse } from "yaml"
import { proxy } from "@/proxy"
import { loginWarnings, noAuthExposed } from "@/lib/server/login"

// The dashboard is never served without a login, except under `next dev` on request.

const basic = (user: string, password: string) => ({ authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}` })
const visit = (url = "/events", headers: Record<string, string> = {}) => proxy(new NextRequest(`http://localhost${url}`, { headers }))

function env(vars: { user?: string; password?: string; allow?: string; mode?: string; host?: string }) {
  vi.stubEnv("DASHBOARD_HOST", "host" in vars ? vars.host : "127.0.0.1") // what scripts/serve.mjs sets
  vi.stubEnv("DASHBOARD_USER", vars.user)
  vi.stubEnv("DASHBOARD_PASSWORD", vars.password)
  vi.stubEnv("DASHBOARD_ALLOW_NO_AUTH", vars.allow)
  vi.stubEnv("NODE_ENV", vars.mode ?? "production")
}
beforeEach(() => env({}))
afterEach(() => vi.unstubAllEnvs())

const INCOMPLETE = [
  ["no user", { password: "pw" }],
  ["no password", { user: "admin" }],
  ["an empty user", { user: "", password: "pw" }],
  ["an empty password", { user: "admin", password: "" }],
  ["neither", {}],
  ["both empty", { user: "", password: "" }],
] as const

describe("without a complete login", () => {
  it.each(INCOMPLETE)("answers 503 with %s", async (_, vars) => {
    for (const mode of ["production", "development"]) {
      env({ ...vars, mode })
      for (const url of ["/", "/events", "/api/config/core", "/window.svg", "/_next/image?url=%2Fwindow.svg&w=64&q=75"]) {
        const res = visit(url)
        expect(res.status).toBe(503)
        expect(res.headers.get("content-type")).toMatch(/^text\/plain/)
        expect(res.headers.get("x-frame-options")).toBe("DENY")
        expect(await res.text()).toContain("login is not configured")
      }
      // Guessing the missing half doesn't help.
      expect(visit("/", basic("", "")).status).toBe(503)
      expect(visit("/", basic("admin", "")).status).toBe(503)
      expect(visit("/", basic("", "pw")).status).toBe(503)
    }
  })

  it("still serves static build assets", () => {
    for (const url of ["/_next/static/chunks/x.js", "/favicon.ico"]) expect(visit(url).status).toBe(200)
    for (const url of ["/_next/staticx", "/_next/static/../../api/events", "/api/_next/static/x"]) expect(visit(url).status).toBe(503)
  })
})

describe("DASHBOARD_ALLOW_NO_AUTH", () => {
  it.each(INCOMPLETE)("opens the dev server with %s, and never production", (_, vars) => {
    env({ ...vars, allow: "1", mode: "development" })
    expect(visit().status).toBe(200)
    env({ ...vars, allow: "1", mode: "production" })
    expect(visit().status).toBe(503)
  })
  it("is refused unless the server is started on a loopback address", () => {
    const status = (host: string | undefined, mode = "development") => (env({ allow: "1", mode, host }), visit().status)
    for (const host of ["127.0.0.1", "127.1.2.3", "::1", "localhost"]) expect([status(host), status(host, "production")]).toEqual([200, 503])
    // Without DASHBOARD_HOST it is a bare `next dev`, which listens on every interface.
    for (const host of ["0.0.0.0", "::", "192.0.2.10", "2001:db8::1", "dashboard.example.com", "localhost.example.com", "", undefined]) expect(status(host)).toBe(503)
  })
  it("needs exactly 1", () => {
    for (const allow of ["", "0", "false", "true"]) {
      env({ allow, mode: "development" })
      expect(visit().status).toBe(503)
    }
  })
  it("doesn't switch off a configured login", () => {
    env({ user: "admin", password: "pw", allow: "1", mode: "development" })
    expect(visit().status).toBe(401)
    expect(visit("/", basic("admin", "pw")).status).toBe(200)
  })
})

describe("noAuthExposed", () => {
  const LOOPBACK = ["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"]
  const OTHER = ["0.0.0.0", "::", "192.0.2.10", "2001:db8::1", "::ffff:192.0.2.10", "1270.0.0.1", "", undefined]
  it("catches a development server without a login that listens elsewhere than DASHBOARD_HOST says", () => {
    env({ allow: "1", mode: "development" })
    expect(LOOPBACK.map(noAuthExposed)).toEqual(LOOPBACK.map(() => false))
    expect(OTHER.map(noAuthExposed)).toEqual(OTHER.map(() => true))
    // The login, or the plain 503, decides in all other cases.
    for (const vars of [{ allow: "1", mode: "production" }, { mode: "development" }, { allow: "1", mode: "development", user: "admin", password: "pw" }]) {
      env(vars)
      expect(OTHER.map(noAuthExposed)).toEqual(OTHER.map(() => false))
    }
  })
})

describe("with a login", () => {
  it("accepts only the right credentials", () => {
    env({ user: "admin", password: "pä:ss" })
    expect(visit("/", basic("admin", "pä:ss")).status).toBe(200)
    for (const [u, p] of [["admin", "pä"], ["admin", ""], ["", "pä:ss"], ["Admin", "pä:ss"], ["admin", "pä:ss "]]) {
      expect(visit("/", basic(u, p)).status).toBe(401)
    }
    for (const authorization of ["", "Basic", "Basic ", "Basic %%%", "Bearer pw", "Basic YWRtaW4="]) {
      const res = visit("/", { authorization })
      expect(res.status).toBe(401)
      expect(res.headers.get("www-authenticate")).toContain("Basic")
    }
    expect(visit("/_next/static/chunks/x.js").status).toBe(200)
  })
})

describe("startup warnings", () => {
  it("say when the login is missing or the dev variable is ignored", () => {
    expect(loginWarnings()).toEqual([expect.stringContaining("DASHBOARD_USER and DASHBOARD_PASSWORD")])
    env({ allow: "1" })
    expect(loginWarnings()).toEqual([expect.stringContaining("DASHBOARD_ALLOW_NO_AUTH is ignored"), expect.stringContaining("503")])
    env({ user: "admin", password: "pw", allow: "1" })
    expect(loginWarnings()).toEqual([expect.stringContaining("DASHBOARD_ALLOW_NO_AUTH is ignored")])
    env({ allow: "1", mode: "development" })
    expect(loginWarnings()).toEqual([expect.stringContaining("open to everyone on this computer")])
    for (const host of ["0.0.0.0", undefined]) {
      env({ allow: "1", mode: "development", host })
      expect(loginWarnings()).toEqual([expect.stringContaining(`refused: it needs a loopback address, and DASHBOARD_HOST is ${host ?? "not set"}`), expect.stringContaining("503")])
    }
    env({ user: "admin", password: "pw" })
    expect(loginWarnings()).toEqual([])
  })
})

describe("deploy/docker-compose.yml", () => {
  it("publishes the port on localhost only", () => {
    const compose = parse(fs.readFileSync(path.resolve(import.meta.dirname, "../deploy/docker-compose.yml"), "utf8"))
    expect(compose.services.dashboard.ports).toEqual(["127.0.0.1:3000:3000"])
  })
})
