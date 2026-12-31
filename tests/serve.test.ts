import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import net, { type AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"

// scripts/serve.mjs: the server listens on localhost unless DASHBOARD_HOST says otherwise.

const ROOT = path.resolve(import.meta.dirname, "..")
const SERVE = path.join(ROOT, "scripts/serve.mjs")
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8")

describe("how the server is started", () => {
  it("always goes through scripts/serve.mjs", () => {
    const { scripts } = JSON.parse(read("package.json"))
    expect(scripts.dev).toBe("node scripts/serve.mjs dev")
    expect(scripts.start).toBe("node scripts/serve.mjs start")
    expect(scripts["dev:local"]).toBe("DASHBOARD_ALLOW_NO_AUTH=1 DASHBOARD_HOST=127.0.0.1 node scripts/serve.mjs dev")
  })
  it("opts in to the container's interfaces in the Docker image only", () => {
    expect(read("Dockerfile")).toMatch(/^ENV DASHBOARD_HOST=0\.0\.0\.0$/m)
    expect(read("Dockerfile")).toMatch(/^CMD \["node", "scripts\/serve\.mjs", "start"\]$/m)
  })
  it("has every module of its own in the Docker image", () => {
    const own = [...read("scripts/serve.mjs").matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1])
    expect(own).toContain("close-upgrades.mjs")
    const copied = read("Dockerfile").match(/^COPY --from=build .*\/serve\.mjs .*\.\/scripts\/$/m)?.[0]
    for (const file of own) expect(copied).toContain(`/app/scripts/${file} `)
  })
  it("refuses -H and unknown commands", () => {
    for (const args of [["start", "-H", "0.0.0.0"], ["start", "-H0.0.0.0"], ["dev", "--hostname", "0.0.0.0"], ["dev", "--hostname=0.0.0.0"], ["build"], []]) {
      const run = spawnSync(process.execPath, [SERVE, ...args], { cwd: ROOT, encoding: "utf8" })
      expect(run.status).toBe(1)
      expect(run.stderr).toMatch(args.length > 1 ? /DASHBOARD_HOST/ : /Usage/)
    }
  })
})

// The real production server. CI builds first.
describe.skipIf(!fs.existsSync(path.join(ROOT, ".next/BUILD_ID")))("the listen address", () => {
  const servers: ChildProcess[] = []
  afterAll(() => servers.forEach((s) => s.kill("SIGKILL")))
  // An address of this machine that isn't loopback. Only connected to, from here.
  const lan = Object.values(os.networkInterfaces()).flat().find((a) => a?.family === "IPv4" && !a.internal)?.address

  async function start(env: Record<string, string>) {
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = s.address() as AddressInfo
        s.close(() => resolve(port))
      })
    })
    const child = spawn(process.execPath, [SERVE, "start"], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: "production", PORT: String(port), GIDEON_DIR: "/nonexistent", ALERTS_DISABLED: "true", DASHBOARD_USER: "admin", DASHBOARD_PASSWORD: "pw", DASHBOARD_HOST: "", ...env },
      stdio: "ignore",
    })
    servers.push(child)
    await vi.waitFor(() => fetch(`http://127.0.0.1:${port}/`), { timeout: 25_000, interval: 200 })
    return (host: string) =>
      new Promise<boolean>((resolve) => {
        const s = net.connect({ port, host, timeout: 2000 })
        const done = (ok: boolean) => (s.destroy(), resolve(ok))
        s.on("connect", () => done(true)).on("error", () => done(false)).on("timeout", () => done(false))
      })
  }

  it.skipIf(!lan)("is 127.0.0.1 by default, whatever HOST and HOSTNAME say, and DASHBOARD_HOST changes it", async () => {
    const [byDefault, optedIn] = await Promise.all([start({ HOST: "0.0.0.0", HOSTNAME: "0.0.0.0" }), start({ DASHBOARD_HOST: "0.0.0.0" })])
    expect([await byDefault("127.0.0.1"), await byDefault(lan!)]).toEqual([true, false])
    expect([await optedIn("127.0.0.1"), await optedIn(lan!)]).toEqual([true, true])
  }, 30_000)
})
