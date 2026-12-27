// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { NextRequest } from "next/server"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { DrillProvider } from "@/components/drill/drill"
import { EventPanel } from "@/components/drill/event-panel"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { eventSummary } from "@/lib/event-sort"
import { translator } from "@/lib/i18n"
import { toLiveEvent } from "@/lib/live"
import { clipText, linkForm, refParts, withRef } from "@/lib/mask-ref"
import { mcpOf, mcpSummary } from "@/lib/mcp"
import { REPLY_SOURCES, replySourceOf } from "@/lib/reply-source"
import { haystackOf } from "@/lib/search"
import type { GideonEvent } from "@/lib/types"
import { assertNoLiveMarkup, ATTR_BREAK, SCRIPT } from "./payloads"
import { A, ev, http, iso, MIN, newestFirst } from "./thread-events"

// What an MCP client says about itself, and where a decoy's reply came from: shown only.

const log = vi.hoisted(() => ({ events: [] as unknown[], derived: new Map<string, unknown>() }))
vi.mock("@/lib/server/events", async (original) => ({
  ...(await original<typeof import("@/lib/server/events")>()),
  derivedFromEvents: log.derived,
  loadEvents: async () => ({ events: log.events, source: "log", file: "x" }),
}))
vi.mock("@/lib/server/geo", async (original) => ({ ...(await original<typeof import("@/lib/server/geo")>()), loadGeo: async () => null }))
const nav = vi.hoisted(() => ({ search: "" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/sessions",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

import { GET as threads } from "@/app/api/threads/route"
import { GET as steps } from "@/app/api/threads/events/route"
import { GET as attacker } from "@/app/api/threads/attacker/route"
import { GET as session } from "@/app/api/insights/session/route"

const ROUTES: Record<string, (req: NextRequest) => Response | Promise<Response>> = {
  "/api/threads": threads, "/api/threads/events": steps, "/api/threads/attacker": attacker, "/api/insights/session": session,
  "/api/config/services": () => Response.json({ services: [] }),
}

const START = Date.now() - 60 * MIN
const web = (n: number, e: Partial<GideonEvent>) =>
  http({ Protocol: "MCP", HTTPMethod: "POST", RequestURI: "/mcp", SessionID: "0123456789abcdef", DateTime: iso(START + n * 1000), ...e })
const client = (n: number, MCP: unknown, e: Partial<GideonEvent> = {}) => web(n, { Msg: "New MCP client", Command: "initialize", MCP, ...e })
const NAMED = { ClientName: "example-client", ClientVersion: "1.2.3", ProtocolVersion: "2025-06-18" }
const LISTED = web(2, { Msg: "MCP tools listed", Command: "tools/list", MCP: { ...NAMED, ToolsListed: true } })
const CLAIM = "This is no proof of an AI."

beforeAll(async () => void (await import("@/app/sessions/page")), 60_000)
beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {}
  log.derived.clear()
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const req = new NextRequest(new URL(String(input), "http://localhost"))
    return ROUTES[req.nextUrl.pathname]?.(req) ?? Response.json({ error: "not found" }, { status: 404 })
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("reading `MCP`", () => {
  it("takes the known fields of the two events, each checked", () => {
    expect(mcpOf(LISTED)).toEqual({ what: "MCP tools listed", name: "example-client", version: "1.2.3", protocol: "2025-06-18", toolsListed: true })
    expect(mcpOf(client(0, { ClientName: 7, ClientVersion: null, ProtocolVersion: ["x"], ToolsListed: "true" })))
      .toEqual({ what: "New MCP client", name: "", version: "", protocol: "", toolsListed: false })
    for (const MCP of [undefined, null, "x", 1, true, [NAMED]]) expect(mcpOf(client(0, MCP))).toBeNull()
    for (const Msg of ["HTTP New request", "New MCP tool invocation", "__proto__", "constructor", ""]) expect(mcpOf({ Msg, MCP: NAMED })).toBeNull()
  })

  it("cuts long text, and never a mask's reference", () => {
    expect(mcpOf(client(0, { ClientName: "é".repeat(5000) }))!.name).toBe("é".repeat(200))
    expect(clipText("😀".repeat(10), 3)).toBe("😀😀😀")
    const mask = withRef("****.com", new Uint8Array(40).fill(7))
    const cut = clipText(`${"a".repeat(9)}${mask}${"b".repeat(50)}`, 10)
    expect(cut).toBe(`${"a".repeat(9)}${mask}`)
    expect(refParts(cut).filter((p) => p.id)).toHaveLength(1)
    expect(linkForm(cut)).toBe(linkForm(`${"a".repeat(9)}${mask}`))
    expect(clipText(`${"a".repeat(10)}${mask}`, 10)).toBe("a".repeat(10))
  })
})

describe("the summary", () => {
  const t = translator("en")
  it("stands in for the request in lists and feeds", () => {
    expect(eventSummary(client(0, NAMED), t)).toBe("New MCP client: example-client 1.2.3")
    expect(eventSummary(client(0, NAMED))).toBe("New MCP client: example-client 1.2.3")
    expect(eventSummary(client(0, NAMED), translator("zh"))).toBe("新的 MCP 客户端: example-client 1.2.3")
    expect(eventSummary(client(0, {}), t)).toBe("New MCP client")
    expect(eventSummary(LISTED, t)).toBe("MCP tools listed")
    expect(mcpSummary(mcpOf(client(0, { ClientVersion: "9" }))!, t)).toBe("New MCP client: 9")
  })
  it("leaves every other request as it was", () => {
    expect(eventSummary(client(0, undefined), t)).toBe("POST /mcp")
    expect(eventSummary(http({ Handler: "mcp", RequestURI: "/mcp" }), t)).toBe("GET /mcp")
    expect(eventSummary(ev({ Command: "id", ReplySource: "model" }), t)).toBe("$ id")
  })
})

it("search finds what the client called itself", () => {
  for (const text of ["example-client", "1.2.3", "2025-06-18"]) expect(haystackOf(client(0, NAMED))).toContain(text)
  expect(haystackOf({ ...client(0, NAMED), Msg: "HTTP New request" })).not.toContain("example-client")
})

it("a live event keeps both fields, and drops values of another type", () => {
  const live = (e: object) => toLiveEvent({ msg: "New Event", event: e })!
  expect(live(client(0, NAMED))).toMatchObject({ event: { MCP: NAMED } })
  expect(live(ev({ ReplySource: "cache" })).event.ReplySource).toBe("cache")
  expect(live(client(0, "x")).event.MCP).toBeUndefined()
  expect(live(ev({ ReplySource: 5 })).event.ReplySource).toBeUndefined()
})

const panel = (event: GideonEvent) => {
  render(<TooltipProvider><DrillProvider><EventPanel event={event} /></DrillProvider></TooltipProvider>)
  return document.body.textContent!
}

describe("the event detail", () => {
  it("shows the client, and that these are its own words", () => {
    const text = panel(LISTED)
    for (const x of ["Client name", "example-client", "Client version", "1.2.3", "Protocol version", "2025-06-18", "Listed the tools", "says about itself", CLAIM]) expect(text).toContain(x)
    expect(text).not.toContain("ClientName")
    cleanup()
    expect(panel(client(0, NAMED))).not.toContain("Listed the tools")
  })
  it("shows hostile values as text", () => {
    const text = panel(client(0, { ClientName: SCRIPT, ClientVersion: ATTR_BREAK, ProtocolVersion: SCRIPT }, { ReplySource: ATTR_BREAK }))
    for (const x of [SCRIPT, ATTR_BREAK]) expect(text).toContain(x)
    assertNoLiveMarkup(document.body)
  })
  it("still shows a `MCP` it can't read", () => {
    const text = panel({ ...client(0, { ClientName: "example-client" }), Msg: "Something new" })
    expect(text).toContain("ClientName")
    expect(text).not.toContain(CLAIM)
  })
  it.each([["static", "Fixed reply"], ["cache", "Cached reply"], ["model", "Model reply"], ["fallback", "Fallback reply"], ["refusal", "Model refused"]])("labels the reply source %s", (ReplySource, label) => {
    const text = panel(ev({ Command: "id", ReplySource }))
    expect(text).toContain("Reply source")
    expect(text).toContain(label)
    expect(text.includes("The visitor saw a believable error instead.")).toBe(ReplySource === "refusal")
  })
  it.each(["later", "__proto__", "constructor", "toString"])("shows the unknown reply source %s as it is", (ReplySource) => {
    expect(panel(ev({ Command: "id", ReplySource }))).toContain(`Reply source${ReplySource}`)
  })
  it("has no section without one", () => {
    expect(panel(ev({ Command: "id" }))).not.toContain("Reply source")
    expect(replySourceOf({ ReplySource: 5 })).toBe("")
    expect(Object.keys(REPLY_SOURCES)).toEqual(["static", "cache", "model", "fallback", "refusal"])
  })
})

async function open(search: string) {
  nav.search = search
  const { default: SessionsPage } = await import("@/app/sessions/page")
  return render(<TooltipProvider><SidebarProvider><SessionsPage /></SidebarProvider></TooltipProvider>)
}

describe("a visit", () => {
  beforeEach(() => {
    log.events = newestFirst([
      http({ SessionID: "0123456789abcdef", DateTime: iso(START), RequestURI: "/docs" }),
      client(1, NAMED),
      LISTED,
      http({ SessionID: "0123456789abcdef", DateTime: iso(START + 3000), RequestURI: "/after" }),
    ])
  })
  it("has each message once in the replay, at its request", async () => {
    await open("range=all&view=sessions")
    const button = await screen.findByTitle("Session replay", {}, { timeout: 5000 })
    await act(async () => void fireEvent.click(button))
    const dialog = await screen.findByRole("dialog")
    await waitFor(() => expect(within(dialog).getAllByRole("listitem")).toHaveLength(4), { timeout: 5000 })
    const items = within(dialog).getAllByRole("listitem").map((li) => li.textContent!)
    ;["GET /docs", "New MCP client: example-client 1.2.3", "MCP tools listed", "GET /after"].forEach((x, i) => expect(items[i]).toContain(x))
    for (const i of [1, 2]) expect(items[i]).toContain("POST /mcp")
    expect(dialog.textContent).not.toMatch(/\$ |initialize|tools\/list/)
  })
  it("has a readable line for each in the attacker's thread", async () => {
    await open(`range=all&ip=${A}`)
    for (const x of ["New MCP client: example-client 1.2.3", "MCP tools listed"]) await waitFor(() => expect(document.body.textContent).toContain(x), { timeout: 5000 })
  })
})
