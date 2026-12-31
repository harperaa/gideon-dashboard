import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net, { type AddressInfo } from "node:net"
import path from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { bodyRefusal, installBodyGate, MAX_BODY_BYTES } from "@/lib/server/body-gate"
import { BODY_BUFFER_BYTES } from "@/lib/upload"

// Requests with a body are refused from their headers alone, before Next.js reads the body.

const ROOT = path.resolve(import.meta.dirname, "..")
const UPLOAD = "/api/artifacts/upload"
const basic = (user: string, password: string) => `Basic ${btoa(`${user}:${password}`)}`
const GOOD = basic("admin", "pw")

interface Answer {
  status: number
  head: string
  body: string
}
/**
 * Sends the head and only `sent` bytes of the declared body, and waits for the answer: it can
 * only come when the server doesn't wait for the rest. Null when there is none in time.
 */
function send(port: number, head: string[], sent = 1000, waitMs = 3000) {
  return new Promise<Answer | null>((resolve) => {
    let text = ""
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write([...head, "Host: localhost", "", ""].join("\r\n"))
      if (sent) socket.write(Buffer.alloc(sent, 0x61))
    })
    const finish = () => {
      clearTimeout(timer)
      socket.destroy()
      const [top, body] = text.split("\r\n\r\n")
      resolve(text ? { status: Number(top.split(" ")[1]), head: top.toLowerCase(), body } : null)
    }
    const timer = setTimeout(finish, waitMs)
    socket.on("data", (d) => (text += d))
    socket.on("end", finish)
    socket.on("error", finish)
  })
}
const post = (length: number, authorization?: string, url = UPLOAD) => [
  `POST ${url} HTTP/1.1`,
  `Content-Length: ${length}`,
  "Content-Type: application/octet-stream",
  ...(authorization ? [`Authorization: ${authorization}`] : []),
]

beforeEach(() => {
  vi.stubEnv("DASHBOARD_USER", "admin")
  vi.stubEnv("DASHBOARD_PASSWORD", "pw")
  vi.stubEnv("DASHBOARD_ALLOW_NO_AUTH", undefined)
})
afterEach(() => vi.unstubAllEnvs())

describe("bodyRefusal", () => {
  const status = (headers: http.IncomingHttpHeaders, url = UPLOAD) => bodyRefusal({ headers, url })?.status ?? null

  it("leaves requests without a body to the proxy", () => {
    expect(status({})).toBeNull()
    expect(status({ "content-length": "0" })).toBeNull()
  })
  it("wants the login for any body, on every path", () => {
    for (const url of [UPLOAD, "/", "/_next/static/chunks/x.js"]) {
      expect(status({ "content-length": "1" }, url)).toBe(401)
      expect(status({ "transfer-encoding": "chunked" }, url)).toBe(401)
      expect(status({ "content-length": "1", authorization: basic("admin", "no") }, url)).toBe(401)
    }
    vi.stubEnv("DASHBOARD_PASSWORD", "")
    expect(status({ "content-length": "1", authorization: GOOD })).toBe(503)
  })
  it("allows 10 MiB for uploads only, after login", () => {
    const of = (length: number, url?: string) => status({ "content-length": String(length), authorization: GOOD }, url)
    expect([of(BODY_BUFFER_BYTES), of(BODY_BUFFER_BYTES + 1)]).toEqual([null, 413])
    for (const url of ["/api/config/core", "/api/artifacts/upload/x", "/api/config/core?x=/api/artifacts/upload", "/"]) {
      expect([of(MAX_BODY_BYTES, url), of(MAX_BODY_BYTES + 1, url)]).toEqual([null, 413])
    }
    expect(of(BODY_BUFFER_BYTES, `${UPLOAD}?x=1`)).toBeNull()
    expect(status({ "transfer-encoding": "chunked", authorization: GOOD })).toBe(411)
  })
})

describe("installBodyGate", () => {
  let server: http.Server
  let port: number
  let seen: number // bytes that reached the listener behind the gate
  let calls: number
  beforeEach(async () => {
    seen = calls = 0
    server = http.createServer((req, res) => {
      calls++
      req.on("data", (d) => (seen += d.length)).on("end", () => res.end("passed")).on("error", () => {})
    })
    installBodyGate(server)
    installBodyGate(server) // the second time does nothing
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    port = (server.address() as AddressInfo).port
  })
  afterEach(() => {
    server.closeAllConnections()
    server.close()
  })

  it("answers before the body is complete, without the listener, and closes", async () => {
    const a = await send(port, post(BODY_BUFFER_BYTES))
    expect(a).toMatchObject({ status: 401, body: "Authentication required" })
    for (const h of ["www-authenticate: basic", "connection: close", "x-content-type-options: nosniff", "content-security-policy: "]) expect(a?.head).toContain(h)
    expect((await send(port, post(BODY_BUFFER_BYTES, basic("admin", "no"))))?.status).toBe(401)
    expect((await send(port, ["POST / HTTP/1.1", "Transfer-Encoding: chunked"], 0))?.status).toBe(401)
    expect(calls).toBe(0)
  })
  it("reads no more than a socket's buffers from a client that keeps sending", async () => {
    const closed = await new Promise<number>((resolve) => {
      let read = 0
      server.once("connection", (s) => s.on("close", () => (read = s.bytesRead)))
      const c = net.connect(port, "127.0.0.1", () => {
        c.write([...post(BODY_BUFFER_BYTES), "Host: localhost", "", ""].join("\r\n"))
        c.write(Buffer.alloc(BODY_BUFFER_BYTES))
      })
      c.resume().on("error", () => {}).on("close", () => setTimeout(() => resolve(read), 50))
    })
    expect(closed).toBeGreaterThan(0)
    expect(closed).toBeLessThan(1024 * 1024)
    expect(seen).toBe(0)
  })
  it("passes authenticated bodies and requests without one on unchanged", async () => {
    const res = await fetch(`http://127.0.0.1:${port}${UPLOAD}`, { method: "POST", headers: { authorization: GOOD }, body: new Uint8Array(BODY_BUFFER_BYTES) })
    expect([res.status, await res.text(), seen]).toEqual([200, "passed", BODY_BUFFER_BYTES])
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200)
  })
})

describe("DASHBOARD_ALLOW_NO_AUTH and the listen address", () => {
  const servers: http.Server[] = []
  afterEach(() => servers.splice(0).forEach((s) => (s.closeAllConnections(), s.close())))
  /** What a client on this machine gets from a server listening on `host`. */
  async function statuses(host: string) {
    const server = http.createServer((_, res) => res.end("passed"))
    servers.push(server)
    installBodyGate(server)
    await new Promise<void>((r) => server.listen(0, host, r))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const get = await fetch(url)
    const post = await fetch(url, { method: "POST", body: "x" })
    return [get.status, await get.text(), post.status]
  }
  beforeEach(() => {
    vi.stubEnv("DASHBOARD_USER", "")
    vi.stubEnv("DASHBOARD_PASSWORD", "")
    vi.stubEnv("DASHBOARD_ALLOW_NO_AUTH", "1")
    vi.stubEnv("DASHBOARD_HOST", "127.0.0.1")
    vi.stubEnv("NODE_ENV", "development")
  })

  it("is refused beyond loopback, whatever DASHBOARD_HOST says, even for a client on this machine", async () => {
    expect(await statuses("0.0.0.0")).toEqual([503, expect.stringContaining("login is not configured"), 503])
  })
  it("still opens a development server on loopback", async () => {
    expect(await statuses("127.0.0.1")).toEqual([200, "passed", 200])
  })
  it("doesn't get in the way of a configured login", async () => {
    vi.stubEnv("DASHBOARD_USER", "admin")
    vi.stubEnv("DASHBOARD_PASSWORD", "pw")
    expect(await statuses("0.0.0.0")).toEqual([200, "passed", 401]) // the GET goes on to the proxy
  })
})

// The gate depends on how Next.js starts, so this runs the real server. CI builds first.
describe.skipIf(!fs.existsSync(path.join(ROOT, ".next/BUILD_ID")))("the production server", () => {
  const servers: ChildProcess[] = []
  async function start(env: Record<string, string>) {
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = s.address() as AddressInfo
        s.close(() => resolve(port))
      })
    })
    const child = spawn(process.execPath, [path.join(ROOT, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: "production", GIDEON_DIR: "/nonexistent", GIDEON_UPLOAD_URL: "", ALERTS_DISABLED: "true", DASHBOARD_ALLOW_NO_AUTH: "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    servers.push(child)
    const out = { log: "" }
    child.stdout.on("data", (d) => (out.log += d))
    child.stderr.on("data", (d) => (out.log += d))
    await vi.waitFor(() => fetch(`http://127.0.0.1:${port}/`), { timeout: 25_000, interval: 200 })
    return { port, out }
  }
  let withLogin: Awaited<ReturnType<typeof start>>
  let without: Awaited<ReturnType<typeof start>>
  beforeAll(async () => {
    ;[withLogin, without] = await Promise.all([
      start({ DASHBOARD_USER: "admin", DASHBOARD_PASSWORD: "pw" }),
      // NODE_ENV at run time doesn't bring back the development escape.
      start({ DASHBOARD_USER: "admin", DASHBOARD_PASSWORD: "", DASHBOARD_ALLOW_NO_AUTH: "1", NODE_ENV: "development" }),
    ])
  }, 30_000)
  afterAll(() => servers.forEach((s) => s.kill("SIGKILL")))

  it("refuses an incomplete body without the login, and takes 10 MiB with it", async () => {
    expect((await send(withLogin.port, post(BODY_BUFFER_BYTES)))?.status).toBe(401)
    expect((await send(withLogin.port, post(BODY_BUFFER_BYTES, basic("admin", "no"))))?.status).toBe(401)
    expect((await send(withLogin.port, post(BODY_BUFFER_BYTES, GOOD, "/api/config/core")))?.status).toBe(413)
    const url = `http://127.0.0.1:${withLogin.port}`
    const res = await fetch(url + UPLOAD, { method: "POST", headers: { authorization: GOOD, origin: url, "sec-fetch-site": "same-origin" }, body: new Uint8Array(BODY_BUFFER_BYTES) })
    expect([res.status, (await res.json()).code]).toEqual([404, "off"]) // the route itself: no upload API is set up
  })
  it("fails closed without a complete login, and says so once", async () => {
    const url = `http://127.0.0.1:${without.port}`
    for (const p of ["/", "/api/config/core"]) expect((await fetch(url + p)).status).toBe(503)
    expect((await send(without.port, post(BODY_BUFFER_BYTES)))?.status).toBe(503)
    expect(without.out.log.split("DASHBOARD_ALLOW_NO_AUTH is ignored")).toHaveLength(2)
    expect(without.out.log.split("login is not configured")).toHaveLength(2)
    expect(withLogin.out.log).not.toContain("[login]")
  })
})
