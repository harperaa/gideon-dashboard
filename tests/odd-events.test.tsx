// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { cleanup, render, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GideonEvent, Stats } from "@/lib/types"
import { setup, type Own } from "./always-mask-fixture"
import { A, B, ev, http, iso } from "./thread-events"

// Events with fields missing, or of another type than gideon writes. One of them must never
// take the overview down, or change what the others count.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const at = (s: number) => iso(Date.now() - 20 * 60_000 + s * 1000)
const NORMAL = [
  ev({ ID: "s", DateTime: at(0), Status: "Stateless", User: "root", Password: "example" }),
  ev({ ID: "s", DateTime: at(1), Command: " id " }),
  http({ DateTime: at(2), SourceIp: B, RequestURI: "/a", UserAgent: "example/1.0" }),
]
const FIELDS = ["Command", "CommandOutput", "Protocol", "SourceIp", "ID", "Status", "User", "Password", "RequestURI", "HTTPMethod", "UserAgent", "Description", "Handler", "Msg", "Metadata", "DateTime"] as const
const full = { ...ev({ DateTime: at(5), ID: "odd", Command: "ls", User: "u", Password: "p", Msg: "m" }) }
const without = (...keys: string[]) => Object.fromEntries(Object.entries(full).filter(([k]) => !keys.includes(k)))
const VALUES = [null, 5, true, {}, { a: 1 }, ["x"]]
const odd: [string, unknown][] = [
  ["no Command", without("Command")],
  ["only a time", { DateTime: at(5) }],
  ["nothing", {}],
  ...FIELDS.map((k): [string, unknown] => [`no ${k}`, without(k)]),
  ...FIELDS.map((k): [string, unknown] => [`other types in ${k}`, VALUES.map((v) => ({ ...full, [k]: v }))]),
  ["other types everywhere", VALUES.map((v) => ({ DateTime: at(5), ...Object.fromEntries(FIELDS.filter((k) => k !== "DateTime").map((k) => [k, v])) }))],
]

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
  own = await setup({ events: NORMAL })
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})
/** Replaces the log. The numbers are kept for a while, also from one test to the next. */
async function log(events: unknown[]) {
  fs.writeFileSync(path.join(own.dir, "events.log"), events.map((event) => JSON.stringify({ msg: "New Event", event }) + "\n").join(""))
  const { invalidateStatsCache } = await import("@/lib/server/stats-cache")
  invalidateStatsCache()
}
const list = (e: unknown) => (Array.isArray(e) ? e : [e])

describe("the overview's numbers", () => {
  it.each(odd)("hold with %s", async (_, events) => {
    await log([...NORMAL, ...list(events)])
    for (const url of ["/api/stats?range=24h", "/api/stats?range=24h&q=root", "/api/events?range=24h&pageSize=14", "/api/events?range=24h&withStats=1"]) {
      const res = await own.call(url)
      expect(res.status, `${url}: ${await res.clone().text()}`).toBe(200)
    }
    const stats = await own.get<Stats>("/api/stats?range=24h")
    expect(stats.topCommands).toContainEqual({ key: "id", count: 1 })
    expect(stats.topUris).toContainEqual({ key: "/a", count: 1 })
    for (const l of [stats.topCommands, stats.topUris, stats.topUsers, stats.topPasswords, stats.topUserAgents, stats.topIps, stats.services, stats.protocols]) for (const { key } of l) expect(typeof key).toBe("string")
    for (const c of stats.extra!.credentials) expect([typeof c.user, typeof c.password]).toEqual(["string", "string"])
  })

  it("count an odd event once, and its fields as empty", async () => {
    await log(NORMAL)
    const before = await own.get<Stats>("/api/stats?range=24h")
    await log([...NORMAL, without("Command", "User", "Password")])
    const after = await own.get<Stats>("/api/stats?range=24h")
    expect(after.totals).toEqual({ ...before.totals, events: before.totals.events + 1, sessions: before.totals.sessions + 1 })
    for (const k of ["topCommands", "topUsers", "topPasswords", "topUris"] as const) expect(after[k]).toEqual(before[k])
  })

  it("leave out what is no event at all", async () => {
    await log([...NORMAL, "text", 5, true, ["x"], [NORMAL[0]]])
    expect((await own.get<Stats>("/api/stats?range=24h")).totals.events).toBe(NORMAL.length)
  })
})

it("the overview shows with odd events in it", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  let running = 0
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    running++
    try {
      return await own.call(String(url), init)
    } finally {
      running--
    }
  })
  const { SidebarProvider } = await import("@/components/ui/sidebar")
  const { TooltipProvider } = await import("@/components/ui/tooltip")
  const { DrillProvider } = await import("@/components/drill/drill")
  const { default: Page } = await import("@/app/page")
  // The feed has 14 rows.
  const all = odd.flatMap(([, e]) => list(e)) as GideonEvent[]
  for (let i = 0; i < all.length; i += 13) {
    await log([...NORMAL, ...all.slice(i, i + 13)])
    window.history.replaceState(null, "", "/?range=24h")
    render(<TooltipProvider><SidebarProvider><DrillProvider><Page /></DrillProvider></SidebarProvider></TooltipProvider>)
    await waitFor(() => expect(document.querySelectorAll(".group.relative.flex").length).toBeGreaterThan(3), { timeout: 10_000 })
    expect(document.body.textContent).toContain(A)
    await waitFor(() => expect(running).toBe(0))
    cleanup()
  }
})
