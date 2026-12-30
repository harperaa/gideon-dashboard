// @vitest-environment jsdom
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GideonEvent, Stats } from "@/lib/types"
import { setup, type Own } from "./always-mask-fixture"
import { analysis, B, ev, iso } from "./thread-events"

// The overview knows only the events that are loaded. What was before the oldest of them is not
// a 0, and nothing is compared with it.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const HOUR = 3600_000
const DAY = 24 * HOUR
const NOW = Date.now()
/** An event so long ago. */
const ago = (ms: number, more: Partial<GideonEvent> = {}) => ev({ DateTime: iso(NOW - ms), ID: `s-${ms}`, Command: "id", ...more })
/** Oldest first, as in a log: far more than two weeks, with something in each day before. */
const LONG = [40 * DAY, 10 * DAY, 6 * DAY, 3 * DAY, 30 * HOUR, 5 * HOUR, 90 * 60_000, 10 * 60_000].map((ms) => ago(ms))
const bytes = (events: GideonEvent[]) => events.reduce((n, event) => n + JSON.stringify({ msg: "New Event", event }).length + 1, 0)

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
const start = async (events: GideonEvent[], env: Record<string, string> = {}) => void (own = await setup({ events, env }))
const extra = async (range: string, q = "") => (await own.get<Stats>(`/api/stats?range=${range}${q && `&q=${q}`}`)).extra!

describe("the time of the oldest loaded event", () => {
  it.each<[string, GideonEvent[], Record<string, string>, number | null]>([
    ["all of the log", LONG, {}, NOW - 40 * DAY],
    ["a log that starts later", LONG.slice(3), {}, NOW - 3 * DAY],
    ["a log cut by the event limit", LONG, { GIDEON_LOG_MAX_EVENTS: "5" }, NOW - 3 * DAY],
    ["a log cut by the byte limit", LONG, { GIDEON_LOG_MAX_BYTES: String(bytes(LONG.slice(4)) + 20) }, NOW - 30 * HOUR],
    ["one that gideon added about others", [analysis({ DateTime: iso(NOW - 9 * DAY) }), ...LONG.slice(3)], {}, NOW - 9 * DAY],
    ["one without a time", [ago(0, { DateTime: "0001-01-01T00:00:00Z" }), ago(0, { DateTime: "" }), ...LONG.slice(3)], {}, NOW - 3 * DAY],
    ["no events", [], {}, null],
  ])("%s", async (_, events, env, from) => {
    await start(events, env)
    // It doesn't depend on the range, nor on a search.
    for (const range of ["1h", "24h", "7d", "30d"]) expect((await extra(range)).dataFrom, range).toBe(from)
    expect((await extra("24h", "nothing-like-it")).dataFrom).toBe(from)
  })
})

describe("the period before the range", () => {
  it("is counted only when all of it is loaded", async () => {
    await start(LONG.slice(3)) // 3 days
    expect((await extra("1h")).prevTotals).toMatchObject({ events: 1 })
    expect((await extra("24h")).prevTotals).toMatchObject({ events: 1, commands: 1 })
    expect((await extra("7d")).prevTotals).toBeNull()
    expect((await extra("30d")).prevTotals).toBeNull()
  })

  it("isn't counted when a limit cut it, though a part of it is there", async () => {
    await start(LONG, { GIDEON_LOG_MAX_EVENTS: "4" }) // from 30 hours ago
    expect((await extra("24h")).prevTotals).toBeNull()
    expect((await extra("1h")).prevTotals).toMatchObject({ events: 1 })
  })

  it("is 0 in a search that matches nothing in it, when it is loaded", async () => {
    await start([...LONG, ago(5 * 60_000, { SourceIp: B })])
    expect((await extra("24h", B)).prevTotals).toMatchObject({ events: 0 })
    expect((await extra("7d", B)).prevTotals).toMatchObject({ events: 0 })
  })

  it("isn't counted without events", async () => {
    await start([])
    expect((await extra("24h")).prevTotals).toBeNull()
  })
})

describe("on the overview", () => {
  const show = async (change: (s: Stats) => Partial<Stats> = (s) => s) => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const res = await own.call(String(url), init)
      return String(url).startsWith("/api/stats") ? Response.json(change((await res.json()) as Stats)) : res
    })
    const [{ SidebarProvider }, { TooltipProvider }, { DrillProvider }, { default: Page }] = await Promise.all([
      import("@/components/ui/sidebar"), import("@/components/ui/tooltip"), import("@/components/drill/drill"), import("@/app/page"),
    ])
    window.history.replaceState(null, "", "/")
    render(<TooltipProvider><SidebarProvider><DrillProvider><Page /></DrillProvider></SidebarProvider></TooltipProvider>)
    await screen.findByText("Top commands", {}, { timeout: 20_000 })
  }
  const slots = (name: string) => [...document.querySelectorAll<HTMLElement>(`[data-slot=${name}]`)]
  const heatmap = () => screen.getByText("Activity heatmap").closest<HTMLElement>("[data-slot=card]")!
  const hours = () => [...heatmap().querySelectorAll("a")]
  const choose = async (range: string, notices: number) => {
    fireEvent.click(screen.getAllByText(range)[0])
    await waitFor(() => expect(slots("loaded-from")).toHaveLength(notices), { timeout: 20_000 })
  }
  const textOf = (ms: number) => `Events are loaded from ${new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(NOW - ms)}. Older ones aren't shown here.`

  it("hours before the start are no 0 and no link, and one line says since when events are loaded", async () => {
    await start(LONG, { GIDEON_LOG_MAX_EVENTS: "5" }) // 3 days
    await show()
    const unknown = slots("no-data")
    // Four days, and the hour that is begun at either end.
    expect(unknown.length).toBeGreaterThanOrEqual(4 * 24 - 1)
    expect(unknown.length).toBeLessThanOrEqual(4 * 24 + 1)
    expect(unknown.length + hours().length).toBe((await extra("24h")).hourly.length)
    for (const cell of unknown) {
      expect(cell.title).toMatch(/: No data loaded$/)
      expect(cell.closest("a")).toBeNull()
    }
    // The hour of the oldest event is known, and an hour without events after it is a 0.
    expect(hours()[0].title).toMatch(/: 1$/)
    expect(hours()[1].title).toMatch(/: 0$/)
    expect(slots("loaded-from").map((e) => e.textContent)).toEqual([textOf(3 * DAY)])
    expect(heatmap().contains(slots("loaded-from")[0])).toBe(true)
    expect(slots("no-change")).toEqual([]) // two days are there
  })

  it("a range that starts before that says so once more, above the numbers, which have no change then", async () => {
    await start(LONG.slice(3))
    await show()
    await choose("30 days", 2)
    expect(slots("loaded-from").map((e) => e.textContent)).toEqual([textOf(3 * DAY), textOf(3 * DAY)])
    expect(slots("loaded-from").filter((e) => heatmap().contains(e))).toHaveLength(1)
    expect(slots("no-change").map((e) => [e.textContent, e.title])).toEqual(Array(5).fill(["–", "The previous period isn't fully loaded, so there is nothing to compare with"]))
    await choose("24 hours", 1)
    expect(slots("no-change")).toEqual([])
  })

  it("nothing is said when all is loaded, and the change is there", async () => {
    await start([ago(70 * DAY), ...LONG])
    await show()
    for (const range of ["24 hours", "7 days", "30 days"]) {
      await choose(range, 0)
      await waitFor(() => expect(document.querySelector("[title^='Previous period:']")).not.toBeNull())
      expect([slots("no-data"), slots("no-change")]).toEqual([[], []])
    }
    expect(hours().length).toBeGreaterThanOrEqual(7 * 24)
  })

  it("without events, no hour is known, and no time is named", async () => {
    await start([])
    await show()
    expect(hours()).toEqual([])
    expect(slots("no-data").length).toBeGreaterThanOrEqual(7 * 24)
    expect(slots("loaded-from")).toEqual([])
  })

  it("demo data has its numbers and changes", async () => {
    await start([], { GIDEON_DEMO: "", GIDEON_LOG_FILE: path.join(import.meta.dirname, "no-such.log") })
    await show()
    expect(screen.getByText("Demo data")).not.toBeNull()
    expect(document.querySelectorAll("[title^='Previous period:']").length).toBeGreaterThan(3)
    expect(slots("no-change")).toEqual([])
    expect(hours().length).toBeGreaterThanOrEqual(7 * 24 - 1)
  })

  it("Loki has no such numbers, and nothing is said about them", async () => {
    await start(LONG)
    await show((s) => ({ ...s, extra: undefined }))
    expect(screen.queryByText("Activity heatmap")).toBeNull()
    expect([slots("loaded-from"), slots("no-data"), slots("no-change")]).toEqual([[], [], []])
  })
})
