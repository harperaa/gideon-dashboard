import fs from "node:fs"
import path from "node:path"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { plainMasks, linkForm } from "@/lib/mask-ref"
import type { Investigation } from "@/lib/notebook/types"
import { EVENTS, fakeLive, HOST, IN_RANGE, IP, IP6, MARKER, PRIVATE, PURGED, RANGE, setup, SHARED, T0, USER, VALUES, type Own } from "./always-mask-fixture"
import { B, SHA } from "./thread-events"

// No route sends a value that is always masked, whatever it is asked, and all of them still
// find what is asked for by its reference.

// It only works inside a request of a running server.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await setup()
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})

function expectClean(text: string) {
  for (const v of PRIVATE) expect(text.toLowerCase()).not.toContain(v.toLowerCase())
  expect(text).not.toMatch(MARKER)
}
/** The reference of a value, as it stands in a link. */
async function token(value: string) {
  const { maskOut } = await import("@/lib/server/always-mask")
  const out = linkForm(maskOut(value))
  expect(out).toMatch(/^m:/)
  return encodeURIComponent(out)
}
type Items = { items: { ID: string; SourceIp: string }[] }

describe("every route uses the masking answers", () => {
  // The one route that is for showing a real value, and what runs before any route.
  const EXEMPT = ["src/app/api/config/reveal/route.ts", "src/lib/server/response.ts", "src/proxy.ts"]
  it("and none makes its own", () => {
    const root = process.cwd()
    const files = ["src/app", "src/lib"].flatMap((d) => (fs.readdirSync(path.join(root, d), { recursive: true }) as string[]).map((f) => path.join(d, f)))
    const direct = [...files, "src/proxy.ts"].filter((f) => /\.tsx?$/.test(f) && !f.includes("/api/dev/")).filter((f) => {
      const text = fs.readFileSync(path.join(root, f), "utf8")
      return /import (?!type)[^\n]*\bNextResponse\b[^\n]*from "next\/server"|\bResponse\.json\(/.test(text.replace(/\bNextResponse\.json/g, ""))
    })
    expect(direct.filter((f) => !EXEMPT.includes(f))).toEqual([])
  })
})

describe("answers", () => {
  it.each([
    "/api/events?range=all&withStats=1", "/api/events?range=all&service=web.yaml", "/api/stats?range=all", "/api/artifacts?range=all", "/api/analyses?range=all",
    "/api/threads?range=all", "/api/threads?range=all&view=sessions", "/api/threads/techniques?range=all", "/api/threads/automation?range=all", "/api/threads/drivers?range=all", "/api/alerts/history",
    "/api/insights/session?id=s-own", `/api/insights/context?session=s-own&sha256=${SHA}`, "/api/config/services", "/api/config/services/activity", "/api/config/core",
    "/api/config/masking", "/api/config/masking?counts=1", "/api/purge/identifiers", "/api/exposure",
  ])("%s", async (url) => {
    const res = await own.call(url)
    expect(res.status).toBe(200)
    expectClean(await res.text())
  })

  it("the masks are the plain ones of the configuration pages", async () => {
    const { items } = await own.get<Items>("/api/events?range=all")
    const shown = plainMasks(JSON.stringify(items))
    for (const mask of ["***.***.***.91", "****:…:9c3e", "***.***.***.17", "***.***.***.6", "****.net", "…yops"]) expect(shown).toContain(mask)
    expect(items.map((e) => e.ID).sort()).toEqual(EVENTS.map((e) => e.ID).sort())
  })

  it("names the service a filter has the file of, masked", async () => {
    const { serviceName, items } = await own.get<Items & { serviceName: string }>("/api/events?range=all&service=web.yaml")
    expect(plainMasks(serviceName)).toBe("Front of ****.net")
    expect(items.map((e) => e.ID)).toEqual(["req-6"])
  })

  it("for each value, asked for by the value or by its reference", async () => {
    const ips = { IP, IP6, IN_RANGE, SHARED }
    for (const value of Object.values(ips)) {
      for (const ask of [encodeURIComponent(value), await token(value)]) {
        for (const url of [`/api/events?range=all&ip=${ask}`, `/api/threads/attacker?range=all&ip=${ask}`, `/api/threads/events?range=all&ip=${ask}`, `/api/threads/related?ip=${ask}`, `/api/insights/ip?ip=${ask}`, `/api/insights/context?ip=${ask}`]) {
          const res = await own.call(url)
          expect(res.status, url.split("?")[0]).toBe(200)
          expectClean(await res.text())
        }
        const { items } = await own.get<Items>(`/api/events?range=all&ip=${ask}`)
        expect(items).toHaveLength(EVENTS.filter((e) => e.SourceIp === value).length)
      }
    }
  })

  it("the search finds the same by a value and by its reference", async () => {
    for (const value of Object.values(VALUES)) {
      const byValue = await own.get<Items>(`/api/events?range=all&q=${encodeURIComponent(value)}`)
      const byToken = await own.get<Items>(`/api/events?range=all&q=${await token(value)}`)
      expect(byValue.items.length, value).toBeGreaterThan(0)
      expect(byToken.items.map((e) => e.ID)).toEqual(byValue.items.map((e) => e.ID))
    }
    expect((await own.get<{ total: number }>(`/api/threads?range=all&q=${await token(USER)}`)).total).toBeGreaterThan(0)
    own.sent.forEach(expectClean)
  })

  it("other filters by reference", async () => {
    expect((await own.get<Items>(`/api/events?range=all&user=${await token(USER)}`)).items).toHaveLength(3)
    expect(await own.get(`/api/threads/drivers?range=all&ip=${await token(IP)}`)).toEqual(await own.get(`/api/threads/drivers?range=all&ip=${IP}`))
    // And as many as the list has.
    for (const q of [`ip=${await token(IP)}`, `q=${await token(USER)}`]) {
      const { counts } = await own.get<{ counts: Record<string, number> }>(`/api/threads/drivers?range=all&view=sessions&${q}`)
      const { items, total } = await own.get<{ total: number; items: { driver: { id: string } }[] }>(`/api/threads?range=all&view=sessions&${q}`)
      expect(total).toBeGreaterThan(0)
      expect(items).toHaveLength(total)
      for (const [id, n] of Object.entries(counts)) expect(items.filter((s) => s.driver.id === id), id).toHaveLength(n)
    }
    expect((await own.get<Items>(`/api/events?range=all&service=${encodeURIComponent("Front of ")}${await token(HOST)}`)).items).toHaveLength(1)
    expect(plainMasks(JSON.stringify(await own.get(`/api/alerts/history?q=${await token(IP)}`)))).toContain('"key":"***.***.***.91"')
  })

  it("the shared addresses only while they are on the list", async () => {
    vi.stubEnv("DASHBOARD_OWNER_DEFAULTS", "false")
    const text = JSON.stringify(await own.get("/api/events?range=all"))
    expect(text).toContain(SHARED)
    expect(text).not.toContain(IP)
  })

  it("an error that has a value in it", async () => {
    const { NextResponse } = await import("@/lib/server/response")
    expectClean(await NextResponse.json({ error: `connect ECONNREFUSED ${IP}:3100 (${HOST})` }, { status: 502 }).text())
  })

  it("what is typed into the search box", async () => {
    const { body } = await own.post<{ text: string }>("/api/mask", { text: `from ${IP} by ${USER}` })
    expect(plainMasks(body.text)).toBe("from ***.***.***.91 by …yops")
    expect((await own.post<{ text: string }>("/api/mask", { text: decodeURIComponent(await token(HOST)) })).body.text).toBe((await own.post<{ text: string }>("/api/mask", { text: HOST })).body.text)
    own.sent.forEach(expectClean)
    for (const bad of [{}, { text: 5 }, { text: "x".repeat(5000) }, null]) expect((await own.post("/api/mask", bad)).status).toBe(400)
    const { POST } = await import("@/app/api/mask/route")
    expect((await POST(new Request("http://localhost/api/mask", { method: "POST", headers: { origin: "http://evil.example", "sec-fetch-site": "cross-site", "content-type": "application/json" }, body: "{}" }))).status).toBe(403)
  })
})

describe("the live feed", () => {
  it.each([["everything", ""], ["a search by reference", IP]])("for %s", async (_, q) => {
    vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113")
    vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
    const upstream = fakeLive({ ...EVENTS[1], Body: Object.values(VALUES).join(" ") })
    const stop = new AbortController()
    const res = await own.call(`/api/live${q && `?q=${await token(q)}`}`, { signal: stop.signal })
    const reader = res.body!.getReader()
    let text = ""
    while (!text.includes("event: event")) text += new TextDecoder().decode((await reader.read()).value)
    stop.abort()
    upstream.stop()
    expectClean(text)
    expect(plainMasks(text)).toContain('"SourceIp":"***.***.***.91"')
  })
})

describe("answers of the analyst", () => {
  it.each(["/api/analyst/ask", "/api/docs/ask"])("%s", async (url) => {
    const asked: string[] = []
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      asked.push(String(init.body))
      return Response.json({ answer: `It was ${Object.values(VALUES).join(", ")}.`, provider: "p", model: "m" })
    })
    const { status, body } = await own.post<{ answer: string }>(url, { question: `What did ${decodeURIComponent(await token(IP))} do?` })
    expect(status).toBe(200)
    expectClean(JSON.stringify(body))
    expect(plainMasks(body.answer)).toContain("***.***.***.91, ****:…:9c3e")
    // gideon is asked about the real one.
    expect(asked[0]).toContain(IP)
  })

  const REVERSED = IP.split(".").reverse().join(".")
  const FORMS = [`%2F${IP}`, `%20${IP}`, IP.replaceAll(".", "%2E"), `%252F${HOST}`, `\\n${HOST.replaceAll(".", "%2E")}`, `\\x0a${IP}`,`\n${IP}`, `\\x31${IP}`, `word_${IP}_8080`, `a${IP}b`, IP.replaceAll(".", "-"), REVERSED, `${REVERSED}.in-addr.arpa`, REVERSED.replaceAll(".", "-")]
  const SECRET = [IP, IP.replaceAll(".", "-"), REVERSED, REVERSED.replaceAll(".", "-")]
  const expectNoForm = (text: string) => {
    expectClean(text)
    for (const v of SECRET) expect(text).not.toContain(v)
  }
  /** gideon's listener, which answers in one JSON object. No model is asked. */
  const upstream = (body: object, status = 200) => vi.stubGlobal("fetch", async () => Response.json(body, { status }))
  /** An investigation with one session to ask about. */
  async function investigation() {
    const { body } = await own.post<{ id: string }>("/api/notebook", { op: "addItem", title: "Case", item: { type: "session", value: "s-own", snapshot: { protocol: "SSH", ip: IP } } })
    return { id: body.id, url: `/api/notebook/investigations/${body.id}/ask`, extra: { items: ["session:s-own"] } }
  }
  const targets = async () => [{ url: "/api/analyst/ask", extra: {} }, { url: "/api/docs/ask", extra: {} }, await investigation()]

  it("mask an address in every form, also in the name of the model, and when they are read again", async () => {
    upstream({ answer: `Seen: ${FORMS.join(" | ")}.`, provider: `p-${IP}`, model: `m_${IP}_1`, citations: [IP] })
    const inv = await investigation()
    for (const { url, extra } of [...(await targets()).slice(0, 2), inv]) {
      const res = await own.call(url, { method: "POST", body: JSON.stringify({ question: "Who?", ...extra }) })
      expect(res.status, url).toBe(200)
      // One JSON answer, not a stream: there is no part of a value that is sent by itself.
      expect(res.headers.get("content-type"), url).toContain("application/json")
      const text = await res.text()
      expectNoForm(text)
      expect(plainMasks(text), url).toContain("word_***.***.***.91_8080")
    }
    // What is saved is the real answer, so that a purge finds it. What is read is not.
    expect(own.read("ir-notebook.json")).toContain(`word_${IP}_8080`)
    for (const url of [`/api/notebook/investigations/${inv.id}`, "/api/notebook", `/api/notebook/export?investigation=${inv.id}&format=md&raw=1`, `/api/notebook/export?investigation=${inv.id}&format=json&raw=1`]) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      expectNoForm(await res.text())
    }
    expect(plainMasks(JSON.stringify(await own.get(`/api/notebook/investigations/${inv.id}`)))).toContain("word_***.***.***.91_8080")
  })

  it("don't end within an address when they are too long", async () => {
    const { MAX_ANSWER_CHARS } = await import("@/lib/server/ask-gate")
    const inv = await investigation()
    for (const [url, extra, max] of [["/api/docs/ask", {}, MAX_ANSWER_CHARS], [inv.url, inv.extra, 8000]] as const) {
      // The last characters that are kept would be "10.77.3.9", which is not on the list.
      upstream({ answer: `${"x".repeat(max - 10)} ${IP} and more`, provider: "p", model: "m" })
      const { status, body } = await own.post(url, { question: "Who?", ...extra })
      expect(status).toBe(200)
      expect(JSON.stringify(body)).toContain('"clipped":true')
      expect(JSON.stringify(body)).not.toContain("10.77")
    }
    expect(own.read("ir-notebook.json")).not.toContain("10.77.3.9…")
  })

  it("pass on nothing of an error", async () => {
    for (const { url, extra } of await targets()) {
      for (const status of [400, 404, 500, 502, 503]) {
        upstream({ error: `no route to ${FORMS.join(" ")}` }, status)
        const res = await own.call(url, { method: "POST", headers: {}, body: JSON.stringify({ question: "Who?", ...extra }) })
        const text = await res.text()
        expectNoForm(text)
        expect(text).not.toContain("no route")
      }
      vi.resetModules() // for a new rate limit
    }
  })
})

describe("an address that is only masked", () => {
  const V4 = "192.0.2.10"
  const FORMS = [`\\x0a${V4}`, `word_${V4}_8080`, "192-0-2-10", "10.2.0.192.in-addr.arpa", "10-2-0-192"]
  const seed = async (lists: object) => {
    own.cleanup()
    const mine = { ...EVENTS[1], SourceIp: V4, RemoteAddr: `${V4}:1`, Command: FORMS.join(" "), CommandRaw: `\\x0a${V4}`, CommandOutput: `\n${V4} word_${V4}_80` }
    own = await setup({ events: [mine] })
    fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ...lists }))
  }

  it.each([["among the host names", { hostnames: [V4] }], ["on its own list", { maskOnlyIps: [V4] }]])("%s is in no answer, and found by its reference", async (_, lists) => {
    await seed(lists)
    for (const url of ["/api/events?range=all", "/api/threads?range=all", "/api/threads?range=all&view=sessions", `/api/threads/events?range=all&ip=${await token(V4)}`, "/api/insights/session?id=s-own", "/api/stats?range=all", "/api/config/masking"]) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      const text = await res.text()
      for (const v of [V4, "192-0-2-10", "10.2.0.192", "10-2-0-192"]) expect(text, url).not.toContain(v)
      expect(text, url).toContain("***.***.***.10")
    }
    expect((await own.get<Items>(`/api/events?range=all&ip=${await token(V4)}`)).items).toHaveLength(1)
    expect((await own.get<Items>(`/api/events?range=all&q=${await token(V4)}`)).items).toHaveLength(1)
  })
})

describe("the notebook", () => {
  /** As the browser does it: with the masks it was sent. */
  async function fill() {
    const { maskOut } = await import("@/lib/server/always-mask")
    const item = maskOut({ type: "ip", value: IP, snapshot: { ip: IP, title: `${USER} on ${HOST}`, time: new Date(T0).toISOString() } })
    const { body } = await own.post<{ id: string }>("/api/notebook", { op: "addItem", title: `Case ${HOST}`, item, note: `Came from ${IP6}` })
    for (const [type, value] of [["domain", HOST], ["url", `http://${HOST}/a`], ["command", `ping ${IN_RANGE}`]]) {
      expect((await own.post("/api/notebook", { op: "addItem", investigation: body.id, item: { type, value: maskOut(value) } })).status).toBe(200)
    }
    return body.id
  }

  it("keeps the real values, and shows only masks", async () => {
    const id = await fill()
    const file = own.read("ir-notebook.json")
    for (const v of [IP, IP6, HOST, USER, IN_RANGE]) expect(file).toContain(v)
    expect(file).not.toMatch(/[\u{e0100}-\u{e01ef}]|m:[\w-]{19}/u)
    const saved = await own.get<Investigation>(`/api/notebook/investigations/${id}`)
    expect(saved.items.map((i) => plainMasks(i.value)).sort()).toEqual(["***.***.***.91", "****.net", "http://****.net/a", "ping ***.***.***.17"].sort())
    expectClean(JSON.stringify(await own.get("/api/notebook")))
    expect(await own.get(`/api/notebook?q=${await token(IP6)}`)).toEqual({ matches: [id] })
    // The same value, typed in full this time, is the same item.
    expect((await own.post("/api/notebook", { op: "addItem", investigation: id, item: { type: "ip", value: IP } })).status).not.toBe(200)
    own.sent.forEach(expectClean)
  })

  it("is exported with masks, also when raw values are asked for", async () => {
    await fill()
    for (const query of ["format=md", "format=json", "format=md&raw=1", "format=json&raw=1"]) {
      const res = await own.call(`/api/notebook/export?${query}`)
      expect(res.status).toBe(200)
      const text = await res.text()
      expectClean(text)
      expect(text).toContain("***.***.***.91")
      // Nothing in the file can be turned back.
      expect(text).not.toMatch(/[\u{e0100}-\u{e01ef}]|m:[\w-]{19}/u)
    }
  })

  it("can still be purged by the real values", async () => {
    await fill()
    const { countNotebook, purgeNotebook } = await import("@/lib/server/notebook/purge")
    const real = { match: (t: string) => [IP, IP6, HOST].some((v) => t.includes(v)), replace: (t: string) => [IP, IP6, HOST].reduce((s, v) => s.replaceAll(v, "[gone]"), t) }
    const found = await countNotebook(real)
    expect(found.investigations).toMatchObject([{ items: 3 }])
    await purgeNotebook(real)
    expect((await countNotebook(real)).investigations).toEqual([])
    // What was not asked for is still there.
    expect(own.read("ir-notebook.json")).toContain(`ping ${IN_RANGE}`)
    expect(own.read("ir-notebook.json")).not.toContain(IP)
  })

  it("loses nothing with the key, and refuses a mask that nobody can resolve any more", async () => {
    const id = await fill()
    const { maskOut } = await import("@/lib/server/always-mask")
    const old = maskOut({ type: "ip", value: SHARED })
    const oldName = maskOut(USER)
    const lists = own.read("owner-identifiers.json")
    fs.rmSync(path.join(own.dir, "mask.key"))
    delete (globalThis as { __maskKeys?: unknown }).__maskKeys
    vi.resetModules()

    const saved = await own.get<Investigation>(`/api/notebook/investigations/${id}`)
    expect(saved.items.map((i) => plainMasks(i.value))).toContain("***.***.***.91")
    const { countNotebook } = await import("@/lib/server/notebook/purge")
    expect((await countNotebook({ match: (t) => t.includes(IP), replace: (t) => t.replaceAll(IP, "x") })).investigations).toMatchObject([{ items: 1 }])
    expect((await own.post("/api/notebook", { op: "addItem", investigation: id, item: old })).status).toBe(400)
    expect((await own.post("/api/notebook", { op: "addItem", investigation: id, item: { type: "ip", value: SHARED } })).status).toBe(200)
    expect(own.read("ir-notebook.json")).toContain(SHARED)
    expect((await own.post(`/api/notebook/investigations/${id}/ask`, { question: `Who is ${oldName}?`, items: [saved.items[0].key] })).status).toBe(400)
    // Nor is one saved in the configuration.
    const { StaleMask, unmaskText, unmaskYaml } = await import("@/lib/server/mask")
    expect(() => unmaskText(oldName)).toThrow(StaleMask)
    expect(() => unmaskYaml(`user: ${oldName}\n`)).toThrow(StaleMask)
    expect((await own.post("/api/config/masking", { ips: [], maskOnlyIps: [], hostnames: [], usernames: [oldName] }, "PUT")).status).not.toBe(200)
    expect(own.read("owner-identifiers.json")).toBe(lists)
    own.sent.forEach(expectClean)
  })
})

describe("notifications", () => {
  it.each(["webhook", "slack", "telegram", "discord", "feishu", "dingtalk", "wecom"] as const)("%s", async (type) => {
    vi.stubEnv("DASHBOARD_PUBLIC_URL", "https://dash.example.com")
    const { buildRequest } = await import("@/lib/server/alerts/notify")
    const rule = { id: "r1", name: `From ${HOST}`, enabled: true, severity: "warning", window: "5m", thresholdOp: "gte", threshold: 1, groupBy: "SourceIp", intervalSeconds: 60, cooldownMinutes: 30, channels: [], conditions: [{ field: "SourceIp", op: "eq", value: IP }] }
    const { payload } = buildRequest({ id: "c", name: "c", type, enabled: true, url: "https://example.com/hook", chatId: "1" } as never, { rule: rule as never, firing: [{ key: IP, count: 3 }], samples: EVENTS, at: new Date(T0) })
    expectClean(payload)
    expect(payload).not.toMatch(/[\u{e0100}-\u{e01ef}]/u)
    expect(payload).toContain(new Date(T0).toISOString())
    const link = /\/events\?q=([\w%-]+)/.exec(payload.replaceAll("\\", ""))![1]
    expect(link).toBe(await token(IP))
  })
})

describe("the list on the settings page", () => {
  it("is edited with masks, and saved with the real values", async () => {
    const view = await own.get<{ lists: Record<string, string[]>; others: object; defaults: boolean }>("/api/config/masking")
    expect(view).toMatchObject({ configured: true, reason: null, defaults: true, others: { env: 1, purge: 1 } })
    const next = [10, 9, 8, 7].join(".")
    const { status, body } = await own.post<typeof view>("/api/config/masking", { ...view.lists, ips: [...view.lists.ips, next] }, "PUT")
    expect(status).toBe(200)
    expect(JSON.stringify(body)).not.toContain(next)
    expect(JSON.parse(own.read("owner-identifiers.json"))).toEqual({ version: 1, ips: [IP6, RANGE, next], hostnames: [HOST.replace("node7.", "")], usernames: [USER] })
    expect(await own.get("/api/config/masking?counts=1")).toMatchObject({ counts: { ips: 3, maskOnlyIps: 0, hostnames: 1, usernames: 1 } })
    own.sent.forEach(expectClean)
  })

  it("keeps the mask-only addresses, and an address among the host names where it is", async () => {
    const lists = { ips: [IP6], maskOnlyIps: [[10, 9, 8, 7].join("."), RANGE], hostnames: [[10, 9, 8, 6].join("."), HOST], usernames: [USER] }
    fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ...lists }))
    const { lists: shown } = await own.get<{ lists: Record<string, string[]> }>("/api/config/masking")
    expect(JSON.stringify(shown)).not.toMatch(/10\.9\.8/)
    expect((await own.post("/api/config/masking", shown, "PUT")).status).toBe(200)
    expect(JSON.parse(own.read("owner-identifiers.json"))).toEqual({ version: 1, ...lists })
    // A page from before the list existed leaves it out. Taking that for an empty one would unmask it.
    const old = Object.fromEntries(Object.entries(shown).filter(([k]) => k !== "maskOnlyIps"))
    expect((await own.post("/api/config/masking", old, "PUT")).status).toBe(400)
    expect(JSON.parse(own.read("owner-identifiers.json"))).toEqual({ version: 1, ...lists })
  })

  it("refuses a bad entry by its position, without the value", async () => {
    const before = own.read("owner-identifiers.json")
    const { status, body } = await own.post<{ error: string }>("/api/config/masking", { ips: [], maskOnlyIps: [], hostnames: ["ok.example.com", "not a host"], usernames: [] }, "PUT")
    expect(status).toBe(400)
    expect(body.error).toContain("hostnames[1]")
    expect(body.error).not.toContain("not a host")
    expect(own.read("owner-identifiers.json")).toBe(before)
  })
})

describe("the URL of a page", () => {
  const page = async (url: string, method = "GET") => {
    vi.stubEnv("DASHBOARD_USER", "u")
    vi.stubEnv("DASHBOARD_PASSWORD", "p")
    const { proxy } = await import("@/proxy")
    return proxy(new NextRequest(`http://localhost${url}`, { method, headers: { authorization: `Basic ${btoa("u:p")}` } }))
  }

  it("is replaced when it has a value", async () => {
    const res = await page(`/sessions?ip=${IP}&range=all&q=${USER}`)
    expect(res.status).toBe(307)
    const to = res.headers.get("location")!
    expectClean(decodeURIComponent(to))
    expect(to).toContain("range=all")
    expect(res.headers.get("content-security-policy")).toBeTruthy()
    // And that is the end of it.
    expect((await page(to.replace("http://localhost", ""))).status).toBe(200)
  })

  it("stays when it has none, and routes are not redirected", async () => {
    expect((await page(`/sessions?ip=${B}`)).status).toBe(200)
    expect((await page(`/api/events?ip=${IP}`)).status).toBe(200)
  })

  it("says nothing without the login", async () => {
    vi.stubEnv("DASHBOARD_USER", "u")
    vi.stubEnv("DASHBOARD_PASSWORD", "p")
    const { proxy } = await import("@/proxy")
    expect(proxy(new NextRequest(`http://localhost/sessions?ip=${PURGED}`)).status).toBe(401)
  })
})
