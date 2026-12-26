import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// The stored static analysis of a file: from gideon's listener, else from the report on disk.

const TOKEN = "test-secret-token"
const SHA = "ab".repeat(32)
const REPORT = { schemaVersion: 1, sha256: SHA, fileType: { type: "script", description: "from disk" }, iocs: [{ type: "wallet", value: "0xabc" }] }
let root: string
let logs: string[]

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "static-report-"))
  logs = []
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a.map(String).join(" ")))
  vi.stubEnv("GIDEON_DIR", root)
  for (const name of ["CORE_CONFIG", "ANALYSIS_REPORTS_DIRECTORY", "ANALYST_URL", "ANALYST_TOKEN"]) vi.stubEnv(`GIDEON_${name}`, undefined)
  vi.resetModules()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fs.rmSync(root, { recursive: true, force: true })
})

function put(dir: string, content: unknown = REPORT, name = `${SHA}.json`) {
  const file = path.join(root, dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content))
  return file
}
const core = (yaml: string) => put("configurations", yaml, "gideon.yaml")
function gideon(answer: () => Response | Promise<Response>) {
  vi.stubEnv("GIDEON_ANALYST_URL", "http://127.0.0.1:2114/base")
  vi.stubEnv("GIDEON_ANALYST_TOKEN", TOKEN)
  const f = vi.fn(async (url: string, init: RequestInit) => (void [url, init], answer()))
  vi.stubGlobal("fetch", f)
  return f
}

async function get(sha256 = SHA) {
  const { GET } = await import("@/app/api/analyst/artifacts/[sha256]/analysis/route")
  const res = await GET(new Request("http://localhost/api/analyst/artifacts/x/analysis?path=/etc/passwd"), { params: Promise.resolve({ sha256 }) })
  const text = await res.text()
  for (const secret of [TOKEN, root]) expect(text + logs.join("\n")).not.toContain(secret)
  expect(res.headers.get("cache-control")).toBe("no-store")
  const json = JSON.parse(text) as { static?: { fileType: string; iocs: Record<string, { items: string[] }> } | null; problem?: string }
  return { status: res.status, found: json.static, problem: json.problem, retryAfter: Number(res.headers.get("retry-after")) }
}

describe("from gideon", () => {
  it("asks with the token in a header only, and follows no redirect", async () => {
    const f = gideon(() => Response.json({ fileType: "from gideon", riskScore: 5 }))
    put("reports")
    expect((await get()).found).toMatchObject({ fileType: "from gideon", riskScore: 5 })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe(`http://127.0.0.1:2114/base/analyst/artifacts/${SHA}/analysis`)
    expect(init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store", headers: { Authorization: `Bearer ${TOKEN}` } })
    expect(init.body).toBeUndefined()
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it.each<[string, () => Response | Promise<Response>]>([
    ["an older version", () => new Response("404 page not found\n", { status: 404 })],
    ["a report from before", () => Response.json({ error: "no_report" }, { status: 404 })],
    ["no report directory", () => Response.json({ error: "analysis_unavailable" }, { status: 503 })],
    ["its limit", () => Response.json({ error: "rate_limited" }, { status: 429 })],
    ["an answer with nothing in it", () => Response.json({})],
    ["an answer that isn't JSON", () => new Response("<html>")],
    ["an oversized answer", () => Response.json({ fileType: "big", pad: "x".repeat(1_100_000) })],
    ["no connection", () => Promise.reject(new TypeError(`failed ${TOKEN}`))],
  ])("falls back to the report on disk after %s", async (_, answer) => {
    gideon(answer)
    put("reports")
    expect(await get()).toMatchObject({ found: { fileType: "from disk" }, problem: undefined })
  })

  it("says that the token was refused, with or without a report on disk", async () => {
    gideon(() => new Response("unauthorized", { status: 401 }))
    expect(await get()).toMatchObject({ status: 200, found: null, problem: "unauthorized" })
    put("reports")
    expect(await get()).toMatchObject({ status: 200, found: { fileType: "from disk" }, problem: "unauthorized" })
  })

  it("is asked at most 60 times per minute for a client", async () => {
    const f = gideon(() => Response.json({ fileType: "from gideon" }))
    for (let i = 0; i < 60; i++) expect((await get()).status).toBe(200)
    const over = await get()
    expect(over.status).toBe(429)
    expect(over.retryAfter).toBeGreaterThan(0)
    expect(f).toHaveBeenCalledTimes(60)
  })
})

describe("from disk", () => {
  it("finds the directory as gideon does", async () => {
    const { reportsDirectory } = await import("@/lib/server/static-report")
    expect(await reportsDirectory()).toBe(path.join(root, "reports"))
    for (const [value, dir] of [["./own", "own"], ['""', "reports"], ["5", "reports"], ["${GIDEON_ANALYSIS_REPORTS_DIRECTORY:-./fallback}", "fallback"], ["${GIDEON_ANALYST_TOKEN}", "reports"]]) {
      core(`core:\n  analyst:\n    reportsDirectory: ${value}\n`)
      expect(await reportsDirectory()).toBe(path.join(root, dir))
    }
    core("core: [")
    expect(await reportsDirectory()).toBe(path.join(root, "reports"))
    vi.stubEnv("GIDEON_ANALYSIS_REPORTS_DIRECTORY", path.join(root, "absolute"))
    expect(await reportsDirectory()).toBe(path.join(root, "absolute"))
  })

  it("reads the report, and answers null without one", async () => {
    expect(await get()).toMatchObject({ status: 200, found: null, problem: undefined })
    expect(logs).toEqual([])
    put("reports")
    expect((await get()).found).toMatchObject({ fileType: "from disk", iocs: { wallets: { items: ["0xabc"] } } })
  })

  it("accepts nothing but a SHA-256", async () => {
    put("reports", REPORT, "secret.json")
    put("", REPORT, "secret.json")
    for (const bad of ["", "secret", "../secret", SHA.toUpperCase(), `${SHA}\n`, `../reports/${SHA}`]) expect((await get(bad)).status).toBe(400)
  })

  it("follows no link, reads no special file and stops at 1 MiB", async () => {
    const target = put("elsewhere")
    fs.mkdirSync(path.join(root, "reports"))
    const file = path.join(root, "reports", `${SHA}.json`)
    const refused = async () => {
      expect((await get()).found).toBeNull()
      expect(logs.splice(0)).toHaveLength(1)
      fs.rmSync(file, { recursive: true, force: true })
    }
    fs.symlinkSync(target, file)
    await refused()
    fs.mkdirSync(file)
    await refused()
    execFileSync("mkfifo", [file])
    await refused()
    put("reports", { ...REPORT, pad: "x".repeat(1024 * 1024) })
    await refused()
    // The directory itself.
    fs.rmSync(path.join(root, "reports"), { recursive: true })
    fs.symlinkSync(path.join(root, "elsewhere"), path.join(root, "reports"))
    await refused()
  })

  it("refuses a report that is broken or about another file", async () => {
    for (const content of ["{", "[]", "", JSON.stringify({ ...REPORT, sha256: "cd".repeat(32) }), JSON.stringify({ ...REPORT, sha256: undefined })]) {
      put("reports", content)
      expect((await get()).found).toBeNull()
      expect(logs.splice(0)).toHaveLength(1)
    }
  })
})

describe("dev mock", () => {
  async function mock(mode: string, sha256 = SHA, token = TOKEN) {
    const { GET } = await import("@/app/api/dev/mock-analyst/[mode]/analyst/artifacts/[sha256]/analysis/route")
    return GET(new NextRequest(`http://127.0.0.1:3000/api/dev/mock-analyst/${mode}/analyst/artifacts/${sha256}/analysis`, { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({ mode, sha256 }) })
  }

  it("is off outside development, and else answers as gideon does", async () => {
    vi.stubEnv("GIDEON_ANALYST_TOKEN", TOKEN)
    vi.stubEnv("DASHBOARD_DEV_MOCK_ANALYST", "1")
    vi.stubEnv("NODE_ENV", "production")
    expect((await mock("ok")).status).toBe(404)
    vi.stubEnv("NODE_ENV", "development")
    const statuses = [await mock("ok"), await mock("ok", `0${SHA.slice(1)}`), await mock("unavailable"), await mock("old"), await mock("ok", SHA, "wrong")].map((r) => r.status)
    expect(statuses).toEqual([200, 404, 503, 404, 401])
    const answer = await mock("ok")
    gideon(() => answer)
    expect((await get()).found).toMatchObject({ fileType: "shell script", riskScore: 40, iocs: { emails: { items: ["ops@example[.]test"] } } })
  })
})
