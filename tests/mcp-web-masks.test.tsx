// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"
import { fakeLive, setup, type Own } from "./always-mask-fixture"
import { assertNoLiveMarkup, ATTR_BREAK, SCRIPT } from "./payloads"
import { A, analysis, B, http, iso } from "./thread-events"

// What an MCP client says about itself is free text. Listed values in it, and in every other
// field of such an event, are in no output, however they are written.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })
const SLOW = { timeout: 30_000 }

const V4 = "192.0.2.10"
const V4_IN_RANGE = "198.51.100.77"
const V6 = "2001:db8:1234:5678::10"
const HOST = "host.example.com"
const LISTS = {
  ips: { ips: [V4, V6, "198.51.100.64/26"], hostnames: [HOST] },
  maskOnlyIps: { maskOnlyIps: [V4, V6, "198.51.100.64/26"], hostnames: [HOST] },
}

const reversed = (ip: string) => ip.split(".").reverse().join(".")
const FORMS: string[] = [
  ...[V4, V4_IN_RANGE].flatMap((ip) => [
    ip, `${ip}:8080`, `http://${ip}:8080/a?b=${ip}`, ip.replaceAll(".", "-"), `ip-${ip.replaceAll(".", "-")}.example.net`, `${reversed(ip)}.in-addr.arpa`,
    ip.replaceAll(".", "%2E"), ip.replaceAll(".", "%2e"), ip.replaceAll(".", "%252E"), ip.replaceAll(".", "%2D"), ip.replaceAll(".", "\\."), ip.replaceAll(".", "[.]"), ip.replaceAll(".", "\\x2e"), ip.replaceAll(".", "\\u002e"),
  ]),
  reversed(V4), reversed(V4).replaceAll(".", "-"),
  V6, V6.toUpperCase(), `[${V6}]:8080`, `http://[${V6}]:8080/a`, V6.replaceAll(":", "%3A"), V6.replaceAll(":", "%3a").toUpperCase(), `${V6}%eth0`,
  HOST, HOST.toUpperCase(), `${HOST}:8080`, `https://www.${HOST}/a`, `user@${HOST}`, HOST.replaceAll(".", "%2E"), HOST.replaceAll(".", "\\."), HOST.replaceAll(".", "[.]"),
]
const AROUND: ((v: string) => string)[] = [(v) => v, (v) => `the client at ${v}, version 1`, (v) => `${SCRIPT}${v}${ATTR_BREAK}`, (v) => `"${v}"`]

/** All spellings of a separator become the plain one. JSON doubles a backslash. */
const plain = (text: string) =>
  text.toLowerCase().replace(/%(?:25)*2e|\\+x2e|\\+u002e|\\+\.|\[\.\]/g, ".").replace(/%(?:25)*2d/g, "-").replace(/%(?:25)*3a/g, ":")
const NEEDLES = [V4, V4_IN_RANGE].flatMap((ip) => [ip, reversed(ip)]).flatMap((ip) => [ip, ip.replaceAll(".", "-")]).concat("2001:db8:1234", "host.example", "host-example")
function expectClean(text: string, where: string) {
  const s = plain(text)
  for (const n of NEEDLES) {
    const i = s.indexOf(n)
    if (i >= 0) throw new Error(`${where}: ${n} is in …${s.slice(Math.max(0, i - 80), i + 60)}…`)
  }
}

const T = Date.now() - 20 * 60_000
const SESSION = "0123456789abcdef"
/** One event per form: it is in all fields. */
const mcp = (Protocol: string, SourceIp: string) => FORMS.map((form, i): GideonEvent => {
  const v = AROUND[i % AROUND.length](form)
  return {
    ...http({
      ID: `${Protocol}-${i}`, SessionID: `${SESSION}${Protocol}`, DateTime: iso(T + i * 1000), Protocol, SourceIp, RemoteAddr: `${V4}:40000`, Msg: i % 2 ? "MCP tools listed" : "New MCP client",
      HTTPMethod: "POST", RequestURI: `/mcp?from=${v}`, HostHTTPRequest: v, UserAgent: `agent ${v}`, Headers: `[Key: X-From, values: ${v}],`, HeadersMap: { Host: [v], "X-Forwarded-For": [form, v], [`X-${form}`]: ["1"] },
      Body: JSON.stringify({ method: "initialize", params: { clientInfo: { name: v } } }), Command: i % 5 ? "initialize" : `initialize ${v}`, CommandOutput: `{"serverInfo":"${v}"}`,
    }),
    MCP: { ClientName: v, ClientVersion: `1.0 ${v}`, ProtocolVersion: v, ToolsListed: i % 2 === 1, Later: [v, { deep: v }] },
    ReplySource: v,
  } as GideonEvent
})
const OWN = { ...mcp("MCP", V4)[0], ID: "own-1", SessionID: "fedcba9876543210" }
const EVENTS = [
  ...mcp("MCP", B), ...mcp("HTTP", A), OWN,
  analysis({ ID: "MCP-0", SessionID: `${SESSION}MCP`, SourceIp: B, Protocol: "HTTP", Description: "Web decoy", DateTime: iso(T + 90_000), Analysis: { Status: "ok", Summary: `The client called itself ${FORMS.join(" and ")}.`, Risk: "high", IOCs: [V4, HOST, V6], RelatedIDs: ["MCP-1"] } }),
]

let own: Own
let running = 0
async function start(lists: object) {
  own = await setup({ events: EVENTS, env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ...lists }))
  fs.writeFileSync(path.join(own.dir, "alert-history.json"), JSON.stringify([{ id: "h1", ruleId: "r1", ruleName: `From ${HOST}`, severity: "warning", at: iso(T), firedAt: iso(T), groups: FORMS.map((key) => ({ key, count: 1 })), deliveries: [] }]))
}
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})
const read = async (url: string) => {
  const res = await own.call(url)
  expect(res.status, url).toBe(200)
  const text = await res.text()
  expectClean(text, url)
  return text
}
const count = async (url: string) => (JSON.parse(await read(url)) as { total: number }).total

describe.each(Object.entries(LISTS))("listed under %s", (_, lists) => {
  beforeEach(() => start(lists))

  it("in no answer of a route", async () => {
    // The check itself sees every form.
    for (const f of FORMS) expect(() => expectClean(JSON.stringify({ f }), f), f).toThrow()
    const { inferredId } = await import("@/lib/threads/types")
    const id = encodeURIComponent(inferredId({ ID: "MCP-0", DateTime: "" }, B))
    for (const url of [
      "/api/events?range=all&withStats=1", "/api/events?range=all&protocol=MCP", "/api/events?range=all&sort=details&dir=asc", "/api/events?range=all&session=MCP-3", "/api/stats?range=all", "/api/stats?range=24h",
      "/api/threads?range=all", "/api/threads?range=all&view=sessions", "/api/threads?range=all&protocol=MCP", `/api/threads/attacker?range=all&ip=${B}`, `/api/threads/events?range=all&ip=${B}`, `/api/threads/related?range=all&ip=${B}`,
      "/api/threads/techniques?range=all", "/api/threads/drivers?range=all", "/api/threads/automation?range=all", `/api/insights/ip?ip=${B}`, `/api/insights/ip?ip=${V4}`, `/api/insights/session?id=${id}`, "/api/insights/context?session=MCP-0",
      "/api/analyses?range=all", "/api/artifacts?range=all", "/api/alerts/history", "/api/config/services/activity",
    ]) await read(url)
    // By the value and by its reference the same is found.
    const { maskOut } = await import("@/lib/server/always-mask")
    for (const v of [V4, HOST, V6]) {
      const ref = linkForm(maskOut(v))
      expect(ref).not.toBe(v)
      for (const url of ["/api/events?range=all&q=", "/api/threads?range=all&q=", "/api/threads?range=all&view=sessions&q="]) {
        const n = await count(url + encodeURIComponent(v))
        expect(n, url).toBeGreaterThan(0)
        expect(await count(url + encodeURIComponent(ref)), url).toBe(n)
      }
    }
    expect(await count(`/api/events?range=all&ip=${encodeURIComponent(linkForm(maskOut(V4)))}`)).toBe(1)
    for (const key of ["ua", "uri", "command"] as const) {
      const { items } = JSON.parse(await read("/api/events?range=all&session=MCP-0")) as { items: GideonEvent[] }
      const e = items.find((x) => x.Protocol === "MCP")!
      const value = { ua: e.UserAgent, uri: e.RequestURI, command: e.Command }[key]
      expect(await count(`/api/events?range=all&session=MCP-0&${key}=${encodeURIComponent(linkForm(value))}`), key).toBe(1)
    }
  })

  it("in no export, message, live event or question", async () => {
    const { maskOut } = await import("@/lib/server/always-mask")
    const { eventItem, valueItem } = await import("@/lib/notebook/items")
    for (const e of [...EVENTS.slice(0, FORMS.length), OWN]) {
      const shown = maskOut(e) as GideonEvent
      for (const item of [eventItem(shown), valueItem("client", shown.UserAgent), valueItem("path", shown.RequestURI)]) expectClean(JSON.stringify((await own.post("/api/notebook", { op: "addItem", title: "Case", item })).body), "notebook")
    }
    const { items } = JSON.parse(await read("/api/notebook")) as { items?: unknown[] }
    void items
    for (const format of ["md", "json"]) for (const raw of ["", "&raw=1"]) await read(`/api/notebook/export?format=${format}${raw}`)

    const { buildRequest } = await import("@/lib/server/alerts/notify")
    const { evaluateRule, sampleEvents } = await import("@/lib/server/alerts/evaluate")
    for (const field of ["UserAgent", "RequestURI", "SourceIp", "HostHTTPRequest"]) {
      const rule = { id: "r", name: `From ${HOST}`, enabled: true, severity: "info", conditions: [{ field: "Protocol", op: "eq", value: "MCP" }], window: "1h", thresholdOp: "gte", threshold: 1, groupBy: field, intervalSeconds: 60, cooldownMinutes: 1, channels: [] }
      const { firing } = await evaluateRule(rule as never)
      expect(firing.length).toBeGreaterThan(0)
      const samples = [...(await sampleEvents(rule as never, firing, 5)), ...EVENTS]
      for (const type of ["webhook", "slack", "discord", "telegram", "feishu", "dingtalk", "wecom"]) {
        expectClean(buildRequest({ id: "c", name: "c", type, enabled: true, url: "https://example.com/hook", chatId: "1" } as never, { rule: rule as never, firing, samples, at: new Date() }).payload, type)
      }
      expectClean(JSON.stringify((await own.post("/api/alerts/test-rule", rule)).body), "test-rule")
    }

    vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113")
    vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
    for (const e of [...EVENTS.slice(0, FORMS.length), OWN]) {
      const upstream = fakeLive(e)
      const stop = new AbortController()
      const reader = (await own.call("/api/live", { signal: stop.signal })).body!.getReader()
      let text = ""
      while (!text.includes("event: event")) text += new TextDecoder().decode((await reader.read()).value)
      stop.abort()
      upstream.stop()
      expectClean(text, "live")
    }

    // The analyst gets the question and an ID, and nothing of an event. Its answer is masked.
    const asked: string[] = []
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      asked.push(String(init?.body ?? ""))
      return Response.json({ answer: `It was ${FORMS.join(" and ")}.`, provider: "p", model: "m" })
    })
    for (const [url, body] of [["/api/analyst/ask", { question: "Who was this?", sessionId: "MCP-0" }], ["/api/docs/ask", { question: "What is an MCP client?" }]] as const) {
      const { status, body: answer } = await own.post(url, body)
      expect(status, url).toBe(200)
      expectClean(JSON.stringify(answer), url)
    }
    expect(asked).toHaveLength(2)
    for (const text of asked) expectClean(text, "question")
  })
})

describe("on a page", () => {
  let copied: string[]
  beforeEach(async () => {
    await start(LISTS.maskOnlyIps)
    copied = []
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      running++
      try {
        return await own.call(String(url), init)
      } finally {
        running--
      }
    })
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => void copied.push(s) } })
  })
  async function show(url: string, load: () => Promise<{ default: ComponentType }>) {
    window.history.replaceState(null, "", url)
    nav.path = url.split("?")[0]
    const { SidebarProvider } = await import("@/components/ui/sidebar")
    const { TooltipProvider } = await import("@/components/ui/tooltip")
    const { DrillProvider } = await import("@/components/drill/drill")
    const { default: Page } = await load()
    return render(<TooltipProvider><SidebarProvider><DrillProvider><Page /></DrillProvider></SidebarProvider></TooltipProvider>)
  }
  const expectWell = async (where: string) => {
    await waitFor(() => expect(running).toBe(0), SLOW)
    expectClean(document.documentElement.outerHTML, where)
    expectClean(document.body.textContent ?? "", `${where}, text`)
    assertNoLiveMarkup(document.body)
  }

  it("the details of an event, and what its button copies", async () => {
    const { EventPanel } = await import("@/components/drill/event-panel")
    const { maskOut } = await import("@/lib/server/always-mask")
    const { items } = JSON.parse(await read("/api/events?range=all&protocol=MCP&limit=100")) as { items: GideonEvent[] }
    expect(items.length).toBeGreaterThan(AROUND.length)
    for (const event of [...items.slice(0, 8), maskOut(OWN) as GideonEvent]) {
      await show("/events", async () => ({ default: () => <EventPanel event={event} /> }))
      fireEvent.click(await screen.findByText("Copy JSON"))
      await waitFor(() => expect(copied.length).toBeGreaterThan(0), SLOW)
      await expectWell("event")
      expect(copied.join()).toContain("ClientName")
      expectClean(copied.join(), "clipboard")
      copied.length = 0
      cleanup()
    }
  })
  it("the session replay", async () => {
    const { SessionPanel } = await import("@/components/drill/session-panel")
    const { items } = JSON.parse(await read(`/api/threads?range=all&view=sessions&ip=${B}`)) as { items: { id: string }[] }
    for (const { id } of items) {
      await show("/sessions", async () => ({ default: () => <SessionPanel id={id} /> }))
      await waitFor(() => expect(document.body.textContent).toContain("/mcp?from="), SLOW)
      await expectWell("replay")
      cleanup()
    }
  })
  it.each([
    ["/events?range=all", () => import("@/app/events/page"), "New MCP client: "],
    ["/?range=all", () => import("@/app/page"), B],
    ["/sessions?range=all&view=sessions", () => import("@/app/sessions/page"), B],
    [`/sessions?range=all&ip=${B}`, () => import("@/app/sessions/page"), "Web decoy"],
    ["/attack?range=all&tab=ai", () => import("@/app/attack/page"), ""],
  ] as [string, () => Promise<{ default: ComponentType }>, string][])("%s", async (url, load, text) => {
    await show(url, load)
    await waitFor(() => expect(document.body.textContent).toContain(text), SLOW)
    await expectWell(url)
  })
  it("the IP panel", async () => {
    const { IpPanel } = await import("@/components/drill/ip-panel")
    await show("/events", async () => ({ default: () => <IpPanel ip={B} /> }))
    await waitFor(() => expect(document.body.textContent).toContain("agent "), SLOW)
    await expectWell("ip")
  })
})
