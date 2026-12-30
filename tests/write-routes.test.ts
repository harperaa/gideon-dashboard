import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

// Every mutating API route: cross-site requests get 403, non-JSON bodies 415 (where
// the route takes a body), and rate-limited routes 429 once over their limit.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

interface Case {
  /** Route file under src/app/api, e.g. "llm/profiles/[id]". */
  route: string
  method: "POST" | "PUT" | "PATCH" | "DELETE"
  /** Takes a JSON body (so a non-JSON content type is refused with 415). */
  json: boolean
  /** The only content type taken instead of JSON. */
  type?: string
  /** Requests allowed per window before 429, and the body that reaches the limiter. */
  limit?: { n: number; body: unknown }
}

const CASES: Case[] = [
  { route: "alerts", method: "PUT", json: true },
  { route: "alerts/test-channel", method: "POST", json: true },
  { route: "alerts/test-rule", method: "POST", json: true },
  { route: "analyst/artifacts/[sha256]/reanalyze", method: "POST", json: true, limit: { n: 3, body: {} } },
  { route: "analyst/ask", method: "POST", json: true, limit: { n: 6, body: { question: "" } } },
  { route: "artifacts/upload", method: "POST", json: false, type: "application/octet-stream", limit: { n: 6, body: "" } },
  { route: "canaries", method: "POST", json: true, limit: { n: 10, body: {} } },
  { route: "canaries/[id]", method: "DELETE", json: true, limit: { n: 10, body: {} } },
  { route: "canaries/status", method: "DELETE", json: true, limit: { n: 10, body: {} } },
  { route: "config/core", method: "PUT", json: true },
  { route: "config/decoys", method: "POST", json: true },
  { route: "config/persona", method: "PUT", json: true },
  { route: "mask", method: "POST", json: true },
  { route: "config/masking", method: "PUT", json: true, limit: { n: 10, body: {} } },
  { route: "config/opencti", method: "POST", json: true, limit: { n: 10, body: {} } },
  { route: "config/otx", method: "POST", json: true, limit: { n: 10, body: {} } },
  { route: "config/reveal", method: "POST", json: true, limit: { n: 30, body: {} } },
  { route: "config/services", method: "POST", json: true },
  { route: "config/services/[file]", method: "PUT", json: true },
  { route: "config/services/[file]/content", method: "PUT", json: true },
  { route: "config/services/[file]", method: "PATCH", json: true },
  { route: "config/services/[file]", method: "DELETE", json: false },
  { route: "docs/ask", method: "POST", json: true, limit: { n: 6, body: { question: "" } } },
  { route: "gideon/restart",method: "POST", json: false },
  { route: "infrastructure", method: "POST", json: true },
  { route: "llm", method: "PUT", json: true, limit: { n: 30, body: { global: {} } } },
  { route: "llm/profiles", method: "POST", json: true, limit: { n: 30, body: {} } },
  { route: "llm/profiles/[id]", method: "PUT", json: true, limit: { n: 30, body: {} } },
  { route: "llm/profiles/[id]", method: "DELETE", json: true, limit: { n: 30, body: {} } },
  { route: "llm/profiles/[id]/activate", method: "POST", json: true, limit: { n: 30, body: {} } },
  { route: "llm/test", method: "POST", json: true, limit: { n: 10, body: { profileId: "nope", settings: { host: "http://127.0.0.1:9/x" } } } },
  { route: "notebook", method: "POST", json: true, limit: { n: 60, body: {} } },
  { route: "notebook/investigations/[id]/ask", method: "POST", json: true, limit: { n: 6, body: { question: "" } } },
  { route: "purge", method: "POST", json: true, limit: { n: 5, body: { action: "preview" } } },
  { route: "purge/identifiers", method: "PUT", json: true, limit: { n: 10, body: {} } },
  { route: "share", method: "POST", json: true, limit: { n: 20, body: {} } },
]

/** Dev-only, answers 404 outside `next dev` with its flag (see llm-profiles.test.ts, analyst.test.ts, reanalyze.test.ts, upload.test.ts, canary.test.ts). */
const EXEMPT = new Set([
  "dev/mock-llm POST",
  "dev/mock-analyst/[mode]/analyst/artifacts/[sha256]/reanalyze POST",
  "dev/mock-analyst/[mode]/analyst/ask POST",
  "dev/mock-canary/canaries/[[...path]] DELETE",
  "dev/mock-canary/canaries/[[...path]] POST",
  "dev/mock-opencti/[...path] POST",
  "dev/mock-otx/[...path] PATCH",
  "dev/mock-otx/[...path] POST",
  "dev/mock-upload/[mode]/artifacts POST",
])

const API = path.join(process.cwd(), "src/app/api")
async function discover(dir = API): Promise<string[]> {
  const out: string[] = []
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...(await discover(p)))
    else if (e.name === "route.ts") {
      const src = await fs.readFile(p, "utf8")
      const route = path.relative(API, dir).split(path.sep).join("/")
      for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b/g)) out.push(`${route} ${m[1]}`)
    }
  }
  return out.sort()
}

let dir: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "write-routes-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function load(c: Case): Promise<Handler> {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  await fs.mkdir(path.join(d, "services"))
  await fs.writeFile(path.join(d, "gideon.log"), "")
  vi.resetModules()
  const env = {
    GIDEON_DIR: d,
    GIDEON_SERVICES_DIR: path.join(d, "services"),
    GIDEON_CORE_CONFIG: path.join(d, "gideon.yaml"),
    GIDEON_LOG_FILE: path.join(d, "gideon.log"),
    GIDEON_ENV_FILE: path.join(d, ".env"),
    GIDEON_RESTART_TRIGGER: path.join(d, "restart"),
    GIDEON_PURGE_FILE: path.join(d, "ids.purge.yaml"),
    GIDEON_PURGE_AUDIT: path.join(d, "audit.log"),
    GIDEON_DEMO: "false",
    DASHBOARD_DATA_DIR: d,
    GIDEON_ANALYST_URL: "http://127.0.0.1:9",
    GIDEON_ANALYST_TOKEN: "test-token",
    GIDEON_UPLOAD_URL: "http://127.0.0.1:9",
    GIDEON_UPLOAD_TOKEN: "test-token",
    GIDEON_CANARY_URL: "http://127.0.0.1:9",
    GIDEON_CANARY_TOKEN: "test-token",
  }
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  // No route may reach the network in these checks.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })))
  const mod = (await import(`@/app/api/${c.route}/route`)) as Record<string, Handler>
  return mod[c.method]
}

const ctx = { params: Promise.resolve({ file: "example.yaml", id: "example", sha256: "ab".repeat(32) }) }
const SAME = { origin: "http://localhost", "sec-fetch-site": "same-origin" }
function request(c: Case, headers: Record<string, string>, body: unknown = {}) {
  return new Request(`http://localhost/api/${c.route}`, {
    method: c.method,
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

describe("write routes", () => {
  it("covers every mutating handler under src/app/api", async () => {
    const listed = CASES.map((c) => `${c.route} ${c.method}`)
    expect(await discover()).toEqual([...listed, ...EXEMPT].sort())
  })

  describe.each(CASES)("$method /api/$route", (c) => {
    it.each([
      ["a cross-site origin", { origin: "https://evil.example.com", "sec-fetch-site": "cross-site", "content-type": "application/json" }],
      ["a same-site sibling", { origin: "http://sub.localhost", "sec-fetch-site": "same-site", "content-type": "application/json" }],
      ["a null origin", { origin: "null", "content-type": "application/json" }],
      ["no origin headers at all", { "content-type": "application/json" }],
    ])("refuses %s with 403", async (_, headers) => {
      const handler = await load(c)
      expect((await handler(request(c, headers), ctx)).status).toBe(403)
    })
  })

  it.each(CASES.filter((c) => c.json || c.type))("$method /api/$route refuses another content type with 415", async (c) => {
    const handler = await load(c)
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      expect((await handler(request(c, { ...SAME, "content-type": type }, "a=1"), ctx)).status).toBe(415)
    }
    expect((await handler(request(c, SAME, "a=1"), ctx)).status).toBe(415)
  })

  it.each(CASES.filter((c) => c.limit))("$method /api/$route answers 429 once over its per-minute limit", async (c) => {
    const handler = await load(c)
    const statuses: number[] = []
    for (let i = 0; i <= c.limit!.n; i++) {
      statuses.push((await handler(request(c, { ...SAME, "content-type": c.type ?? "application/json" }, c.limit!.body), ctx)).status)
    }
    expect(statuses.slice(0, -1)).not.toContain(429)
    expect(statuses.at(-1)).toBe(429)
  })
})
