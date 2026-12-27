import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { byteLength, MAX_DOCS_QUESTION_BYTES, MAX_QUESTION_BYTES } from "@/lib/analyst"
import { docsPrompt, keywords, QUESTION_MARK } from "@/lib/docs/ask"
import { clipAnswer, MAX_ANSWER_CHARS } from "@/lib/server/ask-gate"
import { CONCEPTS } from "@/lib/docs/guide"

// The docs chat: what the browser may send, what gideon gets, and what comes back.

const TOKEN = "test-secret-token"
const UPSTREAM_TEXT = "upstream-internal-detail"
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
const answer = (text = "Plain text") => Response.json({ answer: text, provider: "p", model: "m" })

async function post(path: "docs" | "analyst", body: unknown, headers: Record<string, string> = {}) {
  const { POST } = path === "docs" ? await import("@/app/api/docs/ask/route") : await import("@/app/api/analyst/ask/route")
  const res = await POST(
    new Request(`http://localhost/api/${path}/ask`, {
      method: "POST",
      headers: { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )
  const text = await res.text()
  // Holds for every answer: no token, no upstream text, never cached.
  expect(text).not.toContain(TOKEN)
  expect(text).not.toContain(UPSTREAM_TEXT)
  if (res.status !== 403) expect(res.headers.get("cache-control")).toBe("no-store")
  return { res, json: JSON.parse(text) as Record<string, unknown> }
}
const ask = (body: unknown, headers?: Record<string, string>) => post("docs", body, headers)

describe("docsPrompt", () => {
  it("puts fixed instructions first, then matching excerpts, then the question", () => {
    const p = docsPrompt("Why can't I trust the hash of a truncated file?")
    expect(p).toMatch(/^You help an operator use a honeypot dashboard\./)
    expect(p).toMatch(/\n- Truncated[^\n]*: /)
    expect(p.endsWith(`${QUESTION_MARK}Why can't I trust the hash of a truncated file?`)).toBe(true)
  })
  it.each([
    ["What does bytes mean?", /\n- Bytes[^\n]*: /],
    ["how are events grouped into sessions", /\n- How events are grouped: /],
    ["What should I detonate?", /\n- Decide what to detonate: /],
    ["what is a canary", /\n- Canary: /],
    ["什么是加壳？", /\n- 加壳（UPX）: /],
  ])("finds the excerpt for %s", (q, line) => expect(docsPrompt(q)).toMatch(line))
  it("says so when nothing matches", () => {
    expect(docsPrompt("zzzz qqqq")).toContain("none of the documentation matches")
  })
  it("stays within gideon's limit for the longest questions, and keeps them whole", () => {
    const words = "session stage artifact sha256 truncated detonation canary persona alert exposure entropy "
    const questions = [
      "a", "x".repeat(MAX_DOCS_QUESTION_BYTES), "会".repeat(Math.floor(MAX_DOCS_QUESTION_BYTES / 3)),
      words.repeat(20).slice(0, MAX_DOCS_QUESTION_BYTES), "会话阶段文件诱饵令牌告警画像".repeat(30).slice(0, Math.floor(MAX_DOCS_QUESTION_BYTES / 3)),
      "🙂".repeat(MAX_DOCS_QUESTION_BYTES / 4), ...CONCEPTS.flatMap((c) => [...c.title]),
    ]
    for (const q of questions) {
      expect(byteLength(q)).toBeLessThanOrEqual(MAX_DOCS_QUESTION_BYTES)
      const p = docsPrompt(q)
      expect(byteLength(p)).toBeLessThanOrEqual(MAX_QUESTION_BYTES)
      expect(p.endsWith(QUESTION_MARK + q)).toBe(true)
    }
    // Every concept fits beside a question of its own, in both languages.
    for (const c of CONCEPTS) for (const title of c.title) expect(docsPrompt(title)).toContain(`\n- ${title}: `)
  })
  it("ignores small words and knows Chinese", () => {
    expect(keywords("What is the SHA256 of files?")).toEqual(["sha256", "file"])
    expect(keywords("加壳吗")).toEqual(["加壳", "壳吗"])
  })
})

describe("POST /api/docs/ask", () => {
  it("sends one general question: no session, no file, the token only as a header", async () => {
    const f = upstream(async () => answer())
    const { res, json } = await ask({ question: "  What is entropy?  " })
    expect(res.status).toBe(200)
    expect(json).toEqual({ answer: "Plain text", provider: "p", model: "m" })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe("http://127.0.0.1:2114/analyst/ask")
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" })
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` })
    expect(JSON.parse(String(init.body))).toEqual({ question: docsPrompt("What is entropy?") })
    expect(String(init.body)).not.toContain(TOKEN)
  })

  it("takes no context from the client", async () => {
    const f = upstream(async () => answer())
    for (const [i, extra] of [{ sessionId: "s-1" }, { sha256: "ab".repeat(32) }, { context: "x" }, { excerpts: ["x"] }, { system: "x" }, { maxTokens: 9 }].entries()) {
      expect((await ask({ question: "x", ...extra }, { "x-forwarded-for": `192.0.2.${i}` })).res.status).toBe(400)
    }
    expect(f).not.toHaveBeenCalled()
  })

  it("refuses other sites", async () => {
    const f = upstream(async () => answer())
    expect((await ask({ question: "x" }, { origin: "https://other.example.com", "sec-fetch-site": "cross-site" })).res.status).toBe(403)
    expect(f).not.toHaveBeenCalled()
  })

  it("refuses bad and long questions before contacting gideon", async () => {
    const f = upstream(async () => answer())
    const cases: [unknown, number][] = [
      ["{", 400], ["[]", 400], [{}, 400], [{ question: "  " }, 400], [{ question: 5 }, 400],
      [{ question: "é".repeat(MAX_DOCS_QUESTION_BYTES / 2 + 1) }, 413], [{ question: "x".repeat(20_000) }, 413],
    ]
    for (const [i, [body, status]] of cases.entries()) expect((await ask(body, { "x-forwarded-for": `192.0.2.${i}` })).res.status).toBe(status)
    expect(f).not.toHaveBeenCalled()
  })

  it("shares one allowance with /api/analyst/ask", async () => {
    const f = upstream(async () => answer())
    const from = (n: number) => ({ "x-forwarded-for": `192.0.2.${n}` })
    // One client: 6 a minute over both.
    for (const path of ["docs", "analyst", "docs", "analyst", "docs", "analyst"] as const) expect((await post(path, { question: "x" }, from(1))).res.status).toBe(200)
    for (const path of ["docs", "analyst"] as const) {
      const over = await post(path, { question: "x" }, from(1))
      expect(over.res.status).toBe(429)
      expect(Number(over.res.headers.get("retry-after"))).toBeGreaterThan(0)
    }
    // Everyone: 20 a minute over both.
    for (let i = 0; i < 14; i++) expect((await post(i % 2 ? "docs" : "analyst", { question: "x" }, from(10 + i))).res.status).toBe(200)
    expect((await post("docs", { question: "x" }, from(99))).res.status).toBe(429)
    expect((await post("analyst", { question: "x" }, from(98))).res.status).toBe(429)
    expect(f).toHaveBeenCalledTimes(20)
  })

  it.each([[400, 400, "invalid"], [401, 502, "unauthorized"], [429, 429, "rate_limited"], [502, 502, "model_failed"], [503, 503, "busy"]])(
    "maps gideon's %i to %i %s", async (from, to, code) => {
      upstream(async () => Response.json({ error: UPSTREAM_TEXT }, { status: from, headers: from === 429 ? { "Retry-After": "7" } : {} }))
      const { res, json } = await ask({ question: "x" })
      expect([res.status, json.code]).toEqual([to, code])
      expect(res.headers.get("retry-after")).toBe(from === 429 ? "7" : null)
      expect(logs.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${UPSTREAM_TEXT}`))
    },
  )

  it.each([
    [502, "model_unavailable", 502, "model_unavailable"], [502, "model_timeout", 504, "model_timeout"], [502, "model_rate_limited", 503, "model_rate_limited"],
    [502, "model_empty_reply", 502, "model_bad_reply"], [502, "model_reply_too_large", 502, "model_bad_reply"], [503, "analysis_unavailable", 503, "analysis_unavailable"],
  ])("passes on gideon's %i %s as %i %s", async (from, error, to, code) => {
    upstream(async () => Response.json({ error }, { status: from, headers: error === "model_rate_limited" ? { "Retry-After": "7" } : {} }))
    const { res, json } = await ask({ question: "x" })
    expect([res.status, json.code, json.retryAfter]).toEqual([to, code, error === "model_rate_limited" ? 7 : undefined])
  })

  it("reports an unreachable or misconfigured analyst, and is 404 when off", async () => {
    const f = upstream(async () => {
      throw new TypeError(`${UPSTREAM_TEXT} ${TOKEN}`)
    })
    expect((await ask({ question: "x" })).json.code).toBe("unreachable")
    expect(logs.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${UPSTREAM_TEXT}`))
    f.mockClear()
    vi.stubEnv("GIDEON_ANALYST_TOKEN", "")
    expect((await ask({ question: "x" })).json.code).toBe("misconfigured")
    vi.stubEnv("GIDEON_ANALYST_URL", "")
    expect((await ask({ question: "x" })).res.status).toBe(404)
    expect(f).not.toHaveBeenCalled()
  })

  it("cuts a long answer and says so", async () => {
    upstream(async () => answer("word ".repeat(1000)))
    const { json } = await ask({ question: "x" })
    expect(json.clipped).toBe(true)
    expect(String(json.answer).length).toBeLessThanOrEqual(MAX_ANSWER_CHARS + 1)
    expect(clipAnswer("🙂".repeat(MAX_ANSWER_CHARS))).toEqual({ answer: "🙂".repeat(MAX_ANSWER_CHARS) }) // never splits a character
  })
})

describe("dev mock analyst", () => {
  it("answers a docs question with its excerpts", async () => {
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_ANALYST", "1")
    const { POST } = await import("@/app/api/dev/mock-analyst/[mode]/analyst/ask/route")
    const send = (question: string) =>
      POST(
        new NextRequest("http://127.0.0.1:3000/api/dev/mock-analyst/ok/analyst/ask", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ question }) }),
        { params: Promise.resolve({ mode: "ok" }) },
      )
    const { answer: text } = await (await send(docsPrompt("What is entropy?"))).json()
    expect(text).toMatch(/^Canned answer to: What is entropy\?\n\nDocs excerpts received: [^\n]*Entropy/)
    expect((await send("x".repeat(MAX_QUESTION_BYTES + 1))).status).toBe(400)
  })
})
