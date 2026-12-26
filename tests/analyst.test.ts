import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MAX_QUESTION_BYTES } from "@/lib/analyst"
import { analystConfig, clientLimiter } from "@/lib/server/analyst"

// The proxy to gideon's operator chat: what it accepts, sends, answers and never reveals.

const TOKEN = "test-secret-token"
const UPSTREAM_TEXT = "upstream-internal-detail"
const SHA = "ab".repeat(32)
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

type Upstream = (url: string, init: RequestInit) => Promise<Response>
function upstream(fn: Upstream) {
  const f = vi.fn(fn)
  vi.stubGlobal("fetch", f)
  return f
}
const answer = (over: Record<string, unknown> = {}) => Response.json({ answer: "Plain text", provider: "p", model: "m", ...over })

async function ask(body: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/analyst/ask/route")
  const res = await POST(
    new Request("http://localhost/api/analyst/ask", {
      method: "POST",
      headers: { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )
  const text = await res.text()
  // Holds for every answer: no token, no upstream text, never cached.
  expect(text).not.toContain(TOKEN)
  expect(text).not.toContain(UPSTREAM_TEXT)
  expect(res.headers.get("cache-control")).toBe("no-store")
  return { res, json: JSON.parse(text) as Record<string, unknown> }
}

describe("analystConfig", () => {
  const cfg = (url: string, token = TOKEN) => analystConfig({ GIDEON_ANALYST_URL: url, GIDEON_ANALYST_TOKEN: token })
  it("is off without a URL and accepts a base or a full URL", () => {
    expect(cfg("")).toBeNull()
    expect(cfg("http://127.0.0.1:2114/")).toMatchObject({ ok: true, config: { url: "http://127.0.0.1:2114/analyst/ask" } })
    expect(cfg("https://a.example/x/analyst/ask")).toMatchObject({ ok: true, config: { url: "https://a.example/x/analyst/ask", label: "https://a.example/x/analyst/ask" } })
  })
  it("refuses a missing token and unsafe URLs without repeating them", () => {
    expect(cfg("http://127.0.0.1:2114", "")).toEqual({ ok: false, error: "GIDEON_ANALYST_TOKEN is not set" })
    for (const u of ["nope", "ftp://a.example", "http://u:hunter2@a.example", "http://a.example/?token=hunter2"]) {
      const r = cfg(u)
      expect(r?.ok).toBe(false)
      expect(JSON.stringify(r)).not.toContain("hunter2")
    }
  })
})

describe("POST /api/analyst/ask", () => {
  it("sends the token only as a header to the configured host, follows no redirect, and forwards known fields only", async () => {
    const f = upstream(async () => answer({ extra: "x", sessionId: "s-1" }))
    const { res, json } = await ask({ question: "  What happened?  ", sessionId: "s-1", url: "http://192.0.2.1/" })
    expect(res.status).toBe(200)
    expect(json).toEqual({ answer: "Plain text", provider: "p", model: "m" })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe("http://127.0.0.1:2114/analyst/ask")
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" })
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.parse(String(init.body))).toEqual({ question: "What happened?", sessionId: "s-1" })
  })

  it("refuses bad input before contacting gideon", async () => {
    const f = upstream(async () => answer())
    const cases: [unknown, number][] = [
      ["{", 400], ["[]", 400], [{}, 400], [{ question: "   " }, 400], [{ question: 5 }, 400],
      [{ question: "é".repeat(MAX_QUESTION_BYTES / 2 + 1) }, 413], // counted in bytes
      [{ question: "x".repeat(20_000) }, 413],
      [{ question: "x", sessionId: "s".repeat(129) }, 400], [{ question: "x", sessionId: {} }, 400],
      [{ question: "x", sha256: SHA.toUpperCase() }, 400], [{ question: "x", sha256: "ab" }, 400],
    ]
    for (const [i, [body, status]] of cases.entries()) expect((await ask(body, { "x-forwarded-for": `192.0.2.${i}` })).res.status).toBe(status)
    expect(f).not.toHaveBeenCalled()
  })

  it.each([
    [400, 400, "invalid"], [401, 502, "unauthorized"], [403, 502, "unauthorized"], [404, 404, "not_found"], [405, 502, "misconfigured"],
    [413, 413, "too_large"], [415, 502, "misconfigured"], [429, 429, "rate_limited"], [502, 502, "model_failed"], [503, 503, "busy"],
  ])("maps gideon's %i to %i %s", async (from, to, code) => {
    upstream(async () => Response.json({ error: UPSTREAM_TEXT }, { status: from, headers: from === 429 || from === 503 ? { "Retry-After": "7" } : {} }))
    const { res, json } = await ask({ question: "x", sha256: SHA })
    expect(res.status).toBe(to)
    expect(json.code).toBe(code)
    expect(res.headers.get("retry-after")).toBe(from === 429 || from === 503 ? "7" : null)
    expect(json.retryAfter).toBe(from === 429 || from === 503 ? 7 : undefined)
    expect(logs.join("\n")).toContain(`http://127.0.0.1:2114/analyst/ask answered ${from}`)
    expect(logs.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${UPSTREAM_TEXT}`))
  })

  it.each([
    [502, "model_unavailable", 502, "model_unavailable"], [502, "model_timeout", 504, "model_timeout"], [502, "model_rate_limited", 503, "model_rate_limited"],
    [502, "model_empty_reply", 502, "model_bad_reply"], [502, "model_reply_too_large", 502, "model_bad_reply"], [503, "analysis_unavailable", 503, "analysis_unavailable"],
  ])("maps gideon's %i %s to %i %s", async (from, error, to, code) => {
    upstream(async () => Response.json({ error, detail: UPSTREAM_TEXT }, { status: from, headers: { "Retry-After": "7" } }))
    const { res, json } = await ask({ question: "x", sessionId: "s" })
    expect([res.status, json.code]).toEqual([to, code])
    // Only a rate limit says when to come back.
    expect([res.headers.get("retry-after"), json.retryAfter]).toEqual(code === "model_rate_limited" ? ["7", 7] : [null, undefined])
    expect(logs.join("\n")).toContain(`answered ${from} (${error})`)
    expect(logs.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${UPSTREAM_TEXT}`))
  })

  it("has no wait for a model rate limit without Retry-After", async () => {
    upstream(async () => Response.json({ error: "model_rate_limited" }, { status: 502 }))
    const { res, json } = await ask({ question: "x" })
    expect([json.code, json.retryAfter, res.headers.get("retry-after")]).toEqual(["model_rate_limited", undefined, null])
  })

  it.each([
    [502, { error: "model_exploded" }, "model_failed"], [502, { error: "analysis unavailable" }, "model_failed"], [502, { error: "toString" }, "model_failed"],
    [502, { error: ["model_timeout"] }, "model_failed"], [500, { error: "model_timeout" }, "model_failed"], [503, {}, "busy"], [503, { error: "other" }, "busy"],
    [429, { error: "model_timeout" }, "rate_limited"],
  ])("goes by the status alone for %i %j", async (status, body, code) => {
    upstream(async () => Response.json(body, { status }))
    expect((await ask({ question: "x" })).json.code).toBe(code)
    expect(logs.join("\n")).toMatch(new RegExp(`answered ${status}$`))
  })

  it("treats a 404 that isn't gideon's as a wrong address", async () => {
    upstream(async () => new Response("<html>", { status: 404 }))
    expect((await ask({ question: "x", sessionId: "s" })).json.code).toBe("misconfigured")
  })

  it("reports an unreachable host without its error text", async () => {
    upstream(async () => {
      throw new TypeError(`redirected ${UPSTREAM_TEXT} ${TOKEN}`)
    })
    const { res, json } = await ask({ question: "x" })
    expect([res.status, json.code]).toEqual([502, "unreachable"])
    expect(logs.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${UPSTREAM_TEXT}`))
  })

  it("reports a timeout", async () => {
    const { askAnalyst } = await import("@/lib/server/analyst")
    const hang: Upstream = (_, init) => new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)))
    expect(await askAnalyst({ question: "x" }, { fetch: hang as typeof fetch, timeoutMs: 10 })).toEqual({ ok: false, code: "timeout" })
  })

  it("refuses an oversized or malformed answer", async () => {
    upstream(async () => answer({ answer: "x".repeat(70_000) }))
    expect((await ask({ question: "x" })).res.status).toBe(502)
    upstream(async () => new Response("not json"))
    expect((await ask({ question: "x" })).res.status).toBe(502)
    upstream(async () => answer({ answer: { html: "x" } }))
    expect((await ask({ question: "x" })).res.status).toBe(502)
  })

  it("is 404 when off, and misconfigured without a token", async () => {
    const f = upstream(async () => answer())
    const { GET } = await import("@/app/api/analyst/ask/route")
    expect(await (await GET()).json()).toEqual({ enabled: true, ready: true })
    vi.stubEnv("GIDEON_ANALYST_TOKEN", "")
    expect(await (await GET()).json()).toEqual({ enabled: true, ready: false })
    expect((await ask({ question: "x" })).json.code).toBe("misconfigured")
    vi.stubEnv("GIDEON_ANALYST_URL", "")
    expect(await (await GET()).json()).toEqual({ enabled: false, ready: false })
    expect((await ask({ question: "x" })).res.status).toBe(404)
    expect(f).not.toHaveBeenCalled()
  })

  it("limits each client, and all of them together", async () => {
    upstream(async () => answer())
    for (let i = 0; i < 6; i++) expect((await ask({ question: "x" }, { "x-forwarded-for": "192.0.2.1" })).res.status).toBe(200)
    const over = await ask({ question: "x" }, { "x-forwarded-for": "192.0.2.1" })
    expect(over.res.status).toBe(429)
    expect(Number(over.res.headers.get("retry-after"))).toBeGreaterThan(0)
    expect((await ask({ question: "x" }, { "x-forwarded-for": "192.0.2.2" })).res.status).toBe(200)

    const allow = clientLimiter(2, 3, 1000)
    expect([allow("a", 0), allow("a", 100), allow("a", 200), allow("b", 300), allow("c", 400)]).toEqual([0, 0, 800, 0, 600])
    expect(allow("c", 1001)).toBe(0)
  })
})

describe("dev mock analyst", () => {
  async function mock(mode: string, body: unknown = { question: "Hi" }, token = TOKEN) {
    const { POST } = await import("@/app/api/dev/mock-analyst/[mode]/analyst/ask/route")
    const req = new NextRequest(`http://127.0.0.1:3000/api/dev/mock-analyst/${mode}/analyst/ask`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
    return POST(req, { params: Promise.resolve({ mode }) })
  }
  it("is 404 in production, and in dev without its flag", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("DASHBOARD_DEV_MOCK_ANALYST", "1")
    expect((await mock("ok")).status).toBe(404)
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_ANALYST", "")
    expect((await mock("ok")).status).toBe(404)
  })
  it("checks the token and serves each mode", async () => {
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_ANALYST", "1")
    expect((await mock("ok", undefined, "wrong")).status).toBe(401)
    expect((await (await mock("ok")).json()).answer).toContain("Canned answer to: Hi")
    expect((await mock("limited")).headers.get("retry-after")).toBe("60")
    expect([(await mock("busy")).status, (await mock("unavailable")).status, (await mock("nope")).status]).toEqual([503, 502, 404])
    for (const code of ["model_unavailable", "model_timeout", "model_rate_limited", "model_empty_reply", "model_reply_too_large", "analysis_unavailable"]) {
      const res = await mock(code)
      expect([res.status, await res.json()]).toEqual([code === "analysis_unavailable" ? 503 : 502, { error: code }])
      expect(res.headers.get("retry-after")).toBe(code === "model_rate_limited" ? "30" : null)
    }
  })
})
