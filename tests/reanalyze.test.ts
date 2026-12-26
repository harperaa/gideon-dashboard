import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Having gideon analyse a stored file again: what the route accepts, sends, answers and never reveals.

const TOKEN = "test-secret-token"
const UPSTREAM_TEXT = "upstream-internal-detail"
const SHA = "ab".repeat(32)
const URL_SENT = `http://127.0.0.1:2114/analyst/artifacts/${SHA}/reanalyze`
let logs: string[]

beforeEach(() => {
  logs = []
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a.map(String).join(" ")))
  vi.stubEnv("GIDEON_ANALYST_URL", "http://127.0.0.1:2114")
  vi.stubEnv("GIDEON_ANALYST_TOKEN", TOKEN)
  vi.resetModules()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function upstream(fn: (url: string, init: RequestInit) => Promise<Response>) {
  const f = vi.fn(fn)
  vi.stubGlobal("fetch", f)
  return f
}
const queued = async () => Response.json({ queued: true, note: UPSTREAM_TEXT }, { status: 202 })

async function rerun(sha256 = SHA, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/analyst/artifacts/[sha256]/reanalyze/route")
  const res = await POST(
    new Request("http://localhost/api/analyst/artifacts/x/reanalyze", {
      method: "POST",
      headers: { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
      body: "{}",
    }),
    { params: Promise.resolve({ sha256 }) },
  )
  const text = await res.text()
  // Holds for every answer: no token, no upstream text, never cached.
  for (const secret of [TOKEN, UPSTREAM_TEXT]) {
    expect(text + JSON.stringify([...res.headers])).not.toContain(secret)
    expect(logs.join("\n")).not.toContain(secret)
  }
  expect(res.headers.get("cache-control")).toBe("no-store")
  return { res, status: res.status, json: JSON.parse(text) as Record<string, unknown> }
}

describe("POST /api/analyst/artifacts/[sha256]/reanalyze", () => {
  it("sends the token only as a header to the configured host, and follows no redirect", async () => {
    const f = upstream(queued)
    const { status, json } = await rerun()
    expect([status, json]).toEqual([202, { queued: true }])
    const [url, init] = f.mock.calls[0]
    expect(url).toBe(URL_SENT)
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store", headers: { Authorization: `Bearer ${TOKEN}` } })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    // What gideon accepts: an empty JSON object, declared as JSON.
    expect(init.headers).toMatchObject({ "Content-Type": "application/json" })
    expect(init.body).toBe("{}")
  })

  it("finds the endpoint next to a full question URL", async () => {
    vi.stubEnv("GIDEON_ANALYST_URL", "https://a.example.test/base/analyst/ask")
    const f = upstream(queued)
    await rerun()
    expect(f.mock.calls[0][0]).toBe(`https://a.example.test/base/analyst/artifacts/${SHA}/reanalyze`)
  })

  it("refuses other origins and anything but a SHA-256 before contacting gideon", async () => {
    const f = upstream(queued)
    expect((await rerun(SHA, { origin: "https://evil.example.com", "sec-fetch-site": "cross-site" })).status).toBe(403)
    expect((await rerun(SHA, { "content-type": "text/plain" })).status).toBe(415)
    for (const bad of ["", "ab", SHA.toUpperCase(), `${SHA}0`, `../${SHA.slice(3)}`, `${SHA}/../../ask`, `${SHA}\n`]) {
      const { status, json } = await rerun(bad)
      expect([status, json.code]).toEqual([400, "invalid"])
    }
    expect(f).not.toHaveBeenCalled()
    // None of these counted towards the limit.
    expect((await rerun()).status).toBe(202)
  })

  it.each([
    [200, {}, 502, "misconfigured"],
    [400, {}, 502, "misconfigured"],
    [401, {}, 502, "unauthorized"],
    [403, {}, 502, "unauthorized"],
    [404, { error: "unknown_artifact" }, 404, "not_stored"],
    [404, { error: UPSTREAM_TEXT }, 501, "unsupported"],
    [404, { error: "not_found" }, 501, "unsupported"],
    [404, { error: "constructor" }, 501, "unsupported"],
    [404, { error: "no_report" }, 404, "no_report"],
    [400, { error: "invalid_sha256" }, 400, "invalid"],
    [400, { error: "invalid_request" }, 502, "invalid_request"],
    [405, { error: "method_not_allowed" }, 502, "method_not_allowed"],
    [413, { error: "request_too_large" }, 502, "request_too_large"],
    [415, { error: "unsupported_media_type" }, 502, "unsupported_media_type"],
    [409, { error: "in_progress" }, 409, "in_progress"],
    [409, {}, 409, "in_progress"],
    [429, { error: "rate_limited" }, 429, "rate_limited"],
    [429, {}, 429, "rate_limited"],
    [500, { error: UPSTREAM_TEXT }, 502, "failed"],
    [501, {}, 501, "unsupported"],
    [503, { error: "queue_full" }, 503, "queue_full"],
    [503, { error: "analysis_unavailable" }, 503, "analysis_unavailable"],
    [503, {}, 503, "busy"],
  ])("maps gideon's %i %j to %i %s", async (from, body, to, code) => {
    const retry = from === 429 || (from === 503 && code !== "analysis_unavailable")
    upstream(async () => Response.json(body, { status: from, headers: retry ? { "Retry-After": "7" } : {} }))
    const { res, status, json } = await rerun()
    expect([status, json.code]).toEqual([to, code])
    expect(res.headers.get("retry-after")).toBe(retry ? "7" : null)
    expect(json.retryAfter).toBe(retry ? 7 : undefined)
    expect(logs).toEqual([`analyst: ${URL_SENT} answered ${from}`])
  })

  it("takes a plain or oversized 404 for a gideon without the endpoint", async () => {
    upstream(async () => new Response("404 page not found\n", { status: 404 }))
    expect((await rerun()).json.code).toBe("unsupported")
    upstream(async () => Response.json({ error: "unknown_artifact", pad: "x".repeat(70_000) }, { status: 404 }))
    expect((await rerun()).json.code).toBe("unsupported")
  })

  it("reports an unreachable host and a timeout without the error text", async () => {
    upstream(async () => {
      throw new TypeError(`redirected ${UPSTREAM_TEXT} ${TOKEN}`)
    })
    const { status, json } = await rerun()
    expect([status, json.code]).toEqual([502, "unreachable"])
    const { reanalyzeArtifact } = await import("@/lib/server/analyst")
    const hang = (_: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)))
    expect(await reanalyzeArtifact(SHA, { fetch: hang as typeof fetch, timeoutMs: 10 })).toEqual({ ok: false, code: "timeout" })
    expect(await reanalyzeArtifact("../ask")).toEqual({ ok: false, code: "invalid" })
  })

  it("is 404 when off, and misconfigured without a token or with another scheme", async () => {
    const f = upstream(queued)
    vi.stubEnv("GIDEON_ANALYST_TOKEN", "")
    expect((await rerun()).json.code).toBe("misconfigured")
    vi.stubEnv("GIDEON_ANALYST_TOKEN", TOKEN)
    vi.stubEnv("GIDEON_ANALYST_URL", "ftp://a.example.test")
    expect((await rerun()).json.code).toBe("misconfigured")
    vi.stubEnv("GIDEON_ANALYST_URL", "")
    expect((await rerun()).status).toBe(404)
    expect(f).not.toHaveBeenCalled()
  })

  it("allows 3 per client and 10 in all per minute", async () => {
    const f = upstream(queued)
    const from = async (ip: string) => (await rerun(SHA, { "x-forwarded-for": ip })).status
    const statuses: number[] = []
    for (const ip of [1, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 5]) statuses.push(await from(`192.0.2.${ip}`))
    expect(statuses).toEqual([202, 202, 202, 429, 202, 202, 202, 202, 202, 202, 202, 429])
    expect(f).toHaveBeenCalledTimes(10)
    const over = await rerun(SHA, { "x-forwarded-for": "192.0.2.1" })
    expect(over.json.code).toBe("rate_limited")
    expect(Number(over.res.headers.get("retry-after"))).toBeGreaterThan(0)
  })
})

describe("dev mock", () => {
  async function mock(mode: string, sha256 = SHA, token = TOKEN) {
    const { POST } = await import("@/app/api/dev/mock-analyst/[mode]/analyst/artifacts/[sha256]/reanalyze/route")
    const req = new NextRequest(`http://127.0.0.1:3000/api/dev/mock-analyst/${mode}/analyst/artifacts/${sha256}/reanalyze`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" })
    return POST(req, { params: Promise.resolve({ mode, sha256 }) })
  }

  it("is 404 in production, and in dev without its flag", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("DASHBOARD_DEV_MOCK_ANALYST", "1")
    expect((await mock("ok")).status).toBe(404)
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_ANALYST", "")
    expect((await mock("ok")).status).toBe(404)
  })

  it("serves each case the route knows", async () => {
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_ANALYST", "1")
    expect((await mock("ok", SHA, "wrong")).status).toBe(401)
    const codes: unknown[] = []
    for (const [mode, sha] of [["ok", SHA], ["ok", `0${SHA.slice(1)}`], ["running", SHA], ["limited", SHA], ["busy", SHA], ["unavailable", SHA], ["old", SHA]]) {
      const answer = await mock(mode, sha)
      upstream(async () => answer)
      const { status, json } = await rerun()
      codes.push([status, json.code])
      vi.resetModules() // a fresh limiter
    }
    expect(codes).toEqual([[202, undefined], [404, "not_stored"], [409, "in_progress"], [429, "rate_limited"], [503, "queue_full"], [503, "analysis_unavailable"], [501, "unsupported"]])
  })
})
