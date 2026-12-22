import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { DECOYS } from "@/lib/decoys"
import { checkFtpFiles, CONTENT_LIMITS, type FtpFile } from "@/lib/decoys/content"

// Bait edited on the Decoy Content page: only the bait changes in the file, within the
// limits, and never over somebody else's change.

const FTP = `# keep: top comment
protocol: ftp
address: ":2121"
passwordRegex: "^test$"
futureKey: kept
plugin:
  openAISecretKey: synthetic-literal-key
ftp:
  anonymous: true # keep: inline comment
  files:
    # keep: entry comment
    - path: /README.txt
      content: hello
      owner: kept
    - path: /old.sql
      size: 0x10
`
const HTTP = `protocol: http
address: ":8080"
plugin:
  openAISecretKey: synthetic-literal-key
commands:
  # keep: rule comment
  - regex: ^/$
    handler: |
      <h1>Hi</h1>
    statusCode: 200
  - regex: ^/x$
    handler: &shared same
  - &rule
    regex: ^/y$
    handler: *shared
  - *rule
fallbackCommand:
  handler: nope
  statusCode: 404
`

let dir: string
let services: string
let PUT: typeof import("@/app/api/config/services/[file]/content/route").PUT

beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "decoy-content-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => vi.unstubAllEnvs())
beforeEach(async () => {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  services = path.join(d, "services")
  await fs.mkdir(services)
  await fs.writeFile(path.join(services, "ftp.yaml"), FTP)
  await fs.writeFile(path.join(services, "http.yaml"), HTTP)
  vi.resetModules()
  vi.stubEnv("GIDEON_SERVICES_DIR", services)
  vi.stubEnv("DASHBOARD_DATA_DIR", d)
  vi.stubEnv("GIDEON_ENV_FILE", undefined)
  ;({ PUT } = await import("@/app/api/config/services/[file]/content/route"))
})

const read = (file: string) => fs.readFile(path.join(services, file), "utf8")
async function put(file: string, body: unknown) {
  const req = new Request(`http://localhost/api/config/services/${file}/content`, {
    method: "PUT",
    headers: { origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const res = await PUT(req as never, { params: Promise.resolve({ file }) })
  return { status: res.status, text: await res.text() }
}
const base = () => YAML.parse(FTP).ftp.files as FtpFile[]

describe("FTP file tree", () => {
  it("adds, edits and removes entries and keeps the rest of the file", async () => {
    const [readme] = base()
    const files = [{ ...readme, content: "line 1\nline 2\n" }, { path: "/new", directory: true }, { path: "/a.txt", content: "", modified: "2026-03-14" }]
    const res = await put("ftp.yaml", { files, base: base() })
    expect(res.status).toBe(200)
    const text = await read("ftp.yaml")
    const { ftp, ...rest } = YAML.parse(text)
    const { ftp: was, ...before } = YAML.parse(FTP)
    expect(rest).toEqual(before)
    expect(ftp).toEqual({
      ...was,
      files: [{ path: "/README.txt", content: "line 1\nline 2\n", owner: "kept" }, { path: "/new", directory: true }, { path: "/a.txt", modified: "2026-03-14" }],
    })
    expect(text.match(/# keep: .*/g)).toEqual(FTP.match(/# keep: .*/g))
  })

  it("never returns or loses the file's secret", async () => {
    const res = await put("ftp.yaml", { files: [], base: base() })
    expect(res.status).toBe(200)
    expect(res.text).not.toContain("synthetic-literal-key")
    const saved = YAML.parse(await read("ftp.yaml"))
    expect(saved.plugin.openAISecretKey).toBe("synthetic-literal-key")
    expect(saved.ftp).toEqual({ anonymous: true })
  })

  it("creates a missing section and keeps a disabled service disabled", async () => {
    await fs.rename(path.join(services, "ftp.yaml"), path.join(services, "ftp.yaml.disabled"))
    await fs.writeFile(path.join(services, "ftp.yaml.disabled"), 'protocol: ftp\naddress: ":21"\nftp:\n')
    expect((await put("ftp.yaml", { files: [{ path: "/a", content: "x\x85" }], base: [] })).status).toBe(200)
    expect(await fs.readdir(services)).toEqual(["ftp.yaml.disabled", "http.yaml"])
    const text = await read("ftp.yaml.disabled")
    expect(YAML.parse(text).ftp).toEqual({ files: [{ path: "/a", content: "x\x85" }] })
    expect(text).not.toContain("\x85") // gideon's parser refuses it raw
  })

  it("writes nothing when the tree changed on the server or is invalid", async () => {
    const cases: [number, unknown][] = [
      [409, { files: [], base: [] }],
      [409, { files: [] }],
      [400, { files: [{ path: "relative" }], base: base() }],
      [400, { files: [{ path: "/a", content: { x: 1 } }], base: base() }],
      [400, { files: "x", base: base() }],
      [400, { responses: [{ rule: 0, handler: "x" }] }],
      [400, null],
    ]
    for (const [status, body] of cases) expect([body, (await put("ftp.yaml", body)).status]).toEqual([body, status])
    expect((await put("none.yaml", { files: [], base: [] })).status).toBe(404)
    expect((await put("../ftp.yaml", { files: [], base: [] })).status).toBe(400)
    expect(await read("ftp.yaml")).toBe(FTP)
  })
})

describe("an FTP service on one of its own passive ports", () => {
  const bad = { protocol: "ftp", address: ":50005", ftp: { anonymous: true, passivePorts: "50000-50019" } }

  it("is refused by every save, and nothing is written", async () => {
    const { writeService } = await import("@/lib/server/config")
    const error = /ftp\.passivePorts: .*50005/
    await expect(writeService("new.yaml", { config: bad }, { create: true })).rejects.toThrow(error)
    await expect(writeService("ftp.yaml", { config: bad })).rejects.toThrow(error)
    await expect(writeService("ftp.yaml", { raw: YAML.stringify(bad) })).rejects.toThrow(error)
    expect(await fs.readdir(services)).toEqual(["ftp.yaml", "http.yaml"])
    expect(await read("ftp.yaml")).toBe(FTP)
    await writeService("ftp.yaml", { config: { ...bad, address: ":2121" } })
    expect(YAML.parse(await read("ftp.yaml")).address).toBe(":2121")
  })
})

describe("HTTP responses", () => {
  it("changes only the handlers that were edited", async () => {
    const responses = [
      { rule: 0, regex: "^/$", was: "<h1>Hi</h1>\n", handler: "<h1>Bye</h1>\n<script>1</script>\n" },
      { rule: 2, regex: "^/y$", was: "same", handler: "own" },
      { rule: "fallback", was: "nope", handler: "" },
    ]
    const res = await put("http.yaml", { responses })
    expect(res.status).toBe(200)
    expect(res.text).not.toContain("synthetic-literal-key")
    const text = await read("http.yaml")
    const want = YAML.parse(HTTP)
    want.commands[0].handler = responses[0].handler
    want.commands[2].handler = want.commands[3].handler = "own"
    delete want.fallbackCommand.handler
    expect(YAML.parse(text)).toEqual(want)
    expect(text).toContain("# keep: rule comment")
    expect(text).toContain("handler: |\n      <h1>Bye</h1>")
  })

  it("writes nothing when a rule moved, is shared, or the response is too large", async () => {
    const edit = { rule: 0, regex: "^/$", was: "<h1>Hi</h1>\n", handler: "x" }
    const cases: [number, unknown][] = [
      [409, { ...edit, was: "other" }],
      [409, { ...edit, regex: "^/other$" }],
      [409, { ...edit, rule: 9 }],
      [400, { ...edit, rule: -1 }],
      [400, { ...edit, rule: "0" }],
      [400, { ...edit, handler: 5 }],
      [400, { ...edit, handler: "é".repeat(CONTENT_LIMITS.handlerBytes / 2 + 1) }],
      [400, { rule: 3, regex: "^/y$", was: "same", handler: "x" }],
    ]
    for (const [status, e] of cases) expect((await put("http.yaml", { responses: [{ ...edit, handler: "first" }, e] })).status).toBe(status)
    expect((await put("http.yaml", { files: [], base: [] })).status).toBe(400)
    expect(await read("http.yaml")).toBe(HTTP)
  })
})

describe("checkFtpFiles", () => {
  const fields = (files: FtpFile[]) => [...checkFtpFiles(files).entries].map(([i, e]) => `${i}:${Object.keys(e)}`)

  it("accepts the pack and gideon's formats", () => {
    expect(fields(DECOYS.get("ftp-2121.yaml")!.config.ftp!.files as FtpFile[])).toEqual([])
    for (const modified of ["2026-03-14", "2024-02-29T23:59:59.5+02:00", "2026-03-14T02:10:00Z", ""]) expect(fields([{ path: "/a b/ü.txt", modified }])).toEqual([])
    expect(fields([{ path: "/", directory: true }, { path: "/a/b" }, { path: "/a", directory: true }])).toEqual([])
  })
  it("refuses what gideon refuses", () => {
    for (const p of [undefined, "", "a", "/a/", "//a", "/a//b", "/./a", "/a/..", "/", "/a\n"]) expect([p, fields([{ path: p }])]).toEqual([p, ["0:path"]])
    for (const modified of ["2026-02-30", "14.03.2026", "2026-03-14 02:10:00", "2026-03-14T25:00:00Z"]) expect([modified, fields([{ path: "/a", modified }])]).toEqual([modified, ["0:modified"]])
    for (const size of [-1, 1.5, CONTENT_LIMITS.claimedSize + 1]) expect(fields([{ path: "/a", size }])).toEqual(["0:size"])
    expect(fields([{ path: "/d", directory: true, content: "x", size: 1 }])).toEqual(["0:content,size"])
    expect(fields([{ path: "/a" }, { path: "/a" }, { path: "/a/b/c" }])).toEqual(["1:path", "2:path"])
  })
  it("limits sizes", () => {
    expect(fields([{ path: `/${"a".repeat(CONTENT_LIMITS.pathBytes)}` }])).toEqual(["0:path"])
    expect(fields([{ path: "/a", content: "a".repeat(CONTENT_LIMITS.contentBytes + 1) }])).toEqual(["0:content"])
    const many = (n: number, content?: string) => Array.from({ length: n }, (_, i) => ({ path: `/${i}`, content }))
    expect(checkFtpFiles(many(2000)).tree).toBeNull()
    expect(checkFtpFiles(many(2001)).tree).not.toBeNull()
    expect(checkFtpFiles(many(17, "a".repeat(CONTENT_LIMITS.contentBytes))).tree).not.toBeNull()
  })
})
