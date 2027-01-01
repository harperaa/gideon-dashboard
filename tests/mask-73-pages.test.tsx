// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { setup, type Own } from "./always-mask-fixture"
import { CASE1, CASE2, CASE3_TEXT, CASE3_USER, EMAIL, GLUED6, HOST, LIVE_EVENTS, PHRASE, ROTATED_EVENTS, USER } from "./mask-73-surfaces"
import fs from "node:fs"
import path from "node:path"

// The same three writings, and two glued IPv6 addresses, on the Events page.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/events" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  fs.mkdirSync(path.join(process.cwd(), ".tmp"), { recursive: true })
  own = await setup({
    events: LIVE_EVENTS,
    root: path.join(process.cwd(), ".tmp"),
    env: { DASHBOARD_OWNER_IDENTIFIERS: "", DASHBOARD_OWNER_DEFAULTS: "false" },
  })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: ["fd77:12ab::9c3e", "fd77:12ab::9c3f"], hostnames: [HOST], usernames: [USER, "ab"] }))
  fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), `strings:\n  - ${JSON.stringify(EMAIL)}\n  - ${JSON.stringify(PHRASE)}\n`)
  fs.writeFileSync(path.join(own.dir, "gideon.log.1"), ROTATED_EVENTS.map((e) => JSON.stringify({ msg: "New Event", event: e }) + "\n").join(""))
  vi.resetModules()
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => own.call(String(url), init))
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})

it("shows masks of the three cases, and none of the listed values", async () => {
  window.history.replaceState(null, "", "/events?range=all")
  const { SidebarProvider } = await import("@/components/ui/sidebar")
  const { TooltipProvider } = await import("@/components/ui/tooltip")
  const { DrillProvider } = await import("@/components/drill/drill")
  const { default: Page } = await import("@/app/events/page") as { default: ComponentType }
  render(<TooltipProvider><SidebarProvider><DrillProvider><Page /></DrillProvider></SidebarProvider></TooltipProvider>)
  await waitFor(() => expect(plainMasks(document.body.textContent ?? "")).toMatch(/\*{3}|…/), { timeout: 20_000 })
  const shown = plainMasks(`${document.body.textContent}\n${document.documentElement.outerHTML}`).toLowerCase()
  for (const n of [EMAIL, USER, PHRASE, HOST, "example.test", "fd77:12ab::9c3e", CASE1, CASE2, CASE3_USER, CASE3_TEXT, GLUED6]) {
    expect(shown, n).not.toContain(n.toLowerCase())
  }
})
