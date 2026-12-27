// @vitest-environment jsdom
import { NextRequest } from "next/server"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { parseThreadFilter, threadParams, type AttackerRow, type SessionRow, type TechniqueFacets } from "@/lib/threads/types"
import type { GideonEvent } from "@/lib/types"
import { JS_URL, SCRIPT, assertNoLiveMarkup } from "./payloads"
import { A, analysis, B, C, ev, iso, MIN, newestFirst, SHA } from "./thread-events"

// The ATT&CK filter of the Sessions page, on the real API routes over events given here.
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
  usePathname: () => "/sessions",
  useRouter: () => ({ push: (u: string) => nav.went.push(u), replace: (u: string) => nav.went.push(u), refresh: () => {}, prefetch: () => {} }),
}))

import { GET as list } from "@/app/api/threads/route"
import { GET as facets } from "@/app/api/threads/techniques/route"

const ROUTES: Record<string, (req: NextRequest) => Response | Promise<Response>> = {
  "/api/threads": list,
  "/api/threads/techniques": facets,
  "/api/config/services": () => Response.json({ services: [] }),
}
const get = async (url: string) => {
  const req = new NextRequest(new URL(url, "http://localhost"))
  return (await ROUTES[req.nextUrl.pathname]?.(req)) ?? Response.json({ error: "not found" }, { status: 404 })
}
const json = async <T,>(url: string): Promise<T> => (await get(url)).json()
const facetsFor = (q: string) => json<TechniqueFacets>(`/api/threads/techniques?range=all&view=sessions&${q}`)
const counts = (items: TechniqueFacets["tactics"]) => Object.fromEntries(items.map((x) => [x.id, x.count]))
const rows = async (q: string) => (await json<{ items: SessionRow[] }>(`/api/threads?range=all&view=sessions&${q}`)).items.map((s) => s.id).sort()

const NOW = Date.now()
const at = (m: number) => iso(NOW - m * MIN)
const analysed = (ID: string, Techniques: unknown[], e: Partial<GideonEvent> = {}) => [
  ev({ ID, DateTime: at(50), Command: "id", ...e }),
  analysis({ ID, DateTime: at(40), ...e, Analysis: { Status: "ok", Summary: "s", Risk: "low", Techniques } }),
]

beforeEach(() => {
  localStorage.setItem("lang", "en")
  Element.prototype.scrollIntoView ??= () => {}
  log.derived.clear()
  log.loki = ""
  nav.went = []
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => get(String(input))))
  log.events = newestFirst([
    ...analysed("s1", ["T1059.004", "T1105"]),
    ...analysed("s2", ["T1059", "T1082"], { SourceIp: B }),
    ...analysed("s3", ["AML.T0051", "T9999", SCRIPT, JS_URL], { SourceIp: B, Protocol: "TELNET", Description: "Telnet decoy" }),
    ...analysed("s4", [], { SourceIp: C }),
    ev({ ID: "s5", SourceIp: C, DateTime: at(30), Command: "uname" }), // not analysed
  ])
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("URL parameters", () => {
  it("come back as they were", () => {
    const f = parseThreadFilter(new URLSearchParams("range=24h&protocol=SSH&tactic=TA0002,AML.TA0005&technique=T1059.004,T1105&q=wget"))
    expect(f).toMatchObject({ tactics: ["TA0002", "AML.TA0005"], techniques: ["T1059.004", "T1105"], range: "24h", protocol: "SSH", q: "wget" })
    expect(parseThreadFilter(new URLSearchParams(threadParams(f).toString()))).toEqual(f)
  })
  it("ignore anything that is not an ID", () => {
    const f = parseThreadFilter(new URLSearchParams({ tactic: `${SCRIPT},T1105`, technique: "../x,TA0002" }))
    expect([f.tactics, f.techniques]).toEqual([undefined, undefined])
    expect(threadParams(f).toString()).toBe("range=7d")
  })
})

describe("counts", () => {
  it("counts sessions per tactic and technique, and says how many were analysed", async () => {
    const f = await facetsFor("")
    expect([f.sessions, f.analysed]).toEqual([5, 4])
    expect(counts(f.tactics)).toEqual({ TA0002: 2, TA0007: 1, TA0011: 1, "AML.TA0005": 1 })
    expect(f.tactics.map((x) => x.id)).toEqual(["TA0002", "TA0007", "TA0011", "AML.TA0005"]) // matrix order
    // T1059 includes the session with T1059.004; an unknown ID has no name; markup is no ID.
    expect(counts(f.techniques)).toEqual({ T1059: 2, "T1059.004": 1, T1082: 1, T1105: 1, "AML.T0051": 1, T9999: 1 })
    expect(f.techniques[0]).toEqual({ id: "T1059", name: "Command and Scripting Interpreter", count: 2 })
    expect(f.techniques.find((x) => x.id === "T9999")?.name).toBe("")
  })
  it("are what choosing the item then lists", async () => {
    const f = await facetsFor("")
    for (const x of f.tactics) expect(await rows(`tactic=${x.id}`), x.id).toHaveLength(x.count)
    for (const x of f.techniques) expect(await rows(`technique=${x.id}`), x.id).toHaveLength(x.count)
  })
  it("count a revoked ID as the current technique, and still find it by the old one", async () => {
    log.events = newestFirst([...analysed("old", ["T1562.001"]), ...analysed("older", ["T1562.002"], { SourceIp: B }), ...analysed("new", ["T1685"], { SourceIp: C })])
    const { techniques, tactics } = await facetsFor("")
    expect(techniques).toEqual([
      { id: "T1685", name: "Disable or Modify Tools", count: 3, revoked: ["T1562.001"] },
      { id: "T1685.001", name: "Disable or Modify Tools: Disable or Modify Windows Event Log", count: 1, revoked: ["T1562.002"] },
    ])
    expect(tactics.map((x) => x.count)).toEqual([3])
    expect(await rows("technique=T1685")).toEqual(["new", "old", "older"])
    expect(await rows("technique=T1685.001")).toEqual(["older"])
    expect(await rows("technique=T1562.001")).toEqual(["old"])
    expect(await rows("technique=T1562")).toEqual(["old", "older"])
  })
  it("a tactic narrows the techniques but not the tactics, and the other way round", async () => {
    const byTactic = await facetsFor("tactic=TA0007")
    expect(counts(byTactic.tactics)).toEqual(counts((await facetsFor("")).tactics))
    expect(counts(byTactic.techniques)).toEqual({ T1059: 1, T1082: 1 })
    const byTechnique = await facetsFor("technique=T1105,T1033")
    expect(counts(byTechnique.tactics)).toEqual({ TA0002: 1, TA0011: 1 })
    expect(counts(byTechnique.techniques)).toMatchObject({ T1105: 1, T1059: 2, T1033: 0 }) // chosen, so it stays
  })
  it("follow the other filters and the time range", async () => {
    expect(counts((await facetsFor("protocol=TELNET")).tactics)).toEqual({ "AML.TA0005": 1 })
    expect((await facetsFor(`ip=${C}`)).tactics).toEqual([])
    expect(await json<TechniqueFacets>(`/api/threads/techniques?range=all&to=${NOW - 600 * MIN}`)).toMatchObject({ sessions: 0, analysed: 0, techniques: [] })
  })
  it("include the analysis of a captured file, and drop with the events", async () => {
    const file = ev({ ID: "s6", DateTime: at(9), Msg: "Artifact captured", Artifact: { SHA256: SHA } })
    const about = ev({ Msg: "Artifact analysis", SourceIp: "", DateTime: at(8), Artifact: { SHA256: SHA }, Analysis: { Status: "ok", Techniques: ["T1496"] } })
    const before = log.events as GideonEvent[]
    log.events = newestFirst([...before, file, about])
    expect(await rows("technique=T1496")).toEqual(["s6"])
    log.events = newestFirst([...before, file])
    expect(await rows("technique=T1496")).toEqual([])
  })
  it("are off with Loki", async () => {
    log.loki = "http://127.0.0.1:1"
    expect(await json("/api/threads/techniques?range=all")).toEqual({ unavailable: "loki" })
  })
})

describe("filtering", () => {
  it.each([
    ["tactic=TA0007,TA0011", ["s1", "s2"]], ["technique=T1059", ["s1", "s2"]], ["technique=T1059.004", ["s1"]], ["technique=T1082,T1105", ["s1", "s2"]],
    ["tactic=TA0002&technique=T1105", ["s1"]], ["tactic=TA0007&technique=T1105", []], ["tactic=AML.TA0005&protocol=telnet", ["s3"]], ["technique=T9999", ["s3"]], ["tactic=nope", ["s1", "s2", "s3", "s4", "s5"]],
  ])("%s lists %j", async (q, ids) => {
    expect(await rows(q)).toEqual(ids)
  })
  it("ranks attackers by their matching sessions, with those techniques", async () => {
    const { items } = await json<{ items: AttackerRow[] }>("/api/threads?range=all&technique=T1082")
    expect(items.map((r) => [r.ip, r.sessions, r.techniques])).toEqual([[B, 1, ["T1059", "T1082"]]])
  })
})

describe("the bar", () => {
  // Loading the page takes longest, and is not what the first test measures.
  beforeAll(async () => void (await import("@/app/sessions/page")), 60_000)

  async function open(search: string) {
    nav.search = search
    const { default: SessionsPage } = await import("@/app/sessions/page")
    render(<TooltipProvider><SidebarProvider><SessionsPage /></SidebarProvider></TooltipProvider>)
    return within(await screen.findByRole("region", { name: "ATT&CK filter" }))
  }
  const lastParams = () => Object.fromEntries(new URL(nav.went.at(-1)!, "http://localhost").searchParams)

  it("offers tactics with counts, and says what is left out", async () => {
    const bar = await open("range=all&view=sessions")
    expect(bar.getByRole("button", { name: "Execution 2" }).getAttribute("aria-pressed")).toBe("false")
    expect(bar.getByRole("button", { name: "ATLAS Execution 1" })).toBeTruthy()
    expect(bar.getByText(/^4 of 5 session\(s\) have an analysis\. Sessions without one aren't in these counts/)).toBeTruthy()
    fireEvent.click(bar.getByRole("button", { name: "Execution 2" }))
    expect(lastParams()).toEqual({ range: "all", view: "sessions", tactic: "TA0002" })
  })

  it("adds to and removes from the choice in the URL, keeping the other filters", async () => {
    const bar = await open("range=all&stage=connect&tactic=TA0002,TA0007&technique=T1105")
    expect(bar.getByRole("button", { name: /^Execution/ }).getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(bar.getByRole("button", { name: /^Execution/ }))
    expect(lastParams()).toEqual({ range: "all", stage: "connect", tactic: "TA0007", technique: "T1105" })
    fireEvent.click(bar.getByRole("button", { name: "Remove T1105" }))
    expect(lastParams()).toEqual({ range: "all", stage: "connect", tactic: "TA0002,TA0007" })
    fireEvent.click(screen.getByRole("button", { name: "Clear all filters" }))
    expect(lastParams()).toEqual({ range: "all" })
  })

  it("has a searchable list of techniques to choose several from", async () => {
    const bar = await open("range=all&view=sessions&technique=T1105")
    fireEvent.click(bar.getByRole("button", { name: /^Techniques/ }))
    const menu = within(await screen.findByRole("dialog", { name: "ATT&CK techniques" }))
    const boxes = () => menu.getAllByRole<HTMLInputElement>("checkbox")
    expect(boxes()).toHaveLength(6)
    expect(boxes().filter((b) => b.checked).map((b) => b.getAttribute("aria-label"))).toEqual(["T1105 Ingress Tool Transfer"])
    fireEvent.change(menu.getByRole("searchbox"), { target: { value: "unix sh" } })
    expect(boxes()).toHaveLength(1)
    fireEvent.click(boxes()[0])
    expect(lastParams()).toEqual({ range: "all", view: "sessions", technique: "T1105,T1059.004" })
    assertNoLiveMarkup(document.body)
  })

  it("shows the techniques of a session in its row, all as labels", async () => {
    await open("range=all&view=sessions&protocol=TELNET")
    const row = await waitFor(() => {
      const found = within(screen.getByRole("table")).getAllByRole("row").find((r) => r.textContent!.includes(B))
      expect(found?.querySelector("[data-slot=attack-label]")).toBeTruthy()
      return found!
    })
    expect(row.textContent).toContain("AML.T0051")
    expect(row.textContent).toContain("T9999 (not in bundled ATT&CK v20.2)")
    expect(row.textContent).not.toContain(SCRIPT)
  })

  it("is not there with Loki, or on an attacker's thread", async () => {
    log.loki = "http://127.0.0.1:1"
    nav.search = "range=all"
    const { default: SessionsPage } = await import("@/app/sessions/page")
    render(<TooltipProvider><SidebarProvider><SessionsPage /></SidebarProvider></TooltipProvider>)
    await screen.findByText("Available with the log-file source")
    expect(screen.queryByRole("region", { name: "ATT&CK filter" })).toBeNull()
    cleanup()
    log.loki = ""
    nav.search = `range=all&ip=${A}&tactic=TA0040`
    render(<TooltipProvider><SidebarProvider><SessionsPage /></SidebarProvider></TooltipProvider>)
    await waitFor(() => expect(screen.getByRole("heading", { name: A })).toBeTruthy(), { timeout: 3000 }).catch(() => {})
    expect(screen.queryByRole("region", { name: "ATT&CK filter" })).toBeNull()
  })
})
