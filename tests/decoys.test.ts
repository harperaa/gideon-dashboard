import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { DECOYS, decoyList } from "@/lib/decoys"
import { listenPorts, portConflicts } from "@/lib/decoys/plan"
import { PROFILES } from "@/lib/decoys/profiles"
import type { ServiceConfig, ServiceFile } from "@/lib/types"
import { serviceIssues } from "@/lib/validate"
import { serviceToYaml } from "@/lib/yaml"

// The vendored decoy pack, and adding its files as services: exactly the expected files
// are written, and nothing is overwritten without a confirmation for that file.

/** Git blob hashes of the files in github.com/harperaa/gideon at 87ef89c. */
const UPSTREAM: Record<string, string> = {
  "ftp-2121.yaml": "dcac010a9fc80fcd142b9515ef5ae358bef61f3b",
  "http-11434-ollama.yaml": "89818bcf30cb4ab5c2caf9a52873a55bf6f888a0",
  "http-2375-docker-api.yaml": "2bf3ba7c5bfc4a66e00986ee4068895008366ac9",
  "http-3000-grafana.yaml": "d045ea349c33cc2f4cde5e6cfe03139b354f33e6",
  "http-80.yaml": "c591e672a447f2b655be1e63847c66a561431c6f",
  "http-8001-kubernetes-api.yaml": "f6b22766bcc49f47e3bcf96dc63744a859361c64",
  "http-8080-jenkins.yaml": "e378a2fca4bb2794b052325a856b8b2f10bdf1a4",
  "http-8082-phpmyadmin.yaml": "773e6bf094c5d3ad39335fed4b612da2ebbc195e",
  "http-8083-admin-login.yaml": "f627d5b9189b56571bce23a65dfb4eb2959826e6",
  "http-8084-router-login.yaml": "c00e4b582cdf619013d74c30c26a0a900b0d79fd",
  "http-8089-actuator.yaml": "9019be84454849be35038096c5b4030afdb294f7",
  "http-8090-exposed-files.yaml": "428e0ee19ca8c997c24699b4423968aa139f3f6a",
  "http-8180-tomcat-manager.yaml": "6186ff338c75bb5b1700a2f6966ca24c0c2a0dd5",
  "http-maze-8888.yaml": "4833ca5550000c5f9cfeb0b04ebfa40dde00e908",
  "ssh-22.yaml": "b9e7ea8fddf95964ff54af127746857809fe976f",
  "tcp-11211-memcached.yaml": "4722945d356b50fc23a3f9f29adb6e7d2c342cea",
  "tcp-1433-mssql.yaml": "706858fe7e110a76fdcea043e2a40391708da2a2",
  "tcp-3306.yaml": "b3e9ec57be28c1ebcd45b2f93e0ea0ca1b721e02",
  "tcp-3389-rdp.yaml": "dd017adc67aeaf3557a1e0255d57636e1663734c",
  "tcp-389-ldap.yaml": "3550d83c919c8a151869722322250891dbb8d4bd",
  "tcp-445-smb.yaml": "0fc5ade507bae0c89b7830ee52534c0c7d8de9fb",
  "tcp-5432-postgresql.yaml": "4a9c354ae950fe17a3691ae9c7a12a1dbd8c8f20",
  "tcp-5900-vnc.yaml": "d101e250449bbf6c9ca102c72be92c3c682bbed7",
  "tcp-6379-redis.yaml": "19a7adc24ac5d2d324720c10f81bfa9698c0d46a",
  "telnet-23.yaml": "9d5c1746cb6cc3ad39f8ee478c571d6807cd6681",
}
/** Undoes the changes named in the files' "# Adapted:" lines. */
const UNADAPT: Record<string, (s: string) => string> = {
  "telnet-23.yaml": (s) => s.replaceAll("192.0.2.", ["192", "168", "1", ""].join(".")),
  "http-maze-8888.yaml": (s) => s.replace("files.internal.example.com", ["files.internal", "company", "com"].join(".")),
}
const blob = (s: string) => createHash("sha1").update(`blob ${Buffer.byteLength(s)}\0${s}`).digest("hex")

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

let dir: string
let services: string
let route: typeof import("@/app/api/config/decoys/route")

beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "decoys-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
beforeEach(async () => {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  services = path.join(d, "services")
  await fs.mkdir(services)
  vi.resetModules()
  vi.stubEnv("GIDEON_SERVICES_DIR", services)
  vi.stubEnv("DASHBOARD_DATA_DIR", d)
  vi.stubEnv("GIDEON_ENV_FILE", undefined)
  route = await import("@/app/api/config/decoys/route")
})
afterEach(() => vi.unstubAllEnvs())

const headers = { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" }
async function add(body: unknown) {
  const req = new Request("http://localhost/api/config/decoys", { method: "POST", headers, body: JSON.stringify(body) })
  const res = await route.POST(req as Parameters<typeof route.POST>[0])
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) as { written?: string[]; existing?: string[]; error?: string } }
}
const onDisk = async () => (await fs.readdir(services)).sort()
const read = (f: string) => fs.readFile(path.join(services, f), "utf8")
const put = (f: string, s: string) => fs.writeFile(path.join(services, f), s)
const profile = (name: string) => PROFILES.find((p) => p.name === name)!.files

describe("the vendored pack", () => {
  it("is the upstream content, apart from the adaptations named in the files", () => {
    expect([...DECOYS.keys()].sort()).toEqual(Object.keys(UPSTREAM).sort())
    for (const { file, raw } of DECOYS.values()) expect([file, blob((UNADAPT[file] ?? String)(raw))]).toEqual([file, UPSTREAM[file]])
  })

  it("covers every profile, whose files share no port", () => {
    expect(PROFILES.map((p) => p.name)).toEqual(["web-stack", "database", "devops", "enterprise"])
    const files = PROFILES.flatMap((p) => p.files)
    expect([...files].sort()).toEqual([...DECOYS.keys()].sort())
    expect(portConflicts(decoyList(), [])).toEqual([])
  })

  it("names only documentation addresses", () => {
    const allowed = /^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.|^0\.0\.0\.0$|^255\.255\.255\.0$/
    for (const { file, raw } of DECOYS.values()) {
      const ips = (raw.match(/(?<![\w./-])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])/g) ?? []).filter((ip) => !allowed.test(ip))
      expect([file, ips]).toEqual([file, []])
    }
  })

  it("passes the form's checks and survives a save from the form", () => {
    for (const { file, config } of DECOYS.values()) {
      expect([file, serviceIssues(config)]).toEqual([file, []])
      const saved = serviceToYaml(config)
      // Raw control characters would make gideon refuse the file.
      expect(saved).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/)
      const commands = (c: ServiceConfig) => (c.commands ?? []).map((x) => x.handler || undefined)
      expect(commands(YAML.parse(saved))).toEqual(commands(config))
    }
  })
})

describe("POST /api/config/decoys", () => {
  it.each(PROFILES.map((p) => p.name))("writes the files of %s and nothing else", async (name) => {
    const r = await add({ files: profile(name) })
    expect(r).toMatchObject({ status: 200, body: { written: profile(name) } })
    expect(await onDisk()).toEqual([...profile(name)].sort())
    for (const f of profile(name)) expect(await read(f)).toBe(DECOYS.get(f)!.raw)
  })

  it("combines profiles", async () => {
    const files = [...profile("database"), ...profile("devops")]
    expect((await add({ files })).status).toBe(200)
    expect(await onDisk()).toEqual([...files].sort())
  })

  it("writes nothing at all while an existing file is not confirmed", async () => {
    await put("tcp-3306.yaml", "mine")
    await put("tcp-6379-redis.yaml.disabled", "mine too")
    const before = await onDisk()
    for (const overwrite of [undefined, [], ["tcp-3306.yaml"]]) {
      const r = await add({ files: profile("database"), overwrite })
      expect(r.status).toBe(409)
      expect(r.body.existing).toContain("tcp-6379-redis.yaml")
      expect(await onDisk()).toEqual(before)
      expect(await read("tcp-3306.yaml")).toBe("mine")
    }
  })

  it("replaces only the confirmed file and keeps a disabled one disabled", async () => {
    await put("tcp-3306.yaml", "protocol: tcp\naddress: ':1'\n")
    await put("tcp-6379-redis.yaml.disabled", "protocol: tcp\naddress: ':2'\n")
    const r = await add({ files: ["tcp-6379-redis.yaml"], overwrite: ["tcp-6379-redis.yaml", "tcp-3306.yaml"] })
    expect(r.status).toBe(200)
    expect(await onDisk()).toEqual(["tcp-3306.yaml", "tcp-6379-redis.yaml.disabled"])
    expect(await read("tcp-6379-redis.yaml.disabled")).toBe(DECOYS.get("tcp-6379-redis.yaml")!.raw)
    expect(await read("tcp-3306.yaml")).toContain(":1")
  })

  it("keeps the secret of a replaced file and never returns it", async () => {
    const secret = "EXAMPLE-SECRET-1"
    await put("ssh-22.yaml", `protocol: ssh\naddress: ":22"\nplugin:\n  openAISecretKey: ${secret}\n`)
    const refused = await add({ files: ["ssh-22.yaml"] })
    const done = await add({ files: ["ssh-22.yaml"], overwrite: ["ssh-22.yaml"] })
    expect([refused.status, done.status]).toEqual([409, 200])
    expect(refused.text + done.text + (await (await route.GET()).text())).not.toContain(secret)
    expect(YAML.parse(await read("ssh-22.yaml"))).toMatchObject({ description: "SSH interactive", plugin: { openAISecretKey: secret } })
  })

  it.each([[{}], [{ files: [] }], [{ files: "http-80.yaml" }], [{ files: ["../gideon.yaml"] }], [{ files: ["http-80.yaml", "nope.yaml"] }], [{ files: ["http-80.yaml"], overwrite: "http-80.yaml" }]])(
    "refuses %j",
    async (body) => {
      expect((await add(body)).status).toBe(400)
      expect(await onDisk()).toEqual([])
    },
  )
})

describe("portConflicts", () => {
  const service = (file: string, address: string, enabled = true, ftp?: ServiceConfig["ftp"]): ServiceFile => ({
    file,
    enabled,
    config: { protocol: ftp ? "ftp" : "tcp", address, ftp },
  })
  const pick = (...files: string[]) => decoyList().filter((d) => files.includes(d.file))

  it("reports enabled services on the same port, not disabled or replaced ones", () => {
    const adding = pick("http-80.yaml", "tcp-3306.yaml")
    const current = [service("web.yaml", "127.0.0.1:80"), service("off.yaml", ":3306", false), service("tcp-3306.yaml", ":3306")]
    expect(portConflicts(adding, current)).toEqual([{ port: "80", file: "http-80.yaml", other: "web.yaml" }])
  })

  it("ignores a replaced service that stays disabled", () => {
    expect(portConflicts(pick("http-80.yaml"), [service("http-80.yaml", ":80", false), service("web.yaml", ":80")])).toEqual([])
  })

  it("covers passive FTP ports", () => {
    expect(listenPorts({ address: "[::]:21", ftp: { passivePorts: "50000-50019" } })).toEqual([[21, 21], [50000, 50019]])
    const other = service("other.yaml", ":21", true, { passivePorts: "50010-50030" })
    expect(portConflicts(pick("ftp-2121.yaml"), [other])).toEqual([{ port: "50010-50019", file: "ftp-2121.yaml", other: "other.yaml" }])
  })
})
