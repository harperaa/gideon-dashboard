import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm, plainMasks } from "@/lib/mask-ref"
import { MAX_ANSWER_CHARS } from "@/lib/server/ask-gate"
import { setup, type Own } from "./always-mask-fixture"
import { CHARS, LISTS, PLACES, readable, V4, VALUES } from "./hidden-values"
import { analysis, B, ev, http, iso, SHA } from "./thread-events"

// What the analyst (a stub) returns, through the routes: no listed value can be read in it,
// neither as it is nor with characters in it that show as nothing. It is asked with the real ones.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 60_000 })

const plain = Object.values(VALUES)
/** Every value as it is, and with each of the characters in it. */
const ALL = [...plain, ...Object.values(CHARS).flatMap((c, i) => plain.map((v) => Object.values(PLACES)[i % 5](v, c)))]
const TEXT = ALL.join(" | ")
/** Few enough for a name of 200 characters. */
const NAME = [V4, PLACES.inside(V4, "\u200b"), PLACES.inside(VALUES.username, "\u{e0101}"), PLACES.inside(VALUES.host, "\u0335")].join(" ")

const T = Date.now() - 20 * 60_000
const session = { ID: "s-1", SourceIp: B, User: "root" }
const ANALYSIS = {
  Status: "ok", Summary: TEXT, Intent: TEXT, Risk: "high", IOCs: ALL, Provider: NAME, Model: NAME, Payloads: [{ Encoding: NAME, Excerpt: TEXT, Explanation: TEXT }], Error: `no route to ${TEXT}`, Notes: { [NAME]: TEXT }, SHA256: SHA,
}
const EVENTS = [
  ev({ ...session, DateTime: iso(T), Command: "id" }),
  http({ DateTime: iso(T + 1000), ID: "req-1", SourceIp: B, Artifact: { SHA256: SHA, SHA1: "b".repeat(40), MD5: "c".repeat(32), Size: 12, MIME: "text/plain", Source: "http://example.org/a", Filename: "a" } }),
  analysis({ ...session, DateTime: iso(T + 2000), SessionID: "s-1", Analysis: { ...ANALYSIS, RelatedIDs: ["s-1"] } }),
  analysis({ ...session, DateTime: iso(T + 3000), Msg: "Artifact analysis", Artifact: { SHA256: SHA } as never, Analysis: { ...ANALYSIS, RelatedIDs: ["req-1", SHA] } }),
  analysis({ ...session, DateTime: iso(T + 4000), SessionID: "s-1", Analysis: { Status: "error", Summary: "", Error: `dial ${TEXT}`, RelatedIDs: ["s-1"] } }),
]

let own: Own
const asked: string[] = []
/** The model answers with this. */
const model = (body: object, status = 200) =>
  vi.stubGlobal("fetch", async (_: string, init?: RequestInit) => {
    asked.push(String(init?.body ?? ""))
    return Response.json(body, { status })
  })
beforeEach(async () => {
  asked.length = 0
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await setup({ events: EVENTS, env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})

const expectNothing = (text: string, where: string) => expect(readable(text), where).toEqual([])
async function investigation() {
  const { body } = await own.post<{ id: string }>("/api/notebook", { op: "addItem", title: "Case", item: { type: "session", value: "s-1", snapshot: { protocol: "SSH", ip: B } } })
  return { id: body.id, url: `/api/notebook/investigations/${body.id}/ask`, extra: { items: ["session:s-1"] } }
}
const targets = async () => [{ url: "/api/analyst/ask", extra: { sessionId: "s-1" } }, { url: "/api/docs/ask", extra: {} }, await investigation()]

it("the check itself sees every one", () => {
  for (const v of ALL) expect(readable(v), JSON.stringify(v)).toHaveLength(1)
})

describe("a question", () => {
  it("is asked with the real values, and answered with masks: text, provider and model", async () => {
    const { maskOut } = await import("@/lib/server/always-mask")
    for (const { url, extra } of await targets()) {
      asked.length = 0
      model({ answer: ALL.slice(0, 40).join(" "), provider: NAME.slice(0, 90), model: NAME })
      const res = await own.call(url, { method: "POST", body: JSON.stringify({ question: `Who is ${linkForm(maskOut(V4))}?`, ...extra }) })
      expect(res.status, url).toBe(200)
      const text = await res.text()
      expectNothing(text, url)
      expect(plainMasks(text)).toContain("***.***.***.10")
      expect(asked[0], url).toContain(`Who is ${V4}?`)
    }
  })

  it("with a long answer is cut within no value", async () => {
    const inv = await investigation()
    for (const [url, extra, max] of [["/api/docs/ask", {}, MAX_ANSWER_CHARS], [inv.url, inv.extra, 8000]] as const) {
      for (const v of [V4, PLACES["beside a separator"](V4, "\u200b"), PLACES["in every gap"](VALUES.username, "\u{e0101}"), PLACES.inside(VALUES.host, "\u0335")]) {
        for (const room of [4, 7, 9]) {
          vi.resetModules() // for a new rate limit
          model({ answer: `${"x".repeat(max - room)} ${v} and more`, provider: "p", model: "m" })
          const { status, body } = await own.post<{ answer?: string; answers?: { answer: string }[] }>(url, { question: "Who?", ...extra })
          expect(status).toBe(200)
          expect(JSON.stringify(body)).toContain('"clipped":true')
          expect(body.answer ?? body.answers![0].answer, JSON.stringify([url, v, room])).toMatch(/^x+…$/)
        }
      }
    }
  })

  it("is saved with its answer: masked in the notebook and its export, also raw", async () => {
    const inv = await investigation()
    model({ answer: TEXT, provider: NAME.slice(0, 90), model: NAME })
    expect((await own.post(inv.url, { question: "Who?", ...inv.extra })).body).toMatchObject({ saved: true })
    // The file has the real answer, so that a purge finds it.
    expect(own.read("ir-notebook.json")).toContain(V4)
    for (const url of ["/api/notebook", `/api/notebook/investigations/${inv.id}`, ...["md", "json"].flatMap((f) => ["", "&raw=1"].map((raw) => `/api/notebook/export?investigation=${inv.id}&format=${f}${raw}`))]) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      const text = await res.text()
      expectNothing(text, url)
      // The list has only the titles.
      if (url !== "/api/notebook") expect(plainMasks(text), url).toMatch(/\*{3}\\*\.|\\\*/)
    }
  })

  it("that fails says nothing of the error", async () => {
    for (const status of [400, 404, 429, 500, 502, 503]) {
      vi.resetModules()
      for (const { url, extra } of await targets()) {
        model({ error: `no route to ${TEXT}`, answer: TEXT }, status)
        const text = await (await own.call(url, { method: "POST", body: JSON.stringify({ question: "Who?", ...extra }) })).text()
        expectNothing(text, `${url} ${status}`)
        expect(text).not.toContain("no route")
      }
    }
  })
})

describe("an analysis in the log", () => {
  it("on the pages of sessions, files, addresses and analyses", async () => {
    for (const url of ["/api/insights/session?id=s-1", "/api/insights/context?session=s-1", `/api/insights/context?sha256=${SHA}`, `/api/insights/ip?ip=${B}`, "/api/analyses?range=all", "/api/artifacts?range=all", "/api/events?range=all", "/api/threads?range=all&view=sessions", `/api/threads/events?range=all&ip=${B}`]) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      expectNothing(await res.text(), url)
    }
    expect(plainMasks(await (await own.call("/api/insights/context?session=s-1")).text())).toContain("***.***.***.10")
  })
})

describe("the static analysis of a file", () => {
  const REPORT = {
    schemaVersion: 1, sha256: SHA, fileType: { type: "script", description: NAME }, strings: ALL, iocs: ALL.map((value) => ({ type: "ip", value })), rules: [{ name: NAME, severity: "high", description: TEXT }],
    riskScore: 5, riskReasons: ALL, analyzerVersion: NAME,
  }
  const get = async () => {
    const { GET } = await import("@/app/api/analyst/artifacts/[sha256]/analysis/route")
    return GET(new Request("http://localhost/x"), { params: Promise.resolve({ sha256: SHA }) })
  }
  it("from gideon and from disk", async () => {
    model(REPORT)
    const text = await (await get()).text()
    expect(text).toContain("script")
    expectNothing(text, "gideon")
    model({}, 404)
    fs.mkdirSync(path.join(own.dir, "reports"))
    fs.writeFileSync(path.join(own.dir, "reports", `${SHA}.json`), JSON.stringify(REPORT))
    const { GIDEON_ROOT } = await import("@/lib/server/paths")
    expect(GIDEON_ROOT).toBe(own.dir)
    const disk = await (await get()).text()
    expect(disk).toContain("script")
    expectNothing(disk, "disk")
  })
  it("and a new one that is refused", async () => {
    model({ error: TEXT }, 500)
    const { POST } = await import("@/app/api/analyst/artifacts/[sha256]/reanalyze/route")
    const headers = { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "application/json" }
    const res = await POST(new Request("http://localhost/x", { method: "POST", headers, body: "{}" }), { params: Promise.resolve({ sha256: SHA }) })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expectNothing(await res.text(), "reanalyze")
  })
})
