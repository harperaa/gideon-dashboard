// @vitest-environment jsdom
import { NextRequest } from "next/server"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { levelOf } from "@/components/attack-matrix"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { AutomatedSessions, SessionRow } from "@/lib/threads/types"
import { SCRIPT, assertNoLiveMarkup } from "./payloads"
import { A, analysis, B, C, canary, ev, iso, MIN, newestFirst } from "./thread-events"

// The ATT&CK page, on the real API routes over events given here.
const log = vi.hoisted(() => ({ events: [] as unknown[], derived: new Map<string, unknown>(), loki: "" }))
vi.mock("@/lib/server/events", async (original) => ({
  ...(await original<typeof import("@/lib/server/events")>()),
  derivedFromEvents: log.derived,
  loadEvents: async () => ({ events: log.events, source: "log", file: "x" }),
}))
vi.mock("@/lib/server/geo", async (original) => ({ ...(await original<typeof import("@/lib/server/geo")>()), loadGeo: async () => null }))
vi.mock("@/lib/server/loki", async (original) => ({ ...(await original<typeof import("@/lib/server/loki")>()), get LOKI_URL() { return log.loki } }))

const nav = vi.hoisted(() => ({ search: "", went: [] as string[] }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/attack",
  useRouter: () => ({ push: (u: string) => nav.went.push(u), replace: (u: string) => nav.went.push(u), refresh: () => {}, prefetch: () => {} }),
}))

import { GET as list } from "@/app/api/threads/route"
import { GET as automation } from "@/app/api/threads/automation/route"
import { GET as facets } from "@/app/api/threads/techniques/route"

const ROUTES: Record<string, (req: NextRequest) => Promise<Response>> = { "/api/threads": list, "/api/threads/techniques": facets, "/api/threads/automation": automation }
const get = async (url: string) => {
  const req = new NextRequest(new URL(url, "http://localhost"))
  return (await ROUTES[req.nextUrl.pathname]?.(req)) ?? Response.json({ error: "not found" }, { status: 404 })
}

const NOW = Date.now()
const at = (m: number) => iso(NOW - m * MIN)
const analysed = (ID: string, Techniques: string[], SourceIp = A) => [
  ev({ ID, SourceIp, DateTime: at(50), Command: "id" }),
  analysis({ ID, SourceIp, DateTime: at(40), Analysis: { Status: "ok", Summary: "s", Risk: "low", Techniques } }),
]
const AGENT = Array.from({ length: 8 }, (_, i) =>
  ev({ ID: "agent", SourceIp: C, DateTime: iso(NOW - 20 * MIN + i * 6000), Command: i === 3 ? `# Now let me look at the ${SCRIPT} files here` : 'ls -la 2>/dev/null | head -20; echo "---"' }))

beforeAll(async () => void (await import("@/app/attack/page")), 60_000)
beforeEach(() => {
  localStorage.setItem("lang", "en")
  log.derived.clear()
  log.loki = ""
  nav.went = []
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => get(String(input))))
  log.events = newestFirst([...analysed("s1", ["T1078", "T1105"]), ...analysed("s2", ["T1105", "T1562.001", "T9999"], B), ...analysed("s3", ["AML.T0051"], B), ...AGENT])
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function open(search: string) {
  nav.search = search
  const { default: AttackPage } = await import("@/app/attack/page")
  render(<TooltipProvider><SidebarProvider><AttackPage /></SidebarProvider></TooltipProvider>)
}

describe("the heatmap", () => {
  it("has a column per tactic, with a technique in each of its own, and links to exactly those sessions", async () => {
    await open("range=all")
    const matrix = within(await screen.findByRole("region", { name: "MITRE ATT&CK Enterprise" }))
    expect(matrix.getAllByRole("heading")).toHaveLength(15)
    expect(matrix.getAllByRole("button", { name: /^T1078 Valid Accounts$/ }).length).toBeGreaterThan(1)
    const links = matrix.getAllByRole<HTMLAnchorElement>("link", { name: /session\(s\)$/ })
    expect(links.length).toBeGreaterThan(3)
    for (const a of links) {
      const url = new URL(a.href)
      expect(url.pathname).toBe("/sessions")
      expect(Object.keys(Object.fromEntries(url.searchParams)).sort()).toEqual(["range", "tactic", "technique", "view"])
      const { items } = (await (await get(`/api/threads${url.search}`)).json()) as { items: SessionRow[] }
      expect(items).toHaveLength(Number(a.textContent))
    }
    expect(screen.getByText(/^3 of 4 session\(s\) have an analysis/)).toBeTruthy()
    expect(document.querySelectorAll("a[href^='http']:not([href^='http://localhost'])")).toHaveLength(0)
  })
  it("lists IDs that aren't in the bundled version apart", async () => {
    await open("range=all")
    const heading = await screen.findByRole("heading", { name: "IDs not in the bundled version" })
    expect(heading.parentElement!.textContent).toContain("T9999 (not in bundled ATT&CK v20.2)")
    expect(heading.parentElement!.textContent).not.toContain("T1562")
  })
  it("has a revoked ID in the cell of the technique that replaced it", async () => {
    await open("range=all")
    const matrix = within(await screen.findByRole("region", { name: "MITRE ATT&CK Enterprise" }))
    const cell = matrix.getAllByRole("button", { name: "T1685 Disable or Modify Tools" })[0].closest("li")!
    expect(cell.textContent).toContain("includes the revoked T1562.001")
  })
  it("has ATLAS on its own tab, and keeps the tab and range in the URL", async () => {
    await open("range=24h&tab=atlas")
    const matrix = within(await screen.findByRole("region", { name: "MITRE ATLAS" }))
    expect(matrix.getByRole("button", { name: "AML.T0051 LLM Prompt Injection" })).toBeTruthy()
    expect(matrix.queryByText("T1105")).toBeNull()
    fireEvent.click(screen.getByRole("radio", { name: "AI / LLM-driven attackers" }))
    fireEvent.click(screen.getByRole("radio", { name: "All" }))
    expect(nav.went).toEqual(["/attack?range=24h&tab=ai", "/attack?range=all&tab=atlas"])
  })
  it("spreads the shades over the counts", () => {
    expect([1, 2, 10, 50, 100].map((n) => levelOf(n, 100))).toEqual([0, 0, 2, 3, 4])
    expect(levelOf(1, 1)).toBe(0)
  })
  it("says so when there is nothing, and with Loki", async () => {
    log.events = AGENT
    await open("range=all")
    await screen.findByText("No analysis in the selected time names a technique of this framework")
    cleanup()
    log.loki = "http://127.0.0.1:1"
    await open("range=all")
    await screen.findByText("Available with the log-file source")
    cleanup()
    await open("range=all&tab=ai")
    await screen.findByText("Available with the log-file source")
  })
})

describe("AI-driven attackers", () => {
  it("lists the session with its confidence and reasons, as a heuristic", async () => {
    await open("range=all&tab=ai")
    const card = await waitFor(() => {
      const found = screen.getAllByRole("article")
      expect(found).toHaveLength(1)
      return found[0]
    })
    expect(screen.getByRole("note").textContent).toContain("A heuristic, not a verdict")
    for (const text of ["High confidence", C, "Sentences in input", "Uniform command style", "Steady rhythm", "Signs add up to 85 of 100", "median 6 s", "AI agent85%", "dashboard estimate (gideon gave none)"]) expect(card.textContent).toContain(text)
    await within(card).findByRole("button", { name: "AML.T0102 Generate Malicious Commands" })
    expect(screen.getByText(/1 of 4 session\(s\) show signs: 1 high/)).toBeTruthy()
    assertNoLiveMarkup(document.body)
  })
  it("uses gideon's own view when there is one", async () => {
    log.events = newestFirst([...AGENT, analysis({ ID: "agent", SourceIp: C, DateTime: at(1), Analysis: { Status: "ok", Automation: { Driver: "script", Confidence: "high" } } })])
    const none = (await (await get("/api/threads/automation?range=all")).json()) as AutomatedSessions
    expect([none.total, none.reported]).toEqual([0, 1])
    log.events = newestFirst([...AGENT, analysis({ ID: "agent", SourceIp: C, DateTime: at(1), Analysis: { Status: "ok", Automation: { Driver: "llm", Confidence: "low", Reasons: [SCRIPT] } } })])
    await open("range=all&tab=ai")
    const card = await screen.findByRole("article")
    expect(card.textContent).toContain("Low confidence")
    for (const text of ["Heuristic estimate · from gideon", "llm", SCRIPT]) expect(card.textContent).toContain(text)
    // None of the dashboard's own signs or points next to it.
    for (const text of ["Signs add up", "Steady rhythm", "Sentences in input"]) expect(card.textContent).not.toContain(text)
    assertNoLiveMarkup(document.body)
  })
  it("shows gideon's timing, reasons in words and confidence in percent", async () => {
    const Analysis = {
      Status: "ok",
      Automation: { Driver: "llm_agent", Confidence: 0.824, Reasons: ["regular_timing", "adaptive_commands", `new_${SCRIPT}`, "constructor"] },
      Timing: { Commands: 8, GapMedianMs: 6000, GapP90Ms: 7500, GapStdDevMs: 800, GapMinMs: 5000, GapMaxMs: 9000, Backspaces: 3, Corrections: 2 },
    }
    log.events = newestFirst([...AGENT, analysis({ ID: "agent", SourceIp: C, DateTime: at(1), Analysis })])
    await open("range=all&tab=ai")
    const card = await screen.findByRole("article")
    for (const text of ["High confidence · 82%", "AI agent82%", "8 commands · ", "Regular pauses: The time between commands is nearly the same.", "Commands adapted to the output", `new_${SCRIPT}`, "constructor", "median 6 s, 7 gap(s) · standard deviation 0.8 s · 90% within 7.5 s · shortest 5 s, longest 9 s · 3 backspace(s) · 2 correction(s) (measured by gideon)"]) expect(card.textContent).toContain(text)
    expect(card.textContent).not.toContain("regular_timing")
    assertNoLiveMarkup(document.body)
  })
  it("puts a session that took prompt bait first, with what it did", async () => {
    log.events = newestFirst([
      ...AGENT,
      ev({ ID: "bait", SourceIp: B, DateTime: at(30), Command: "cat README" }),
      canary({ ID: "bait", SourceIp: B, DateTime: at(29), Severity: "high", Canary: { CanaryID: "note", Type: "prompt_bait", Label: `Note ${SCRIPT}`, Where: "command", Action: "echo" } }),
    ])
    await open("range=all&tab=ai")
    const cards = await waitFor(() => {
      const found = screen.getAllByRole("article")
      expect(found).toHaveLength(2)
      return found
    })
    expect(cards[0].textContent).toContain("Medium confidence")
    expect(cards[1].textContent).toContain("High confidence")
    for (const text of [B, "Followed planted instructions (prompt bait)", "The strongest evidence", `Did what the planted text asks · In a command · Note ${SCRIPT}`]) expect(cards[0].textContent).toContain(text)
    assertNoLiveMarkup(document.body)
  })
  it("doesn't list a session where a bait token only came back, or move one that is", async () => {
    const fetched = (ID: string, SourceIp: string, Where: string, Driver?: string) => [
      ev({ ID, SourceIp, DateTime: at(10), Command: "id" }),
      canary({ ID, SourceIp, DateTime: at(9), Canary: { CanaryID: "note", Type: "prompt_bait", Label: "note", Where, Action: "fetch" } }),
      ...(Driver ? [analysis({ ID, SourceIp, DateTime: at(8), Analysis: { Status: "ok", Automation: { Driver, Confidence: 0.3, Reasons: ["prompt_bait_fetch"] } } })] : []),
    ]
    const ids = async (q = "") => ((await (await get(`/api/threads?range=all&view=sessions${q}`)).json()) as { items: SessionRow[] }).items.map((s) => [s.id, s.driver.id])
    log.events = newestFirst([...AGENT, ...fetched("f1", A, "http_path"), ...fetched("f2", B, "http_header", "script"), ...fetched("f3", B, "ssh_login", "llm_agent")])
    const { items, total } = (await (await get("/api/threads/automation?range=all")).json()) as AutomatedSessions
    expect([total, items.map((s) => s.id)]).toEqual([2, ["agent", "f3"]])
    expect(await ids("&sort=driver&dir=desc")).toEqual([["agent", "llm_agent"], ["f3", "llm_agent"], ["f2", "script"], ["f1", "unknown"]])
    expect((await ids("&driver=llm_agent")).map(([id]) => id).sort()).toEqual(["agent", "f3"])
    expect(await ids("&driver=unknown")).toEqual([["f1", "unknown"]])
    // It is still found as a session that used a canary.
    expect((await ids("&canary=1")).map(([id]) => id).sort()).toEqual(["f1", "f2", "f3"])

    await open("range=all&tab=ai")
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2))
    expect(document.body.textContent).toContain("Bait token seen again: A token planted in bait came back, for example in an opened address, a header or a login. Crawlers, scanners and copied text do that too: a lead, not proof of a language model.")
    expect(document.body.textContent).not.toContain("strongest evidence")
  })
  it("follows the filters", async () => {
    const total = async (q: string) => ((await (await get(`/api/threads/automation?${q}`)).json()) as AutomatedSessions).total
    expect([await total("range=1h"), await total(`range=all&ip=${A}`), await total(`range=all&to=${NOW - 30 * MIN}`)]).toEqual([1, 0, 0])
  })
})
