// @vitest-environment jsdom
import path from "node:path"
import { Children, isValidElement, type ReactElement, type ReactNode } from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HourHeatmap } from "@/components/overview/hour-heatmap"
import type { GideonEvent, Stats } from "@/lib/types"
import { HOST, setup, type Own } from "./always-mask-fixture"
import { analysis, B, ev, iso } from "./thread-events"

// The overview knows only the events that are loaded. What was before the oldest of them is not
// a 0, and nothing is compared with it.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
/** What the timeline was given last. Without a size, nothing is drawn here. */
const chart = vi.hoisted(() => ({ data: [] as Record<string, number>[], children: null as ReactNode }))
vi.mock("recharts", async (original) => ({
  ...(await original<typeof import("recharts")>()),
  AreaChart: ({ data, children }: Pick<typeof chart, "data" | "children">) => void Object.assign(chart, { data, children }),
}))
/** The first line of the tooltip over this point. */
function labelOf(i: number) {
  type Tooltip = { content?: ReactElement<{ labelFormatter?: (value: unknown, payload: object[]) => string }> }
  const label = Children.toArray(chart.children).map((c) => isValidElement<Tooltip>(c) && c.props.content?.props?.labelFormatter).find((f) => !!f)
  return label && label(null, [{ payload: chart.data[i] }])
}
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const HOUR = 3600_000
const DAY = 24 * HOUR
/** The clock stands still in these tests, in the middle of an hour. */
const NOW = Math.floor(Date.now() / HOUR) * HOUR + HOUR / 3
/** An event so long ago. */
const ago = (ms: number, more: Partial<GideonEvent> = {}) => ev({ DateTime: iso(NOW - ms), ID: `s-${ms}`, Command: "id", ...more })
/** Oldest first, as in a log: far more than two weeks, with something in each day before. */
const LONG = [40 * DAY, 10 * DAY, 6 * DAY, 3 * DAY, 30 * HOUR, 5 * HOUR, 90 * 60_000, 10 * 60_000].map((ms) => ago(ms))
const bytes = (events: GideonEvent[]) => events.reduce((n, event) => n + JSON.stringify({ msg: "New Event", event }).length + 1, 0)

let own: Own | undefined
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
  vi.stubEnv("TZ", "UTC") // whatever the computer's is
})
afterEach(() => {
  cleanup()
  own?.cleanup()
  own = undefined
  vi.unstubAllEnvs()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
const start = async (events: GideonEvent[], env: Record<string, string> = {}) => void (own = await setup({ events, env }))
const extra = async (range: string, q = "") => (await own!.get<Stats>(`/api/stats?range=${range}${q && `&q=${q}`}`)).extra!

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
      const res = await own!.call(String(url), init)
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
    expect(unknown).toHaveLength(4 * 24)
    expect(unknown.length + hours().length).toBe((await extra("24h")).hourly.length)
    for (const cell of unknown) {
      expect(cell.title).toMatch(/: No data loaded$/)
      expect(cell.closest("a")).toBeNull()
    }
    // Of the hour of the oldest event a part is known, and an hour without events after it is a 0.
    expect(hours()[0].title).toMatch(/: 1 \(partly loaded\)$/)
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
    // To screen readers in each tile, and once for all to see.
    const why = "The previous period isn't fully loaded, so there is nothing to compare with"
    const parts = slots("no-change").map((e) => [...e.children].map((c) => [c.textContent, c.getAttribute("aria-hidden"), c.className]))
    expect(parts).toEqual(Array(5).fill([["–", "true", ""], [why, null, "sr-only"]]))
    expect(slots("no-change-note").map((e) => [e.textContent, e.getAttribute("aria-hidden")])).toEqual([[`– ${why}`, "true"]])
    await choose("24 hours", 1)
    expect([slots("no-change"), slots("no-change-note")]).toEqual([[], []])
  })

  it("draws nothing before the start, on an axis that has the whole range", async () => {
    await start(LONG.slice(3)) // 3 days
    await show()
    /** Where the line of the first tile begins and ends, of 120. */
    const line = () => /^M([\d.]+),.*L([\d.]+),[\d.]+$/.exec(document.querySelector("a svg path[fill=none]")!.getAttribute("d")!)!.slice(1).map(Number)
    const known = () => chart.data.map((row) => Object.keys(row).length > 1)
    expect(known()).toEqual(Array(25).fill(true))
    expect(line()).toEqual([0, 120])

    await choose("30 days", 2)
    await waitFor(() => expect(chart.data).toHaveLength(31))
    const { timeline } = await own!.get<Stats>("/api/stats?range=30d")
    expect(chart.data.map((r) => r.t)).toEqual(timeline.map((r) => r.t))
    // The day of the oldest event is drawn too.
    const first = timeline.findIndex((r) => Number(r.t) + DAY > NOW - 3 * DAY)
    expect(known()).toEqual(timeline.map((_, i) => i >= first))
    expect(chart.data[first].SSH).toBe(1)
    expect(line()).toEqual([first * 4, 120])
    // And only of that one a part is missing.
    expect(chart.data.flatMap((_, i) => (/^\S.* \(partly loaded\)$/.test(labelOf(i) || "") ? [i] : []))).toEqual([first])
    expect(labelOf(first + 1)).toMatch(/^\d+\/\d+$/)
  })

  it("nor do the lines of the services", async () => {
    await start([ago(5 * HOUR, { Description: `Front of ${HOST}` }), ago(HOUR)])
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => own!.call(String(url), init))
    const [{ SidebarProvider }, { TooltipProvider }, { default: Page }] = await Promise.all([
      import("@/components/ui/sidebar"), import("@/components/ui/tooltip"), import("@/app/services/page"),
    ])
    render(<TooltipProvider><SidebarProvider><Page /></SidebarProvider></TooltipProvider>)
    const line = await waitFor(() => {
      const path = document.querySelector('a[href^="/events?service=web.yaml"] svg path[fill=none]')
      expect(path).not.toBeNull()
      return path!.getAttribute("d")!
    }, { timeout: 20_000 })
    // 25 points of an hour, the last five hours and the one that has the oldest event.
    expect(line).toMatch(/^M95\.0,2\.0L100\.0,30\.0L/)
    expect(line.split("L")).toHaveLength(6)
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
    expect(slots("nothing-loaded").map((e) => e.textContent)).toEqual(["No data loaded"])
    expect(heatmap().contains(slots("nothing-loaded")[0])).toBe(true)
    expect(chart.data.every((row) => Object.keys(row).join() === "t")).toBe(true)
    expect(document.querySelector("a svg path[fill=none]")).toBeNull()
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
    expect(chart.data.every((row) => Object.keys(row).length > 1)).toBe(true)
  })
})

describe("the hour that comes twice when the clocks go back", () => {
  // In Berlin, 02:00 to 03:00 on 25 October 2026.
  const MIDNIGHT = Date.parse("2026-10-24T22:00:00Z")
  const cells = (dataFrom: number) => {
    vi.stubEnv("TZ", "Europe/Berlin")
    expect([MIDNIGHT, MIDNIGHT + 3 * HOUR].map((t) => new Date(t).getTimezoneOffset())).toEqual([-120, -60])
    const { container } = render(<HourHeatmap hourly={Array.from({ length: 25 }, (_, i) => i + 1)} start={MIDNIGHT} dataFrom={dataFrom} />)
    return [...container.querySelectorAll<HTMLElement>("[title]")]
  }
  const period = (cell: HTMLElement) => {
    const { searchParams } = new URL((cell as HTMLAnchorElement).href)
    return ["from", "to"].map((k) => (Number(searchParams.get(k)) - MIDNIGHT) / HOUR)
  }

  it("has both counts in its cell, and a link to both", () => {
    const day = cells(MIDNIGHT)
    expect(day).toHaveLength(24)
    expect(day.slice(1, 4).map((c) => [c.title.split(": ")[1], ...period(c)])).toEqual([["2", 1, 2], ["7", 2, 4], ["5", 4, 5]])
  })

  it.each([
    ["in the first", 2.5, "7 (partly loaded)"],
    ["at the start of the second", 3, "7 (partly loaded)"],
    ["after both", 4, "No data loaded"],
  ])("when the oldest event is %s", (_, at, title) => {
    expect(cells(MIDNIGHT + at * HOUR)[2].title.split(": ")[1]).toBe(title)
  })
})
