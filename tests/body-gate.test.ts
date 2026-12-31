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
const upgrade = (url: string, authorization?: string) => [
  `GET ${url} HTTP/1.1`,
  "Connection: Upgrade",
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==",
  ...(authorization ? [`Authorization: ${authorization}`] : []),
]
const raw = (head: string[]) => [...head, "Host: localhost", "", ""].join("\r\n")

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

describe("upgrade requests", () => {
  let server: http.Server
  let port: number
  let passed: net.Socket[] // connections that got past the gate
  let held: http.ServerResponse[] // requests to /held, which get no answer
  beforeEach(async () => {
    vi.stubEnv("NODE_ENV", "production")
    passed = []
    held = []
    server = http.createServer((req, res) => void (req.url === "/held" ? held.push(res) : res.end("passed")))
    server.on("upgrade", (_, socket) => passed.push(socket as net.Socket))
    installBodyGate(server)
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    port = (server.address() as AddressInfo).port
  })
  afterEach(() => {
    passed.forEach((s) => s.destroy())
    server.closeAllConnections()
    server.close()
  })
  /** The server's side of the next connection. */
  const accepted = () => new Promise<net.Socket>((r) => server.once("connection", r))

  it("are answered and closed, with and without the login", async () => {
    for (const login of [undefined, basic("admin", "no"), GOOD]) {
      const a = await send(port, upgrade("/", login), 0)
      expect(a).toMatchObject({ status: 400, body: "WebSocket is not supported" })
      expect(a?.head).toContain("connection: close")
    }
    expect(passed).toHaveLength(0)
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("passed")
  })
  it("are cut off when the client neither reads nor closes", async () => {
    const socket = accepted()
    const client = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true }, () => client.write(raw(upgrade("/"))))
    client.pause().on("error", () => {})
    const s = await socket
    await vi.waitFor(() => expect(s.destroyed).toBe(true), { timeout: 3000 })
    client.destroy()
  })
  it("do no harm when the client resets the connection", async () => {
    for (let i = 0; i < 5; i++) {
      const socket = accepted()
      const client = net.connect(port, "127.0.0.1", () => client.write(raw(upgrade("/")), () => client.resetAndDestroy()))
      client.on("error", () => {})
      const s = await socket
      await vi.waitFor(() => expect(s.destroyed).toBe(true), { timeout: 3000 })
    }
    // The same without depending on when the reset arrives: an error nobody listens for would be thrown.
    const socket = accepted()
    expect((await send(port, upgrade("/"), 0))?.status).toBe(400)
    expect((await socket).emit("error", new Error("reset"))).toBe(true)
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200)
  })
  it("get their answer after an earlier one on the same connection, never in its place", async () => {
    const answers = (first: string, wait: boolean) =>
      new Promise<string>((resolve) => {
        let text = ""
        const head = raw([`GET ${first} HTTP/1.1`])
        const client = net.connect(port, "127.0.0.1", () => client.write(wait ? head : head + raw(upgrade("/"))))
        client.on("data", (d) => {
          if (wait && !text) client.write(raw(upgrade("/")))
          text += d
        })
        client.on("error", () => {}).on("close", () => resolve(text))
      })
    expect(await answers("/", true)).toMatch(/^HTTP\/1\.1 200 [^]*HTTP\/1\.1 400 /)
    expect(await answers("/held", false)).toBe("")
    expect(held).toHaveLength(1)
  })
  it("reach the development server, which needs them for hot reload", async () => {
    vi.stubEnv("NODE_ENV", "development")
    expect(await send(port, upgrade("/_next/hmr"), 0, 300)).toBeNull()
    expect(passed).toHaveLength(1)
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
  it.each([
    ["an existing path, without the login", "/api/live", undefined],
    ["an unknown path, without the login", "/none", undefined],
    ["an existing path, with the login", "/api/live", GOOD],
    ["an unknown path, with the login", "/none", GOOD],
  ])("answers and closes an upgrade request to %s", async (_, url, login) => {
    expect(await send(withLogin.port, upgrade(url, login), 0)).toMatchObject({ status: 400, body: "WebSocket is not supported" })
    expect((await fetch(`http://127.0.0.1:${withLogin.port}/api/gideon/restart`, { headers: { authorization: GOOD } })).status).toBe(200)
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
