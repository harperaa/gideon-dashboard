// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { baitTemplateOf } from "@/lib/bait/types"
import { CANARY_TYPE_LABELS } from "@/lib/canary"
import { eventSummary } from "@/lib/event-sort"
import { addLiveTotals, toLiveEvent } from "@/lib/live"
import { plainMasks } from "@/lib/mask-ref"
import { buildMatcher } from "@/lib/purge/core"
import type { GideonEvent, Stats } from "@/lib/types"
import { fakeLive, setup, type Own } from "./always-mask-fixture"
import { assertNoLiveMarkup, SCRIPT } from "./payloads"
import { A, analysis, B, canary, ev, http, iso } from "./thread-events"

// What a newer gideon can send: codes, places and fields the dashboard doesn't know. They are
// text or left out, never break an answer or a page, and are masked like everything else.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const SLOW = { timeout: 20_000 }

const V4 = "192.0.2.10"
const HOST = "host.example.com"
const T = Date.now() - 20 * 60_000
const at = (s: number) => iso(T + s * 1000)

// ---- The events ----

const PROBES = ["/llms.txt", "/llms-full.txt", "/AGENTS.md", "/.well-known/ai-plugin.json", "/.well-known/mcp.json", "/mcp.json", "/.mcp.json", "/openapi.json", "/swagger.json"]
const probes = PROBES.map((RequestURI, i) => http({ ID: `probe-${i}`, DateTime: at(i), SourceIp: B, RequestURI }))
const planted = canary({ ID: "probe-0", DateTime: at(20), SourceIp: B, Severity: "high", Canary: { CanaryID: "bait-aws-backup-0a1b2c3d4e", Type: "bait", Label: "aws backup", PlacedIn: [{ Service: "bait", Location: "env" }], Where: "http_header", FirstHit: true, HitCount: 1 } })

/** Fields nobody knows yet, with listed values in them. */
const EXTRA = JSON.parse(`{
  "NewText": "from ${V4}", "NewNumber": 7, "NewList": [1, null, "${HOST}", ["x"]], "NewNull": null, "NewFlag": false,
  "NewObject": { "Deep": { "Deeper": [{ "Address": "${V4}:22" }] }, "constructor": "c", "__proto__": { "polluted": "${HOST}" } },
  "NewHtml": ${JSON.stringify(SCRIPT)}, "constructor": "own", "__proto__": { "polluted": true }, "toString": 5
}`) as object
const with_ = (e: GideonEvent): GideonEvent => {
  const out = { ...e, NewLong: "long ".repeat(4000) }
  // Kept as own fields, as JSON.parse does it, "__proto__" as well.
  for (const [k, value] of Object.entries(EXTRA)) Object.defineProperty(out, k, { value, enumerable: true, configurable: true, writable: true })
  return out
}
const CODES = ["constructor", "__proto__", "toString", SCRIPT, "brand_new_code"]
const odd = [
  with_(ev({ ID: "odd", DateTime: at(30), Status: "Start", User: "root" })),
  with_(ev({ ID: "odd", DateTime: at(31), Command: "id" })),
  ...CODES.map((c, i) => with_(canary({ ID: "odd", DateTime: at(32 + i), Canary: { CanaryID: "x", Type: c, Label: c, Where: c, Action: c, PlacedIn: [{ Service: c, Location: c }, null, 5], New: { a: V4 } } }))),
  canary({ ID: "odd", DateTime: at(38), Canary: { CanaryID: "y", Type: "prompt_bait", Where: "a_new_place", Action: "a_new_action", PlacedIn: "nowhere" } }),
  with_(analysis({ ID: "odd", DateTime: at(39), Analysis: { Status: "ok", Summary: "s", Automation: { Driver: "script", Confidence: 0.6, Reasons: CODES, New: [V4] }, NewPart: { x: HOST } } })),
]

const GATES: [string, unknown][] = [
  ["all fields", { Step: "correct", Action: "script_console", Family: "count", CorrectInRow: 2, FamiliesInRow: 1, ResponseMs: 900, Fast: true, Proof: "strong" }],
  ["only a step", { Step: "shown" }],
  ["unknown values", { Step: "__proto__", Proof: "constructor", Family: SCRIPT, ResponseMs: "soon", From: `${HOST} ${V4}` }],
  ["no object", null],
]
const gates = GATES.map(([, Gate], i) => ({ ...http({ ID: "probe-1", DateTime: at(50 + i), SourceIp: B, RequestURI: "/llms-full.txt", Msg: "Reasoning gate" }), Gate }) as GideonEvent)

// What an MCP client says about itself is free text, on an MCP decoy and on a web decoy.
const MCP = { ClientName: `${SCRIPT} ${HOST}`, ClientVersion: `1.0 ${V4} ${SCRIPT}`, ProtocolVersion: `${SCRIPT} ${V4} ${HOST}` }
const onWeb = { SourceIp: B, HTTPMethod: "POST", RequestURI: `/mcp?from=${HOST}&ip=${V4}&x=${SCRIPT}`, HostHTTPRequest: `${HOST}:8080 ${V4} ${SCRIPT}`, UserAgent: "example-client/1.0" }
const MCP_EVENTS: [string, GideonEvent][] = [
  ["a new MCP client on a web decoy", { ...http({ ID: "mcp-web", DateTime: at(60), ...onWeb, Msg: "New MCP client" }), MCP } as GideonEvent],
  ["listed MCP tools on a web decoy", { ...http({ ID: "mcp-web", DateTime: at(61), ...onWeb, Msg: "MCP tools listed" }), MCP: { ...MCP, ToolsListed: true } } as GideonEvent],
  ["a new MCP client", { ...ev({ ID: "mcp", DateTime: at(62), Protocol: "MCP", Status: "Stateless", SourceIp: B, Msg: "New MCP client" }), MCP } as GideonEvent],
  ["listed MCP tools", { ...ev({ ID: "mcp", DateTime: at(63), Protocol: "MCP", Status: "Stateless", SourceIp: B, Msg: "MCP tools listed" }), MCP: { ...MCP, ToolsListed: true } } as GideonEvent],
]
const mcp = MCP_EVENTS.map(([, e]) => e)

const HANDLERS =["agent-bait-shell", "agent-bait-shell-notes"]
const COMMANDS = ["whoami", "id", "pwd", "hostname", "ls", "ls -l", "ls -la", "ls -al", "cat README.md", "cat deploy-notes.txt", "cat /etc/passwd"]
const GAPS = [4, 31, 9, 72, 15, 3, 48]
const shell = COMMANDS.map((Command, i) => ev({ ID: "shell", DateTime: at(100 + GAPS.slice(0, i % 7).reduce((a, b) => a + b, 0) + Math.floor(i / 7) * 200), Command, Handler: HANDLERS[i % 2] }))

const TRAFFIC = [...probes, odd[0], odd[1], ...mcp, ...shell]
const ALL = [...probes, planted, ...odd, ...gates, ...mcp, ...shell]

// ---- The dashboard on top of them ----

let own: Own
let failed: string[]
let running = 0
async function start(events: GideonEvent[]) {
  own = await setup({ events })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, maskOnlyIps: [V4], hostnames: [HOST] }))
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    running++
    try {
      const res = await own.call(String(url), init)
      if (res.status >= 500 && res.status !== 503) failed.push(`${url}: ${res.status}`)
      return res
    } finally {
      running--
    }
  })
}
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
  failed = []
  await start(ALL)
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})
const expectClean = (text: string) => {
  for (const v of [V4, "192-0-2-10", HOST, "host.example"]) expect(text).not.toContain(v)
}
async function show(url: string, load: () => Promise<{ default: ComponentType }>) {
  window.history.replaceState(null, "", url)
  nav.path = url.split("?")[0]
  const { SidebarProvider } = await import("@/components/ui/sidebar")
  const { TooltipProvider } = await import("@/components/ui/tooltip")
  const { DrillProvider } = await import("@/components/drill/drill")
  const { default: Page } = await load()
  return render(<TooltipProvider><SidebarProvider><DrillProvider><Page /></DrillProvider></SidebarProvider></TooltipProvider>)
}
const body = () => document.body.textContent ?? ""
/** What the live feed sends to the browser for `event`. */
async function liveText(event: GideonEvent) {
  vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113")
  vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
  const upstream = fakeLive(event)
  const stop = new AbortController()
  const reader = (await own.call("/api/live", { signal: stop.signal })).body!.getReader()
  let text = ""
  while (!text.includes("event: event")) text += new TextDecoder().decode((await reader.read()).value)
  stop.abort()
  upstream.stop()
  return text
}

describe("routes", () => {
  it.each([
    "/api/events?range=all&withStats=1", "/api/stats?range=all", "/api/threads?range=all", "/api/threads?range=all&view=sessions", "/api/threads/automation?range=all", "/api/threads/drivers?range=all",
    "/api/threads/techniques?range=all", `/api/threads/attacker?range=all&ip=${A}`, `/api/threads/events?range=all&ip=${A}`, `/api/threads/events?range=all&ip=${B}`, "/api/analyses?range=all", "/api/artifacts?range=all",
    `/api/insights/ip?ip=${B}`, "/api/insights/session?id=odd", "/api/insights/context?session=probe-1", "/api/events?range=all&q=constructor", "/api/events?range=all&q=__proto__", "/api/events?range=all&sort=details&dir=asc",
  ])("%s answers, with masks", async (url) => {
    const res = await own.call(url)
    expect(res.status).toBe(200)
    expectClean(await res.text())
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })

  it("keep unknown fields as they are, but for the masks", async () => {
    const { items } = await own.get<{ items: Record<string, unknown>[] }>("/api/events?range=all&q=root")
    const shown = JSON.parse(plainMasks(JSON.stringify(items[0]))) as Record<string, unknown>
    expect(shown).toMatchObject({ NewText: "from ***.***.***.10", NewNumber: 7, NewList: [1, null, "****.com", ["x"]], NewHtml: SCRIPT })
    expect(shown.NewObject).toMatchObject({ Deep: { Deeper: [{ Address: "***.***.***.10:22" }] } })
  })
})

describe("a reasoning gate", () => {
  it("counts as no request, session or visit", async () => {
    const read = async () => {
      // Every start gives a mask another reference.
      const { totals, topIps, topUris, services } = JSON.parse(plainMasks(JSON.stringify(await own.get<Stats>("/api/stats?range=all")))) as Stats
      const { items } = await own.get<{ items: { id: string; events: number }[] }>("/api/threads?range=all&view=sessions")
      return { totals, topIps, topUris, services, sessions: items.map((s) => [s.id, s.events]) }
    }
    const withGates = await read()
    own.cleanup()
    await start(ALL.filter((e) => !gates.includes(e)))
    expect(withGates).toEqual(await read())
    expect(withGates.totals.events).toBe(TRAFFIC.length)
  })
  it("is an event in the list, the search and the live feed, masked", async () => {
    for (const q of ["Reasoning gate", "probe-1"]) {
      const { items } = await own.get<{ items: GideonEvent[] }>(`/api/events?range=all&q=${encodeURIComponent(q)}`)
      expect(items.filter((e) => e.Msg === "Reasoning gate")).toHaveLength(gates.length)
    }
    // What can't be read is only named.
    expect(gates.map((g) => eventSummary(g))).toEqual(["correct · script_console · count · strong", "shown", `__proto__ · ${SCRIPT}`, "Reasoning gate"])
    for (const g of gates) {
      const live = toLiveEvent(JSON.parse(JSON.stringify({ msg: "New Event", event: g })))!
      expect(live.event.Msg).toBe("Reasoning gate")
      expect(addLiveTotals({ events: 3 }, live.event)).toEqual({ events: 3 })
    }
    const text = await liveText(gates[2])
    expectClean(text)
    expect(plainMasks(text)).toContain("****.com ***.***.***.10")
  })
  it("can be alerted on, and goes with a purge of its source address", async () => {
    const { evaluateRule } = await import("@/lib/server/alerts/evaluate")
    const rule = { id: "r", name: "r", enabled: true, severity: "info", conditions: [{ field: "Msg", op: "eq", value: "Reasoning gate" }], window: "1h", thresholdOp: "gte", threshold: 1, groupBy: "SourceIp", intervalSeconds: 60, cooldownMinutes: 1, channels: [] }
    expect((await evaluateRule(rule as never)).firing).toEqual([{ key: B, count: gates.length }])
    const m = buildMatcher({ ips: [B], usernames: [], userAgents: [], strings: [] } as Parameters<typeof buildMatcher>[0])
    for (const g of gates) expect(m.match(g as unknown as Record<string, unknown>)).toEqual(["ips"])
    // Only with the address in it: the ID alone selects nothing.
    expect(m.match({ ...gates[0], SourceIp: "", RemoteAddr: "" })).toEqual([])
  })
  it("is exported from an investigation", async () => {
    const { eventItem } = await import("@/lib/notebook/items")
    expect((await own.post("/api/notebook", { op: "addItem", title: "Case", item: eventItem(gates[2]) })).status).toBe(200)
    for (const format of ["md", "json"]) expect(await (await own.call(`/api/notebook/export?format=${format}`)).text()).toContain("probe-1")
  })
})

describe("MCP client events", () => {
  it.each(MCP_EVENTS)("%s: found, live and exported with masks", async (_, event) => {
    const { items } = await own.get<{ items: (GideonEvent & { MCP?: typeof MCP })[] }>(`/api/events?range=all&q=${encodeURIComponent(event.Msg)}`)
    expect(items).toHaveLength(2)
    expectClean(JSON.stringify(items))
    for (const e of items) expect(plainMasks(e.MCP!.ClientName)).toBe(`${SCRIPT} ****.com`)
    const live = await liveText(event)
    expectClean(live)
    expect(plainMasks(live)).toContain("1.0 ***.***.***.10")
    expect(toLiveEvent({ msg: "New Event", event })!.event.Msg).toBe(event.Msg)

    const { eventItem } = await import("@/lib/notebook/items")
    expect((await own.post("/api/notebook", { op: "addItem", title: "Case", item: eventItem(event) })).status).toBe(200)
    for (const format of ["md", "json"]) {
      const text = await (await own.call(`/api/notebook/export?format=${format}`)).text()
      expect(text).toContain(event.ID)
      expectClean(text)
      // In Markdown it is only ever inside a code span.
      if (format === "md") expect(text.replace(/`[^`\n]*`/g, "")).not.toContain("<")
    }
  })
})

describe("ordinary events", () => {
  it("are requests for what AI clients look for", async () => {
    const { items } = await own.get<{ items: GideonEvent[] }>("/api/events?range=all&protocol=HTTP")
    expect(items.filter((e) => e.Msg === "HTTP New request").map((e) => e.RequestURI).sort()).toEqual([...PROBES].sort())
    for (const e of probes) expect([baitTemplateOf(e), eventSummary(e)]).toEqual(["", `GET ${e.RequestURI}`])
    const { topUris } = await own.get<Stats>("/api/stats?range=all")
    expect(topUris.map((u) => u.key).filter((u) => !u.startsWith("/mcp?")).sort()).toEqual([...PROBES].sort())
  })
  it("are commands answered by a handler with bait in its name", async () => {
    for (const e of shell) expect([baitTemplateOf(e), eventSummary(e)]).toEqual(["", `$ ${e.Command}`])
    const { baitReads, topCommands } = await own.get<Stats>("/api/stats?range=all")
    expect(baitReads).toEqual([])
    // The ten most frequent.
    expect(topCommands).toHaveLength(10)
    for (const c of topCommands) expect(COMMANDS).toContain(c.key)
    const { items } = await own.get<{ items: { id: string; commands: number; canaries: number; baitReads: number; driver: { id: string } }[] }>("/api/threads?range=all&view=sessions")
    expect(items.find((s) => s.id === "shell")).toMatchObject({ commands: COMMANDS.length, canaries: 0, baitReads: 0, driver: { id: "unknown" } })
    expect((await own.get<{ total: number }>("/api/threads/automation?range=all")).total).toBe(0)
  })
  it("have a label for every type of canary gideon makes", () => {
    expect(Object.keys(CANARY_TYPE_LABELS).sort()).toEqual(["api_key", "bait", "credential", "prompt_bait", "url"])
  })
})

describe("pages", () => {
  const expectWell = async () => {
    // Its data goes away after the test, so no request may still be running then.
    await waitFor(() => expect(running).toBe(0), SLOW)
    expect(failed).toEqual([])
    expectClean(document.documentElement.outerHTML)
    assertNoLiveMarkup(document.body)
  }
  it("Events, and an event with unknown fields", async () => {
    await show("/events?range=all", () => import("@/app/events/page"))
    for (const text of ["Reasoning gate", "GET /llms.txt", "$ cat README.md", "aws backup"]) await waitFor(() => expect(body()).toContain(text), SLOW)
    await expectWell()
  })
  it.each([["unknown fields", odd[1], ["NewText", "NewObject", "from ***.***.***.10", SCRIPT]], ["unknown codes", odd[3], ["__proto__", "Canary"]], ["a gate", gates[2], ["Reasoning gate", "Step__proto__", `Kind of puzzle${SCRIPT}`]], ["a gate that can't be read", gates[3], ["Reasoning gate"]], ["an MCP client", mcp[0], ["New MCP client", "Client name", SCRIPT]], ["listed MCP tools", mcp[1], ["MCP tools listed", "Listed the tools", SCRIPT]],["a secret from a bait file", planted, ["Secret in a bait file"]]] as const)("the details of an event with %s", async (_, event, texts) => {
    const { EventPanel } = await import("@/components/drill/event-panel")
    const { maskOut } = await import("@/lib/server/always-mask")
    const shown = maskOut(event) as GideonEvent
    await show("/events", async () => ({ default: () => <EventPanel event={shown} /> }))
    for (const text of texts) await waitFor(() => expect(plainMasks(body())).toContain(text), SLOW)
    await expectWell()
  })
  it("Sessions, and one attacker", async () => {
    await show("/sessions?range=all&view=sessions", () => import("@/app/sessions/page"))
    await waitFor(() => expect(body()).toContain(A), SLOW)
    await expectWell()
    cleanup()
    await show(`/sessions?range=all&ip=${A}`, () => import("@/app/sessions/page"))
    await waitFor(() => expect(document.querySelector("h2")?.textContent).toContain(A), SLOW)
    await expectWell()
  })
  it("Overview, and AI-driven attackers", async () => {
    await show("/?range=all", () => import("@/app/page"))
    await waitFor(() => expect(body()).toContain("/llms.txt"), SLOW)
    await expectWell()
    cleanup()
    await show("/attack?range=all&tab=ai", () => import("@/app/attack/page"))
    await waitFor(() => expect(screen.getByRole("note")).toBeTruthy(), SLOW)
    fireEvent.click(document.body)
    await expectWell()
  })
})
