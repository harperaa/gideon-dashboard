// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"
import type { Own } from "./always-mask-fixture"
import { around, checkAlerts, checkExports, checkLive, checkQuestions, expectClean, FORMS, HOST, LISTS, maskedPages, readClean, startMasked, V4, V6, WAYS_AROUND } from "./mask-checks"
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

const T = Date.now() - 20 * 60_000
const SESSION = "0123456789abcdef"
/** One event per form: it is in all fields. */
const mcp = (Protocol: string, SourceIp: string) => FORMS.map((form, i): GideonEvent => {
  const v = around(form, i)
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
const ONE_EACH = [...EVENTS.slice(0, FORMS.length), OWN]

let own: Own
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})
const read = (url: string) => readClean(own, url)
const count = async (url: string) => (JSON.parse(await read(url)) as { total: number }).total

describe.each(Object.entries(LISTS))("listed under %s", (_, lists) => {
  beforeEach(async () => {
    own = await startMasked(EVENTS, lists)
  })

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
    await checkExports(own, ONE_EACH)
    await checkAlerts(own, EVENTS, { field: "Protocol", op: "eq", value: "MCP" }, ["UserAgent", "RequestURI", "SourceIp", "HostHTTPRequest"])
    await checkLive(own, ONE_EACH)
    await checkQuestions(own, "MCP-0")
  })
})

describe("on a page", () => {
  let pages: ReturnType<typeof maskedPages>
  beforeEach(async () => {
    own = await startMasked(EVENTS, LISTS.maskOnlyIps)
    pages = maskedPages(own, nav)
  })

  it("the details of an event, and what its button copies", async () => {
    const { maskOut } = await import("@/lib/server/always-mask")
    const { items } = JSON.parse(await read("/api/events?range=all&protocol=MCP&limit=100")) as { items: GideonEvent[] }
    expect(items.length).toBeGreaterThan(WAYS_AROUND)
    for (const event of [...items.slice(0, 8), maskOut(OWN) as GideonEvent]) await pages.checkPanel(event, "ClientName")
  })
  it("the session replay", async () => {
    const { items } = JSON.parse(await read(`/api/threads?range=all&view=sessions&ip=${B}`)) as { items: { id: string }[] }
    for (const { id } of items) await pages.checkReplay(id, "/mcp?from=")
  })
  it.each([
    ["/events?range=all", () => import("@/app/events/page"), "New MCP client: "],
    ["/?range=all", () => import("@/app/page"), B],
    ["/sessions?range=all&view=sessions", () => import("@/app/sessions/page"), B],
    [`/sessions?range=all&ip=${B}`, () => import("@/app/sessions/page"), "Web decoy"],
    ["/attack?range=all&tab=ai", () => import("@/app/attack/page"), ""],
  ] as [string, () => Promise<{ default: ComponentType }>, string][])("%s", async (url, load, text) => {
    await pages.show(url, load)
    await pages.waitForText(text)
    await pages.expectWell(url)
  })
  it("the IP panel", async () => {
    const { IpPanel } = await import("@/components/drill/ip-panel")
    await pages.show("/events", async () => ({ default: () => <IpPanel ip={B} /> }))
    await pages.waitForText("agent ")
    await pages.expectWell("ip")
  })
})
