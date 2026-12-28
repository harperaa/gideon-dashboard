// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { NextRequest } from "next/server"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { AutomationView } from "@/components/attack-automation"
import { DrillProvider } from "@/components/drill/drill"
import { GateBadge, GateView } from "@/components/gate-event"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { eventSummary } from "@/lib/event-sort"
import { GATE_STEPS, readGate } from "@/lib/gate"
import { translator } from "@/lib/i18n"
import { parseThreadFilter } from "@/lib/threads/types"
import type { GideonEvent } from "@/lib/types"
import { gate, strongVisit } from "./gate-events"
import { assertNoLiveMarkup, ATTR_BREAK, SCRIPT } from "./payloads"
import { A, B, ev, http, iso, MIN, newestFirst } from "./thread-events"

const log = vi.hoisted(() => ({ events: [] as unknown[], derived: new Map<string, unknown>() }))
vi.mock("@/lib/server/events", async (original) => ({
  ...(await original<typeof import("@/lib/server/events")>()),
  derivedFromEvents: log.derived,
  loadEvents: async () => ({ events: log.events, source: "log", file: "x" }),
}))
vi.mock("@/lib/server/geo", async (original) => ({ ...(await original<typeof import("@/lib/server/geo")>()), loadGeo: async () => null }))
const nav = vi.hoisted(() => ({ search: "", went: [] as string[] }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/sessions",
  useRouter: () => ({ push: (u: string) => nav.went.push(u), replace: (u: string) => nav.went.push(u), refresh: () => {}, prefetch: () => {} }),
}))

import { GET as threads } from "@/app/api/threads/route"
import { GET as automation } from "@/app/api/threads/automation/route"
import { GET as steps } from "@/app/api/threads/events/route"
import { GET as attacker } from "@/app/api/threads/attacker/route"
import { GET as session } from "@/app/api/insights/session/route"

const ROUTES: Record<string, (req: NextRequest) => Response | Promise<Response>> = {
  "/api/threads": threads, "/api/threads/automation": automation, "/api/threads/events": steps, "/api/threads/attacker": attacker, "/api/insights/session": session,
  "/api/config/services": () => Response.json({ services: [] }),
}

const START = Date.now() - 60 * MIN
const set = (...list: GideonEvent[]) => void (log.events = newestFirst(list))
const STRONG = "Passed the reasoning gate (strong)"

beforeAll(async () => void (await import("@/app/sessions/page")), 60_000)
beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {}
  log.derived.clear()
  nav.went = []
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const req = new NextRequest(new URL(String(input), "http://localhost"))
    return ROUTES[req.nextUrl.pathname]?.(req) ?? Response.json({ error: "not found" }, { status: 404 })
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function open(search: string) {
  nav.search = search
  const { default: SessionsPage } = await import("@/app/sessions/page")
  return render(<TooltipProvider><SidebarProvider><SessionsPage /></SidebarProvider></TooltipProvider>)
}
/** Opens the replay of the one session in the list. */
async function replay() {
  const button = await screen.findByTitle("Session replay", {}, { timeout: 5000 })
  await act(async () => void fireEvent.click(button))
  return screen.findByRole("dialog")
}
const last = () => new URL(nav.went.at(-1)!, "http://localhost").searchParams

describe("a step", () => {
  it.each(Object.keys(GATE_STEPS))("shows %s with a label", (Step) => {
    const e = gate({ Step, Action: "script_text", Family: "rack-leftovers" })
    const { container } = render(<><GateBadge event={e} /><GateView gate={readGate(e.Gate)!} /></>)
    for (const x of ["Reasoning gate", translator("en")(GATE_STEPS[Step]), "Requested action", "Script console with text output", "Rack leftovers"]) expect(container.textContent).toContain(x)
    expect(container.querySelector("[data-slot=gate-proof]")).toBeNull()
  })

  it("says what a lead and a strong pass mean, and never more than that", () => {
    const view = (Proof: string, Action = "notebook_command") => render(<GateView gate={readGate({ Step: "correct", Action, Proof, ResponseMs: 4900, CorrectInRow: 3, FamiliesInRow: 2, Fast: true })!} />).container.textContent!
    // Of an action we don't know, strong is a lead too.
    expect(view("strong", "other_action")).toContain("Solved one puzzle: a lead")
    expect(view("strong", "other_action")).not.toContain("Strong")
    const lead = view("lead")
    expect(lead).toContain("Solved one puzzle: a lead, a person can do this too.")
    expect(lead).toContain("4.9 s")
    expect(lead).not.toContain("Strong")
    const strong = view("strong")
    for (const x of ["Strong evidence of an AI", "different kinds of puzzle", "it isn't certain"]) expect(strong).toContain(x)
    for (const text of [lead, strong]) expect(text).not.toMatch(/\bproof\b|confirmed/i)
  })

  it("shows unknown and hostile values as text", () => {
    const Gate = { Step: "correct", Action: SCRIPT, Family: ATTR_BREAK, Proof: SCRIPT }
    const { container } = render(<GateView gate={readGate(Gate)!} />)
    for (const x of [SCRIPT, ATTR_BREAK]) expect(container.textContent).toContain(x)
    assertNoLiveMarkup(document.body)
    expect(render(<GateBadge event={http({})} />).container.textContent).toBe("")
  })
})

describe("the Sessions page", () => {
  const strong = strongVisit(START)
  const lead = strongVisit(START, { SourceIp: B }, "lead")
  beforeEach(() => set(...strong.requests, ...strong.gates, ...lead.requests, ...lead.gates.slice(0, 2)))

  it.each(["range=all&view=sessions", "range=all"])("marks strong passes in the list (%s)", async (search) => {
    await open(search)
    await screen.findByText(B)
    const badges = [...document.querySelectorAll("[data-slot=gate-strong]")]
    expect(badges).toHaveLength(1)
    expect(badges[0].closest("tr")!.textContent).toContain(A)
    await act(async () => void fireEvent.click(badges[0].closest("button")!))
    const card = await waitFor(() => document.querySelector<HTMLElement>("[data-slot=gate-card]")!)
    expect(card.textContent).toContain("it isn't certain")
    expect(nav.went).toEqual([])
  })

  it("filters by them, through the URL", async () => {
    await open("range=all&view=sessions")
    await screen.findByText(B)
    const button = screen.getByRole("button", { name: STRONG, pressed: false })
    fireEvent.click(button)
    expect([last().get("gate"), last().get("view")]).toEqual(["1", "sessions"])
    cleanup()
    await open("range=all&view=sessions&gate=1")
    await screen.findByText(A)
    expect(screen.queryByText(B)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: STRONG, pressed: true }))
    expect(last().has("gate")).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "Clear all filters" }))
    expect(last().has("gate")).toBe(false)
    const thread = [...document.querySelectorAll("a")].map((a) => new URL(a.href)).find((u) => u.searchParams.get("ip") === A)!
    expect(thread.searchParams.has("gate")).toBe(false)
  })

  it("replays the steps between the requests", async () => {
    await open("range=all&view=sessions&gate=1")
    const dialog = await replay()
    await waitFor(() => expect(dialog.textContent).toContain("Strong evidence of an AI"))
    const items = within(dialog).getAllByRole("listitem").map((li) => li.textContent!)
    expect(items).toHaveLength(6)
    ;["/script", "Puzzle shown · Script console · Patch order", "POST /scriptText?answer=[redacted]","answered after 6 s · 1 correct in a row", "/job/example/build", "Zone signing"].forEach((x, i) => expect(items[i]).toContain(x))
    expect(items[3]).toContain("a person can do this too")
    assertNoLiveMarkup(document.body)
    // The answer gideon left out is text like any other, in the event as well.
    const plain = (root: HTMLElement, text: string) => {
      const [el] = [...root.querySelectorAll<HTMLElement>("*")].filter((x) => x.textContent === text && !x.children.length)
      expect(el, text).toBeDefined()
      expect(el.closest("mark, [title], [data-slot=badge]")).toBeNull()
    }
    plain(dialog, "POST /scriptText?answer=[redacted]")
    await act(async () => void fireEvent.click(within(within(dialog).getAllByRole("listitem")[2]).getAllByRole("button")[0]))
    await waitFor(() => expect(document.body.textContent).toContain("script=println+1&answer=[redacted]"))
    plain(document.body, "script=println+1&answer=[redacted]")
    plain(document.body, "/scriptText?answer=[redacted]")
  })
})

it("the replay of a session with a logged ID shows each step once", async () => {
  const at = (s: number) => ({ ID: "logged-session", DateTime: iso(START + s * 1000) })
  set(
    ev({ ...at(0), Status: "Start" }), ev({ ...at(9), Command: "id" }), ev({ ...at(12), Status: "End" }),
    gate({ Step: "shown", Family: "patch-order" }, at(3)), gate({ Step: "correct", Family: "zone-signing", Proof: "lead" }, at(600)),
  )
  await open("range=all&view=sessions")
  const dialog = await replay()
  await waitFor(() => expect(within(dialog).getAllByRole("listitem")).toHaveLength(5))
  const items = within(dialog).getAllByRole("listitem").map((li) => li.textContent!)
  for (const x of ["Puzzle shown", "Correct answer"]) expect(items.filter((s) => s.includes(x))).toHaveLength(1)
  expect(dialog.textContent).toContain("12s")
})

it("the AI view has the number of strong passes, with a link to them", async () => {
  const view = () => render(<TooltipProvider><DrillProvider><AutomationView filter={parseThreadFilter(new URLSearchParams("range=30d"))} /></DrillProvider></TooltipProvider>)
  const { requests, gates } = strongVisit(START)
  set(...requests, ...gates)
  view()
  const link = await screen.findByRole<HTMLAnchorElement>("link", { name: "Sessions that passed the reasoning gate (strong): 1" })
  const url = new URL(link.href)
  expect([url.pathname, ...["gate", "view", "range"].map((k) => url.searchParams.get(k))]).toEqual(["/sessions", "1", "sessions", "30d"])
  cleanup()
  set(...requests)
  view()
  await screen.findByText(/show signs/)
  expect(screen.queryByRole("link", { name: /reasoning gate/ })).toBeNull()
})

it("the paths of the new decoy are shown like any other", async () => {
  const PATHS = [
    "/view/all/", "/job/example/", "/script", "/scriptText", "/login", "/loginError", "/j_spring_security_check", "/computer/", "/manage", "/crumbIssuer/api/json", "/whoAmI/api/json", "/api/json",
  ]
  const requests = PATHS.map((RequestURI, i) => http({ RequestURI, DateTime: iso(START + i * 1000) }))
  expect(requests.map((e) => eventSummary(e))).toEqual(PATHS.map((p) => `GET ${p}`))
  set(...requests)
  await open("range=all&view=sessions")
  const dialog = await replay()
  await waitFor(() => expect(within(dialog).getAllByRole("listitem")).toHaveLength(PATHS.length))
  within(dialog).getAllByRole("listitem").forEach((li, i) => expect(li.textContent).toContain(`GET ${PATHS[i]}`))
})
