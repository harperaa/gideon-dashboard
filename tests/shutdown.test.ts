import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net, { type AddressInfo } from "node:net"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { RUN_FILE, TRIGGER_TOKEN } from "@/lib/purge/core"

// How the real production server ends on a signal (src/lib/server/shutdown.ts). CI builds first.

const ROOT = path.resolve(import.meta.dirname, "..")
const OWN_IP = "198.51.100.7"
const OTHER_IP = "203.0.113.9"
/** The aim is 2 s. The rest is for slow machines, and is far from the limit of 8 s. */
const SOON = 4000

const children: ChildProcess[] = []
const mocks: http.Server[] = []
let base: string

const listen = (server: net.Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)))

/** gideon: a live stream that never ends, and an analyst that answers only when `answers`. */
async function mockGideon(answers = false) {
  const seen = { live: 0, asked: 0 }
  const server = http.createServer((req, res) => {
    if (req.url === "/events") {
      seen.live++
      res.on("close", () => seen.live--)
      res.writeHead(200, { "Content-Type": "text/event-stream" }).write(": hello\n\n")
    } else {
      seen.asked++
      if (answers) res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ answer: "Nothing unusual.", provider: "mock", model: "mock" }))
    }
  })
  mocks.push(server)
  return { url: `http://127.0.0.1:${await listen(server)}`, seen }
}

async function start(env: Record<string, string> = {}, slow?: { files: string; ms: string }) {
  const dir = fs.mkdtempSync(path.join(base, "case-"))
  const free = net.createServer()
  const port = await listen(free)
  await new Promise((resolve) => free.close(resolve))
  const child = spawn(process.execPath, ["scripts/serve.mjs", "start"], {
    cwd: ROOT,
    env: {
      ...process.env, NODE_ENV: "production", PORT: String(port), DASHBOARD_HOST: "", DASHBOARD_USER: "admin", DASHBOARD_PASSWORD: "pw", ALERTS_DISABLED: "true",
      GIDEON_DIR: dir, DASHBOARD_DATA_DIR: dir, GIDEON_LOG_FILE: path.join(dir, "gideon.log"),
      ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace("DIR", dir)])),
      ...(slow && { NODE_OPTIONS: `--import ${pathToFileURL(path.join(import.meta.dirname, "slow-fs.mjs"))}`, SLOW_FILES: slow.files, SLOW_MS: slow.ms }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  children.push(child)
  let output = ""
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (output += d))
  const ended = new Promise<{ code: number | null; signal: string | null; at: number }>((resolve) => child.on("exit", (code, signal) => resolve({ code, signal, at: performance.now() })))
  const says = (text: string) => vi.waitFor(() => expect(output).toContain(text), { timeout: 15_000, interval: 10 })

  const origin = `http://127.0.0.1:${port}`
  const headers = { Authorization: `Basic ${btoa("admin:pw")}`, Origin: origin, "Content-Type": "application/json" }
  return {
    dir, origin, headers, says,
    ready: () => vi.waitFor(() => fetch(`${origin}/api/gideon/restart`, { headers }).then((r) => r.text()), { timeout: 25_000, interval: 100 }),
    post: (url: string, body: unknown) => fetch(origin + url, { method: "POST", headers, body: JSON.stringify(body) }),
    /** Sends the signals, and tells how the process ended and how many ms later. */
    async end(...signals: NodeJS.Signals[]) {
      const from = performance.now()
      for (const s of signals) {
        child.kill(s)
        await new Promise((resolve) => setTimeout(resolve, 200)) // two at once would be one
      }
      const { at, ...how } = await ended
      return { ...how, ms: at - from }
    },
    read: (name: string) => fs.readFileSync(path.join(dir, name), "utf8"),
    leftovers: () => fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")),
  }
}
type Server = Awaited<ReturnType<typeof start>>

/** An open live feed. `rest` resolves when the server ends it, and rejects when it is cut off. */
async function openFeed(s: Server) {
  const res = await fetch(`${s.origin}/api/live`, { headers: s.headers })
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ""
  while (!text.includes('"connected"')) text += (await reader.read()).value
  const rest = (async () => {
    while (!(await reader.read()).done);
    return "ended"
  })()
  rest.catch(() => {})
  return { rest }
}

describe.skipIf(!fs.existsSync(path.join(ROOT, ".next/BUILD_ID"))).concurrent("ending the server", { timeout: 60_000 }, () => {
  beforeAll(() => {
    fs.mkdirSync(path.join(ROOT, ".tmp"), { recursive: true })
    base = fs.mkdtempSync(path.join(ROOT, ".tmp/shutdown-"))
  })
  // Also after a failure.
  afterAll(async () => {
    await Promise.all(children.map((c) => c.exitCode === null && c.signalCode === null && new Promise((resolve) => c.once("exit", resolve).kill("SIGKILL"))))
    for (const m of mocks) {
      m.close()
      m.closeAllConnections()
    }
    fs.rmSync(base, { recursive: true, force: true })
  })

  it.for([[1, "SIGTERM"], [5, "SIGINT"]] as const)("ends %i live feed(s) and exits soon after %s", async ([n, signal], { expect }) => {
    const gideon = await mockGideon()
    const s = await start({ GIDEON_LIVE_EVENTS_URL: gideon.url })
    await s.ready() // leaves an idle connection
    const feeds = await Promise.all(Array.from({ length: n }, () => openFeed(s)))
    expect(gideon.seen.live).toBe(1)

    const end = await s.end(signal)
    expect(end).toMatchObject({ code: 0, signal: null })
    expect(end.ms).toBeLessThan(SOON)
    expect(await Promise.all(feeds.map((f) => f.rest))).toEqual(feeds.map(() => "ended"))
    await vi.waitFor(() => expect(gideon.seen.live).toBe(0))
  })

  it("closes upgrade requests without touching the live feed, and still exits soon", async ({ expect }) => {
    const gideon = await mockGideon()
    const s = await start({ GIDEON_LIVE_EVENTS_URL: gideon.url })
    await s.ready()
    const feed = await openFeed(s)
    const upgrade = () =>
      new Promise<string>((resolve) => {
        let text = ""
        const client = net.connect(Number(new URL(s.origin).port), "127.0.0.1", () => client.write("GET /api/live HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
        client.on("data", (d) => (text += d)).on("error", () => {}).on("close", () => resolve(text))
      })
    expect(await upgrade()).toMatch(/^HTTP\/1\.1 400 /)
    expect(await Promise.race([feed.rest, new Promise((resolve) => setTimeout(resolve, 1500, "open"))])).toBe("open")
    expect(gideon.seen.live).toBe(1)

    const last = upgrade()
    const end = await s.end("SIGTERM")
    expect(end).toMatchObject({ code: 0, signal: null })
    expect(end.ms).toBeLessThan(SOON)
    expect(await feed.rest).toBe("ended")
    await last
  })

  it("isn't kept alive by a client that keeps asking over one connection", async ({ expect }) => {
    const s = await start()
    await s.ready()
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    let asking = true
    const ask = () =>
      new Promise<void>((resolve) => {
        const req = http.get(`${s.origin}/api/gideon/restart`, { agent, headers: { Authorization: s.headers.Authorization } }, (res) => res.resume().on("close", resolve))
        req.on("error", () => resolve())
      })
    const client = (async () => {
      while (asking) {
        await ask()
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
    })()
    const end = await s.end("SIGTERM")
    asking = false
    await client
    agent.destroy()
    expect(end).toMatchObject({ code: 0, signal: null })
    expect(end.ms).toBeLessThan(SOON)
  })

  it("exits on a signal while it is still starting", async ({ expect }) => {
    const s = await start()
    await s.says("Next.js")
    expect(await s.end("SIGTERM")).toMatchObject({ code: 0, signal: null })
  })

  const NOTEBOOK = {
    version: 1, bookmarks: [],
    investigations: [{
      id: "inv-1", title: "Example", status: "open", summary: "", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", entries: [],
      items: [["ip", OWN_IP], ["ip", OTHER_IP], ["session", "s-1"]].map(([type, value]) => ({ type, value, snapshot: { protocol: "SSH" }, addedAt: "2026-01-01T00:00:00Z", comments: [] })),
    }],
  }
  const seedNotebook = (s: Server) => fs.writeFileSync(path.join(s.dir, "ir-notebook.json"), JSON.stringify(NOTEBOOK))
  const ask = (s: Server) => s.post("/api/notebook/investigations/inv-1/ask", { question: "What happened?", items: ["session:s-1"] })

  it("doesn't wait for a question that the model hasn't answered", async ({ expect }) => {
    const gideon = await mockGideon()
    const s = await start({ GIDEON_ANALYST_URL: gideon.url, GIDEON_ANALYST_TOKEN: "synthetic" })
    seedNotebook(s)
    await s.ready()
    const answer = ask(s).catch(() => "cut")
    await vi.waitFor(() => expect(gideon.seen.asked).toBe(1), { timeout: 10_000 })
    const end = await s.end("SIGTERM")
    expect(end).toMatchObject({ code: 0, signal: null })
    expect(end.ms).toBeLessThan(SOON)
    expect(await answer).toBe("cut")
    expect(JSON.parse(s.read("ir-notebook.json"))).toEqual(NOTEBOOK)
  })

  it("waits until answers are saved, and tells the browser", async ({ expect }) => {
    const gideon = await mockGideon(true)
    const s = await start({ GIDEON_ANALYST_URL: gideon.url, GIDEON_ANALYST_TOKEN: "synthetic" }, { files: "ir-notebook.json", ms: "2500" })
    seedNotebook(s)
    await s.ready()
    const answer = ask(s)
    await s.says("slow write")
    const end = await s.end("SIGTERM")
    expect(end).toMatchObject({ code: 0, signal: null })
    expect(end.ms).toBeGreaterThan(2000)
    expect(await (await answer).json()).toMatchObject({ saved: true })
    expect(JSON.parse(s.read("ir-notebook.json")).investigations[0].entries[0].answers[0].answer).toBe("Nothing unusual.")
    expect(s.leftovers()).toEqual([])
  })

  it("finishes a confirmed purge: the run file, the stores, the trigger and the audit log", async ({ expect }) => {
    const s = await start(
      { GIDEON_PURGE_FILE: "DIR/own.purge.yaml", GIDEON_PURGE_TRIGGER: "DIR/trigger", GIDEON_PURGE_TRIGGER_ENABLED: "true", DASHBOARD_OWNER_DEFAULTS: "false" },
      { files: `${RUN_FILE},ir-notebook.json,trigger`, ms: "700" },
    )
    fs.writeFileSync(path.join(s.dir, "own.purge.yaml"), `ips: ["${OWN_IP}"]\n`)
    const event = { DateTime: new Date().toISOString(), SourceIp: OWN_IP, RemoteAddr: `${OWN_IP}:1`, Protocol: "SSH", ID: "s-own", Status: "Start" }
    fs.writeFileSync(path.join(s.dir, "gideon.log"), JSON.stringify({ msg: "New Event", event }) + "\n")
    seedNotebook(s)
    await s.ready()
    const { token } = await (await s.post("/api/purge", { action: "preview" })).json()
    const answer = s.post("/api/purge", { action: "confirm", previewToken: token, selected: [0] })
    await s.says("slow write") // the first of three
    const end = await s.end("SIGTERM")
    expect(end).toMatchObject({ code: 0, signal: null })
    expect(end.ms).toBeGreaterThan(1500)
    expect(await (await answer).json()).toMatchObject({ log: "requested" })
    expect(JSON.parse(s.read(RUN_FILE)).identifiers.ips).toEqual([OWN_IP])
    expect(JSON.parse(s.read("ir-notebook.json")).investigations[0].items.map((i: { value: string }) => i.value)).toEqual([OTHER_IP, "s-1"])
    expect(s.read("trigger")).toBe(TRIGGER_TOKEN)
    expect(JSON.parse(s.read("purge-audit.log"))).toMatchObject({ action: "confirm", rawLogRequested: true })
    expect(s.leftovers()).toEqual([])
  })

  // Reading a pipe keeps a thread busy until someone writes to it, as a large file on a slow disk would.
  it("lets a slow read end by itself instead of forcing the exit", async ({ expect }) => {
    const s = await start({ GIDEON_RESTART_TRIGGER: "DIR/pipe" })
    await s.ready()
    const pipe = path.join(s.dir, "pipe")
    execFileSync("mkfifo", [pipe])
    fetch(`${s.origin}/api/gideon/restart`, { headers: s.headers }).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 500))
    const written = new Promise<void>((resolve, reject) =>
      setTimeout(() => {
        try {
          // Fails, rather than waits, when the server is gone.
          const fd = fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
          fs.writeSync(fd, "2026-01-01T00:00:00Z\n")
          fs.closeSync(fd)
          resolve()
        } catch (e) {
          reject(e)
        }
      }, 1300),
    )
    written.catch(() => {})
    const end = await s.end("SIGTERM")
    expect(end).toMatchObject({ code: 0, signal: null })
    expect(end.ms).toBeGreaterThan(1200)
    expect(end.ms).toBeLessThan(SOON)
    await written
  })

  // A pipe that nobody reads blocks a thread of the process, as a dead network drive would, and
  // process.exit() waits for that thread.
  it("ends at the limit when a write is stuck for good", async ({ expect }) => {
    const s = await start({ GIDEON_RESTART_TRIGGER: "DIR/pipe" })
    execFileSync("mkfifo", [path.join(s.dir, "pipe")])
    await vi.waitFor(() => fetch(s.origin), { timeout: 25_000, interval: 100 }) // ready() would read the pipe
    s.post("/api/gideon/restart", {}).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 500))
    const end = await s.end("SIGTERM")
    expect(end.code).not.toBe(0)
    expect(end.ms).toBeGreaterThan(7500)
    expect(end.ms).toBeLessThan(9500)
  })

  it("exits at once on a second signal", async ({ expect }) => {
    const s = await start({}, { files: "ir-notebook.json", ms: "never" })
    await s.ready()
    s.post("/api/notebook", { op: "create", title: "Example" }).catch(() => {})
    await s.says("slow write")
    const end = await s.end("SIGTERM", "SIGTERM")
    expect(end).toMatchObject({ code: 143, signal: null })
    expect(end.ms).toBeLessThan(2000)
  })
})
