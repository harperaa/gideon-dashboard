import { createHash } from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import nextConfig from "../next.config"
import { BODY_BUFFER_BYTES, DEFAULT_MAX_BYTES, readUploadResult, uploadLimit } from "@/lib/upload"
import { fileLabel, uploadConfig } from "@/lib/server/upload"

// The proxy to gideon's operator upload: what it accepts, sends, answers and never reveals.
// Samples here are harmless plain strings.

const TOKEN = "test-secret-token"
const UPSTREAM_TEXT = "upstream-internal-detail"
const SAMPLE = "EICAR-like harmless test string"
const MIB = 1024 * 1024
let logs: string[]

beforeEach(() => {
  logs = []
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a.map(String).join(" ")))
  vi.stubEnv("GIDEON_UPLOAD_URL", "http://127.0.0.1:2116")
  vi.stubEnv("GIDEON_UPLOAD_TOKEN", TOKEN)
  vi.stubEnv("GIDEON_CORE_CONFIG", "/nonexistent/gideon.yaml") // gideon's default limit
  vi.resetModules()
})
afterEach(() => {
  // Holds for every test: neither the token, nor upstream text, nor the sample is logged.
  expect(logs.join("\n")).not.toMatch(new RegExp(`${TOKEN}|${UPSTREAM_TEXT}|${SAMPLE}`))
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
const RESULT = { sha256: "ab".repeat(32), md5: "cd".repeat(16), ssdeep: "3:a:b", size: SAMPLE.length, mimeType: "text/plain", stored: true, duplicate: false }
const stored = (over: Record<string, unknown> = {}, status = 201) => Response.json({ ...RESULT, next: UPSTREAM_TEXT, ...over }, { status })

type Body = string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>
async function post(body: Body = SAMPLE, headers: Record<string, string | null> = {}) {
  const { POST } = await import("@/app/api/artifacts/upload/route")
  const all = {
    origin: "http://localhost",
    "sec-fetch-site": "same-origin",
    "content-type": "application/octet-stream",
    "content-length": body instanceof ReadableStream ? null : String(Buffer.byteLength(body)),
    ...headers,
  }
  const res = await POST(
    new Request("http://localhost/api/artifacts/upload", {
      method: "POST",
      headers: Object.entries(all).filter((h): h is [string, string] => h[1] !== null),
      body,
      duplex: "half",
    } as RequestInit),
  )
  const text = await res.text()
  // Holds for every answer: no token, no upstream text, never cached.
  expect(text).not.toContain(TOKEN)
  expect(text).not.toContain(UPSTREAM_TEXT)
  expect(res.headers.get("cache-control")).toBe("no-store")
  return { res, json: JSON.parse(text) as Record<string, unknown> }
}

describe("configuration", () => {
  const cfg = (url: string, token = TOKEN) => uploadConfig({ GIDEON_UPLOAD_URL: url, GIDEON_UPLOAD_TOKEN: token })
  it("is off without a URL and accepts a base or a full URL", () => {
    expect(cfg("")).toBeNull()
    expect(cfg("http://127.0.0.1:2116/")).toMatchObject({ ok: true, config: { url: "http://127.0.0.1:2116/artifacts" } })
    expect(cfg("https://a.example/x/artifacts")).toMatchObject({ ok: true, config: { url: "https://a.example/x/artifacts" } })
  })
  it("refuses a missing token and unsafe URLs without repeating them", () => {
    expect(cfg("http://127.0.0.1:2116", "")).toEqual({ ok: false, error: "GIDEON_UPLOAD_TOKEN is not set" })
    for (const u of ["nope", "ftp://a.example", "http://u:hunter2@a.example", "http://a.example/?token=hunter2", "http://a.example/#hunter2"]) {
      const r = cfg(u)
      expect(r?.ok).toBe(false)
      expect(JSON.stringify(r)).not.toContain("hunter2")
    }
  })
  it("uses gideon's limit, as far as Next.js hands over the whole body", () => {
    const limit = (maxArtifactBytes: unknown) => uploadLimit({ artifacts: { maxArtifactBytes } })
    expect([uploadLimit(null), limit(0), limit("x"), limit(-1)]).toEqual(Array(4).fill(DEFAULT_MAX_BYTES))
    expect([limit(1000), limit(64 * MIB)]).toEqual([1000, BODY_BUFFER_BYTES])
    expect(nextConfig.experimental?.proxyClientMaxBodySize).toBe(BODY_BUFFER_BYTES)
  })
  it("says only whether it is set up", async () => {
    const { GET } = await import("@/app/api/artifacts/upload/route")
    const get = async () => (await GET()).json()
    expect(await get()).toEqual({ enabled: true, ready: true })
    vi.stubEnv("GIDEON_UPLOAD_TOKEN", "")
    expect(await get()).toEqual({ enabled: true, ready: false })
    vi.stubEnv("GIDEON_UPLOAD_URL", "")
    expect(await get()).toEqual({ enabled: false, ready: false })
  })
})

describe("POST /api/artifacts/upload", () => {
  it("sends the unchanged bytes and the token to the configured host only, and returns known fields", async () => {
    const bytes = new Uint8Array([0, 255, 13, 10, 0, 128])
    const f = upstream(async () => stored({ size: 6, extra: "x" }))
    const { res, json } = await post(bytes, { "x-filename": "a%20b.bin", authorization: "Basic Zm9v" })
    expect(res.status).toBe(200)
    expect(json).toEqual({ ...RESULT, size: 6 })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe("http://127.0.0.1:2116/artifacts")
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" })
    expect(init.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/octet-stream", Accept: "application/json", "X-Filename": "a b.bin" })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect([...(init.body as Uint8Array)]).toEqual([...bytes])
  })

  it("puts a length and the name as UTF-8 on the wire", async () => {
    const seen: { headers?: http.IncomingHttpHeaders; body?: string } = {}
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => {
        seen.headers = req.headers
        seen.body = Buffer.concat(chunks).toString()
        res.writeHead(201, { "Content-Type": "application/json" }).end(JSON.stringify(RESULT))
      })
    })
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
    try {
      vi.stubEnv("GIDEON_UPLOAD_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      expect((await post(SAMPLE, { "x-filename": encodeURIComponent("样本 é\r\nX-Evil: 1.sh") })).res.status).toBe(200)
    } finally {
      server.close()
    }
    expect(seen.body).toBe(SAMPLE)
    expect(seen.headers).toMatchObject({ "content-length": String(SAMPLE.length), authorization: `Bearer ${TOKEN}` })
    expect(Buffer.from(String(seen.headers?.["x-filename"]), "latin1").toString("utf8")).toBe("样本 é__X-Evil: 1.sh")
    expect(seen.headers).not.toHaveProperty("x-evil")
  })

  it("makes a one-line label of at most 255 bytes from the name", () => {
    expect(fileLabel("..%2F..%2Fx%00%0A.sh")).toBe("../../x__.sh")
    expect(Buffer.byteLength(fileLabel(encodeURIComponent("é".repeat(200))))).toBe(254)
    for (const bad of [null, "", "%", "%ff", "x".repeat(5000)]) expect(fileLabel(bad)).toBe("")
  })

  it("refuses cross-origin requests", async () => {
    const f = upstream(async () => stored())
    const cases: Record<string, string | null>[] = [
      { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "http://evil.example" }, { origin: "null" },
      { origin: null, "sec-fetch-site": null },
    ]
    for (const h of cases) expect((await post(SAMPLE, h)).res.status).toBe(403)
    expect(f).not.toHaveBeenCalled()
  })

  it("refuses any other content type, and an encoded body", async () => {
    const f = upstream(async () => stored())
    for (const type of [null, "application/json", "multipart/form-data; boundary=x", "text/plain", "application/octet-streams"]) {
      const { res, json } = await post(new TextEncoder().encode(SAMPLE), { "content-type": type })
      expect([res.status, json.code]).toEqual([415, "wrong_type"])
    }
    expect((await post(SAMPLE, { "content-encoding": "gzip" })).res.status).toBe(415)
    expect(f).not.toHaveBeenCalled()
    expect((await post(SAMPLE, { "content-type": "Application/Octet-Stream; x=y" })).res.status).toBe(200)
  })

  it("refuses an empty, cut-off or unmeasured file", async () => {
    const f = upstream(async () => stored())
    const codes = []
    for (const [body, length] of [["", "0"], [SAMPLE, "1000"], [SAMPLE, "3"], [SAMPLE, null], [SAMPLE, "-1"], [SAMPLE, "1e3"]] as const) {
      codes.push((await post(body, { "content-length": length, "x-forwarded-for": `192.0.2.${codes.length}` })).json.code)
    }
    expect(codes).toEqual(["invalid", "invalid", "invalid", "length_required", "length_required", "length_required"])
    expect(f).not.toHaveBeenCalled()
  })

  it("stops reading at the size limit, whatever length was declared", async () => {
    const f = upstream(async () => stored())
    let pulled = 0
    let cancelled = false
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled++
          c.enqueue(new Uint8Array(MIB))
        },
        cancel() {
          cancelled = true
        },
      })
    const declared = await post(endless(), { "content-length": String(DEFAULT_MAX_BYTES + 1) })
    expect([declared.res.status, declared.json.code]).toEqual([413, "too_large"])
    expect(pulled).toBeLessThanOrEqual(1) // refused without reading
    pulled = 0
    const lying = await post(endless(), { "content-length": "10" })
    expect([lying.res.status, lying.json.code]).toEqual([413, "too_large"])
    expect(cancelled).toBe(true)
    expect(pulled).toBeLessThanOrEqual(DEFAULT_MAX_BYTES / MIB + 2)
    expect(f).not.toHaveBeenCalled()
    expect((await post(new Uint8Array(DEFAULT_MAX_BYTES))).res.status).toBe(200)
  })

  it.each([
    [400, 400, "invalid"], [401, 502, "unauthorized"], [403, 502, "unauthorized"], [404, 502, "misconfigured"], [405, 502, "misconfigured"],
    [413, 413, "too_large"], [415, 502, "misconfigured"], [429, 429, "rate_limited"], [500, 502, "failed"], [503, 503, "busy"], [507, 507, "full"],
  ])("maps gideon's %i to %i %s", async (from, to, code) => {
    const retry = from === 429 || from === 503
    upstream(async () => Response.json({ error: UPSTREAM_TEXT }, { status: from, headers: retry ? { "Retry-After": "7" } : {} }))
    const { res, json } = await post()
    expect([res.status, json.code]).toEqual([to, code])
    expect(res.headers.get("retry-after")).toBe(retry ? "7" : null)
    expect(json.retryAfter).toBe(retry ? 7 : undefined)
    expect(logs.join("\n")).toContain(`http://127.0.0.1:2116/artifacts answered ${from}`)
  })

  it("keeps the hashes of a file the full quarantine didn't take", async () => {
    upstream(async () => stored({ stored: false, error: UPSTREAM_TEXT }, 507))
    expect((await post()).json).toMatchObject({ code: "full", result: { ...RESULT, stored: false } })
  })

  it("reports an unreachable host without its error text, and a timeout", async () => {
    upstream(async () => {
      throw new TypeError(`redirected ${UPSTREAM_TEXT} ${TOKEN}`)
    })
    const { res, json } = await post()
    expect([res.status, json.code]).toEqual([502, "unreachable"])
    const { sendSample } = await import("@/lib/server/upload")
    const hang: Upstream = (_, init) => new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)))
    expect(await sendSample(new Uint8Array(1), "", { fetch: hang as typeof fetch, timeoutMs: 10 })).toEqual({ ok: false, code: "timeout" })
  })

  it("refuses an oversized or malformed answer", async () => {
    const answers = [
      () => stored({ pad: "x".repeat(20_000) }), () => new Response("not json"), () => stored({ sha256: "../../x" }),
      () => stored({ sha256: "AB".repeat(32) }), () => stored({ stored: "yes" }), () => stored({ size: -1 }),
    ]
    for (const make of answers) {
      upstream(async () => make())
      expect((await post()).json.code).toBe("misconfigured")
    }
    expect(readUploadResult({ ...RESULT, mimeType: { html: "x" } })?.mimeType).toBe("")
  })

  it("is 404 when off, and misconfigured without a token", async () => {
    const f = upstream(async () => stored())
    vi.stubEnv("GIDEON_UPLOAD_TOKEN", "")
    expect((await post()).json.code).toBe("misconfigured")
    vi.stubEnv("GIDEON_UPLOAD_URL", "")
    expect((await post()).res.status).toBe(404)
    expect(f).not.toHaveBeenCalled()
  })

  it("limits each client, and all of them together", async () => {
    upstream(async () => stored())
    const from = async (ip: string) => (await post(SAMPLE, { "x-forwarded-for": ip })).res
    for (let i = 0; i < 6; i++) expect((await from("192.0.2.1")).status).toBe(200)
    const over = await from("192.0.2.1")
    expect(over.status).toBe(429)
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0)
    for (let i = 0; i < 4; i++) expect((await from(`192.0.2.${10 + i}`)).status).toBe(200)
    expect((await from("192.0.2.99")).status).toBe(429)
  })

  it("passes on two files at a time", async () => {
    const release: (() => void)[] = []
    upstream(() => new Promise((ok) => release.push(() => ok(stored()))))
    const first = [post(), post()]
    await vi.waitFor(() => expect(release).toHaveLength(2))
    const third = await post()
    expect([third.res.status, third.json.code, third.res.headers.get("retry-after")]).toEqual([503, "busy", "5"])
    release.forEach((r) => r())
    for (const p of first) expect((await p).res.status).toBe(200)
    upstream(async () => stored())
    expect((await post()).res.status).toBe(200) // the slots are free again
  })
})

describe("dev mock upload", () => {
  async function mock(mode: string, body = SAMPLE, token = TOKEN) {
    const { POST } = await import("@/app/api/dev/mock-upload/[mode]/artifacts/route")
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }
    return POST(new NextRequest(`http://127.0.0.1:3000/api/dev/mock-upload/${mode}/artifacts`, { method: "POST", headers, body }), { params: Promise.resolve({ mode }) })
  }
  it("is 404 in production, and in dev without its flag", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("DASHBOARD_DEV_MOCK_UPLOAD", "1")
    expect((await mock("ok")).status).toBe(404)
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_UPLOAD", "")
    expect((await mock("ok")).status).toBe(404)
  })
  it("checks the token, hashes the body and serves each mode", async () => {
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DASHBOARD_DEV_MOCK_UPLOAD", "1")
    expect((await mock("ok", SAMPLE, "wrong")).status).toBe(401)
    const first = await mock("ok")
    expect(first.status).toBe(201)
    expect(await first.json()).toMatchObject({ sha256: createHash("sha256").update(SAMPLE).digest("hex"), size: SAMPLE.length, stored: true, duplicate: false })
    const again = await mock("ok")
    expect([again.status, (await again.json()).duplicate]).toEqual([200, true])
    expect((await mock("limited")).headers.get("retry-after")).toBe("60")
    const status = async (mode: string, body?: string) => (await mock(mode, body)).status
    expect([await status("busy"), await status("full"), await status("large"), await status("nope"), await status("ok", "")]).toEqual([503, 507, 413, 404, 400])
  })
})
