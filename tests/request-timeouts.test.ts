import http from "node:http"
import type { AddressInfo } from "node:net"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AlertRule } from "@/lib/alerts/types"

// The timeouts of the server's own requests, with the real fetch against a local server whose
// answer begins and never ends. Node 22's fetch can lose the signal of a request with
// `redirect: "error"` to a garbage collection once the answer has begun, so the timeout must
// also end the reading itself. Node 24's doesn't lose it: there these tests pass either way.

// gc() for this file only, without a flag for the whole test run.
setFlagsFromString("--expose-gc")
const gc = runInNewContext("gc") as () => void
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function collect() {
  for (let i = 0; i < 3; i++) {
    gc()
    await sleep(5)
  }
}

/** Long enough for the answer to begin and a collection to run first; if not, the test still passes. */
const SHORT_MS = 500
const WAIT = { timeout: 8000, interval: 10 }
const HASH = "ab".repeat(32)
const UPLOADED = { sha256: HASH, md5: "cd".repeat(16), ssdeep: "3:a:b", size: 4, mimeType: "text/plain", stored: true, duplicate: false }

let server: http.Server
let url: string
let endless: boolean
/** Answers that have begun and are not over. */
let open: Set<http.ServerResponse>
let timeouts: number[]

beforeEach(async () => {
  endless = true
  const answers = (open = new Set())
  timeouts = []
  server = http.createServer((req, res) => {
    req.resume()
    res.writeHead(200, { "Content-Type": "application/json" })
    if (!endless) return void res.end(JSON.stringify(UPLOADED))
    answers.add(res)
    res.write(" ")
    const drip = setInterval(() => res.write(" "), 50)
    res.on("close", () => {
      clearInterval(drip)
      answers.delete(res)
    })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const real = AbortSignal.timeout.bind(AbortSignal)
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    timeouts.push(ms)
    return real(SHORT_MS)
  })
  vi.spyOn(console, "log").mockImplementation(() => {})
  vi.stubEnv("GIDEON_UPLOAD_URL", url)
  vi.stubEnv("GIDEON_UPLOAD_TOKEN", "test-token")
  vi.stubEnv("GIDEON_CORE_CONFIG", "/nonexistent/gideon.yaml")
  vi.stubEnv("GIDEON_LOKI_URL", url)
  vi.stubEnv("DASHBOARD_DATA_DIR", "/nonexistent")
  vi.resetModules()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  const closed = new Promise((r) => server.close(r))
  server.closeAllConnections()
  await closed
})

/** The result of `work`, or an error when it is still waiting long after its timeout. */
async function settled<T>(work: Promise<T>): Promise<T> {
  let result: { value: T } | undefined
  void work.then((value) => (result = { value }))
  await vi.waitFor(() => expect(result, "still waiting after its timeout").toBeDefined(), WAIT)
  return result!.value
}

const begun = (n: number) => vi.waitFor(() => expect(open.size, "unfinished answers").toBe(n), WAIT)
const config = (path: string) => ({ ok: true as const, config: { url: `${url}${path}`, token: "test-token", label: "test" } })
const RULE: AlertRule = { id: "r1", name: "Rule", enabled: true, severity: "critical", conditions: [], window: "1h", thresholdOp: "gte", threshold: 1, intervalSeconds: 60, cooldownMinutes: 10, channels: ["c1"] }
const message = (e: Error) => e.message
const TIMED_OUT = "The operation was aborted due to timeout"

describe("an answer that never ends, after a garbage collection", { timeout: 30_000 }, () => {
  it("(the collection really happens)", async () => {
    const ref = (() => new WeakRef({ big: new Array(1000).fill(0) }))()
    await collect()
    expect(ref.deref()).toBeUndefined()
  })

  it("ends two stuck uploads at their timeout and takes the next one", async () => {
    const { POST } = await import("@/app/api/artifacts/upload/route")
    const upload = async () => {
      const headers = { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/octet-stream", "content-length": "4" }
      const res = await POST(new Request("http://localhost/api/artifacts/upload", { method: "POST", headers, body: "test" }))
      return [res.status, ((await res.json()) as { code?: string }).code]
    }
    const stuck = [upload(), upload()]
    await begun(2)
    expect(await upload()).toEqual([503, "busy"])
    await collect()
    for (const u of stuck) expect(await settled(u)).toEqual([504, "timeout"])
    await begun(0)
    endless = false
    expect(await upload()).toEqual([200, undefined])
    expect(timeouts).toContain(100_000)
  })

  const calls: [string, number, () => Promise<unknown>, unknown][] = [
    ["a question to the analyst", 30_000, async () => (await import("@/lib/server/analyst")).askAnalyst({ question: "q" }, { config: config("/analyst/ask") }), { ok: false, code: "timeout" }],
    ["a stored analysis", 10_000, async () => (await import("@/lib/server/analyst")).fetchStatic(HASH, { config: config("/analyst/ask") }), null],
    ["analysing a file again", 10_000, async () => (await import("@/lib/server/analyst")).reanalyzeArtifact(HASH, { config: config("/analyst/ask") }), { ok: false, code: "timeout" }],
    ["the canary list", 15_000, async () => (await import("@/lib/server/canary")).listCanaries({ config: config("/canaries") }), { ok: false, code: "timeout" }],
    ["the model test", 30_000, async () => (await import("@/lib/server/llm")).testLlm({ settings: { provider: "ollama", model: "m", host: url } }), { ok: false, latencyMs: expect.any(Number), error: TIMED_OUT }],
    // These two follow redirects, and such a request keeps its signal: they never had the fault.
    ["a Loki query", 60_000, async () => (await import("@/lib/server/loki")).loki("/query", {}).catch(message), TIMED_OUT],
    [
      "a notification", 10_000,
      async () => (await import("@/lib/server/alerts/notify")).send({ id: "c1", name: "Channel", type: "webhook", url, enabled: true }, { rule: RULE, firing: [], samples: [], at: new Date(0) }),
      { channelId: "c1", channelName: "Channel", ok: false, error: TIMED_OUT },
    ],
  ]
  it.each(calls)("ends %s at its timeout (%i ms)", async (_name, ms, call, expected) => {
    const result = call()
    await begun(1)
    await collect()
    expect(await settled(result)).toEqual(expected)
    await begun(0)
    expect(timeouts).toEqual([ms])
  })

  it("ends a question when the browser leaves", async () => {
    const { askAnalyst } = await import("@/lib/server/analyst")
    const browser = new AbortController()
    const result = askAnalyst({ question: "q" }, { config: config("/analyst/ask"), signal: browser.signal })
    await begun(1)
    await collect()
    browser.abort()
    expect(await settled(result)).toEqual({ ok: false, code: "unreachable" })
    await begun(0)
  })
})
