import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net, { type AddressInfo } from "node:net"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { closeUpgrades } from "../scripts/close-upgrades.mjs"

// The dashboard has no WebSocket route: scripts/serve.mjs refuses upgrade requests in production.

const ROOT = path.resolve(import.meta.dirname, "..")
const SERVE = path.join(ROOT, "scripts/serve.mjs")
const GOOD = `Basic ${btoa("admin:pw")}`

const raw = (...head: string[]) => [...head, "Host: localhost", "", ""].join("\r\n")
const upgrade = (url: string, authorization?: string) =>
  raw(
    `GET ${url} HTTP/1.1`, "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==",
    ...(authorization ? [`Authorization: ${authorization}`] : []),
  )
/** Everything the server answers to `text` until it closes the connection, or null if it doesn't. */
const answer = (port: number, text: string, waitMs = 3000) =>
  new Promise<string | null>((resolve) => {
    let got = ""
    const client = net.connect(port, "127.0.0.1", () => client.write(text))
    const timer = setTimeout(() => (resolve(null), client.destroy()), waitMs)
    client.on("data", (d) => (got += d)).on("error", () => {}).on("close", () => (clearTimeout(timer), resolve(got)))
  })
/** Sends an upgrade request and resets the connection as soon as it is written. */
const reset = (port: number) =>
  new Promise<void>((resolve) => {
    const client = net.connect(port, "127.0.0.1", () => client.write(upgrade("/"), () => client.resetAndDestroy()))
    client.on("error", () => {}).on("close", () => resolve())
  })
const REFUSED = /^HTTP\/1\.1 400 Bad Request\r\n[^]*Connection: close\r\n\r\nWebSocket is not supported$/

describe("closeUpgrades", () => {
  const BIG = 5 * 1024 * 1024
  let server: http.Server
  let port: number
  let passed: number
  beforeEach(async () => {
    passed = 0
    server = http.createServer((req, res) => {
      if (req.url === "/held") return
      if (req.url === "/last") res.setHeader("Connection", "close")
      if (req.url !== "/big") return void setTimeout(() => res.end("passed"), req.url === "/slow" ? 200 : 0)
      // Goes on only when the client has taken the last piece, as Next.js does.
      let left = BIG
      const more = () => {
        while (left > 0) {
          left -= 65536
          if (!res.write("x".repeat(65536))) return void res.once("drain", more)
        }
        res.end()
      }
      res.setHeader("Content-Length", BIG)
      more()
    })
    server.on("upgrade", () => passed++)
    closeUpgrades(server)
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    port = (server.address() as AddressInfo).port
  })
  afterEach(() => {
    expect(passed).toBe(0)
    server.closeAllConnections()
    server.close()
  })
  /** The server's side of the next connection. */
  const accepted = () => new Promise<net.Socket>((r) => server.once("connection", r))

  it("answers, closes, and leaves other requests alone", async () => {
    expect(await answer(port, upgrade("/"))).toMatch(REFUSED)
    expect(await answer(port, upgrade("/").replace("GET", "HEAD"))).toMatch(/^HTTP\/1\.1 400 [^]*\r\n\r\n$/)
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("passed")
  })
  it("cuts off a client that neither reads nor closes", async () => {
    const socket = accepted()
    const client = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true }, () => client.write(upgrade("/")))
    client.pause().on("error", () => {})
    const s = await socket
    await vi.waitFor(() => expect(s.destroyed).toBe(true), { timeout: 3000 })
    client.destroy()
  })
  it("isn't harmed by a client that resets the connection", async () => {
    for (let i = 0; i < 5; i++) {
      const socket = accepted()
      await reset(port)
      const s = await socket
      await vi.waitFor(() => expect(s.destroyed).toBe(true), { timeout: 3000 })
    }
    // The same without depending on when the reset arrives: an error nobody listens for would be thrown.
    const socket = accepted()
    expect(await answer(port, upgrade("/"))).toMatch(REFUSED)
    expect((await socket).emit("error", new Error("reset"))).toBe(true)
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200)
  })
  it("lets earlier requests on the same connection have their answers first", async () => {
    expect(await answer(port, raw("GET / HTTP/1.1") + upgrade("/"))).toMatch(/^HTTP\/1\.1 200 [^]*passedHTTP\/1\.1 400 /)
    expect(await answer(port, raw("GET /slow HTTP/1.1") + raw("GET / HTTP/1.1") + upgrade("/"))).toMatch(/^HTTP\/1\.1 200 [^]*passedHTTP\/1\.1 200 [^]*passedHTTP\/1\.1 400 /)
    const big = (await answer(port, raw("GET /big HTTP/1.1") + upgrade("/")))!
    expect(big.split("x".repeat(BIG))).toEqual([expect.stringMatching(/^HTTP\/1\.1 200 /), expect.stringMatching(REFUSED)])
    // An answer that is the last one on its connection stays the last one.
    expect(await answer(port, raw("GET /last HTTP/1.1") + upgrade("/"))).toMatch(/^HTTP\/1\.1 200 [^]*passed$/)
  })
  it("doesn't wait for ever for an earlier answer", async () => {
    const start = performance.now()
    expect(await answer(port, raw("GET /held HTTP/1.1") + upgrade("/"), 8000)).toBe("")
    expect(performance.now() - start).toBeGreaterThan(4000)
  }, 10_000)
})

describe("scripts/serve.mjs", () => {
  it("installs it before Next.js, and only for start", () => {
    // Stands in for Next.js, and tells whether the servers it would create are covered.
    const next = `import http from "node:http"; import M from "node:module"; const load = M._load; M._load = (id, ...rest) => /next.dist.bin.next$/.test(id) ? console.log("covered", Object.hasOwn(http.Server.prototype, "emit")) : load(id, ...rest)`
    const run = (mode: string) => spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(next)}`, SERVE, mode], { cwd: ROOT, encoding: "utf8" }).stdout.trim()
    expect([run("start"), run("dev")]).toEqual(["covered true", "covered false"])
  })
})

// The real production server. CI builds first.
describe.skipIf(!fs.existsSync(path.join(ROOT, ".next/BUILD_ID")))("the production server", () => {
  const servers: ChildProcess[] = []
  let dir: string
  beforeAll(() => {
    fs.mkdirSync(path.join(ROOT, ".tmp"), { recursive: true })
    dir = fs.mkdtempSync(path.join(ROOT, ".tmp/upgrades-"))
  })
  afterAll(async () => {
    await Promise.all(servers.map((c) => c.exitCode === null && c.signalCode === null && new Promise((resolve) => c.once("exit", resolve).kill("SIGKILL"))))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  async function start(env: Record<string, string> = {}) {
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = s.address() as AddressInfo
        s.close(() => resolve(port))
      })
    })
    const child = spawn(process.execPath, [SERVE, "start"], {
      cwd: ROOT,
      env: {
        ...process.env, NODE_ENV: "production", PORT: String(port), DASHBOARD_HOST: "", DASHBOARD_USER: "admin", DASHBOARD_PASSWORD: "pw", ALERTS_DISABLED: "true",
        GIDEON_DIR: dir, DASHBOARD_DATA_DIR: dir, GIDEON_LOG_FILE: path.join(dir, "gideon.log"), ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    servers.push(child)
    const out = { log: "" }
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out.log += d))
    const get = () => fetch(`http://127.0.0.1:${port}/api/gideon/restart`, { headers: { authorization: GOOD } }).then((r) => r.status)
    return { port, child, out, get, ready: () => vi.waitFor(get, { timeout: 25_000, interval: 100 }) }
  }

  it.each(["production", "development"])("refuses upgrades on any path, with and without the login, with NODE_ENV=%s", async (NODE_ENV) => {
    const s = await start({ NODE_ENV })
    await s.ready()
    for (const url of ["/", "/api/live", "/none"]) {
      for (const login of [undefined, `Basic ${btoa("admin:no")}`, GOOD]) expect(await answer(s.port, upgrade(url, login))).toMatch(REFUSED)
    }
    expect(await s.get()).toBe(200)
  }, 30_000)

  it.each([
    ["refuses them", async (port: number) => {
      for (const login of [undefined, GOOD]) expect(await answer(port, upgrade("/api/live", login), 1000)).toMatch(REFUSED)
    }],
    ["isn't harmed by clients that reset the connection", async (port: number) => {
      for (let i = 0; i < 5; i++) await reset(port)
    }],
  ])("%s while it is still starting, and then runs normally", async (_, send) => {
    // Next.js reads this file when the port is open, before it runs src/instrumentation.ts.
    const s = await start({ NODE_OPTIONS: `--import ${pathToFileURL(path.join(import.meta.dirname, "slow-fs.mjs"))}`, SLOW_READS: "routes-manifest.json", SLOW_MS: "1500" })
    await vi.waitFor(() => expect(s.out.log).toContain("slow read"), { timeout: 15_000, interval: 10 })
    let started = false
    const first = s.get().finally(() => (started = true))
    first.catch(() => {}) // a failure shows below
    await send(s.port)
    expect(started).toBe(false)
    expect(await first).toBe(200)
    expect(await answer(s.port, upgrade("/"))).toMatch(REFUSED)
    expect(await s.get()).toBe(200)
    expect(s.child.exitCode).toBeNull()
  }, 30_000)
})
