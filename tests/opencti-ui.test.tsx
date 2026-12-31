// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ComponentType, ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MARKER } from "./always-mask-fixture"
import { entry, id, refusal, SERVER, TOKEN, withOpencti, type WithOpencti } from "./opencti-util"
import { json, pub, SENSOR } from "./otx-util"
import { ev, iso } from "./thread-events"

// What OpenCTI knows on the pages, and the card for the server, on top of the real routes and the stand-in.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const SLOW = { timeout: 20_000 }
const DAY = 24 * 60 * 60_000

const ATTACKER = pub(1)
const HIDDEN = pub(9)
const FILE = "a1".repeat(32)
const HOST = new URL(SERVER).hostname
const at = Date.now() - 20 * 60_000
const EVENTS = [
  ...[ATTACKER, HIDDEN, SENSOR, "198.51.100.20", "constructor"].map((SourceIp, i) => ev({ DateTime: iso(at + i * 1000), ID: `s-${i}`, SourceIp, User: "root", Command: "id" })),
  ...[[ATTACKER, FILE], [HIDDEN, "b2".repeat(32)]].map(([SourceIp, SHA256], i) => ev({ DateTime: iso(at + i * 1000), ID: `f-${i}`, SourceIp, Msg: "Artifact captured", Artifact: { SHA256, MD5: "", Size: 12, MimeType: "text/plain", Source: "http_upload" } })),
]

let on: WithOpencti
let asked: string[]
beforeEach(() => {
  asked = []
  // Pages look for what is missing every 10 s.
  const real = globalThis.setInterval
  vi.stubGlobal("setInterval", (fn: () => void, ms?: number) => real(fn, ms === 10_000 ? 200 : ms))
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
})
afterEach(async () => {
  cleanup()
  await on?.close()
  vi.restoreAllMocks()
})

async function start(options: Parameters<typeof withOpencti>[0] = {}) {
  on = await withOpencti({ events: EVENTS, lists: { ips: [HIDDEN] }, ...options })
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    asked.push(`${url} ${String(init?.body ?? "")}`)
    return on.own.call(String(url), init)
  })
}
async function show(url: string, load: () => Promise<ComponentType>) {
  window.history.replaceState(null, "", url)
  const { SidebarProvider } = await import("@/components/ui/sidebar")
  const { TooltipProvider } = await import("@/components/ui/tooltip")
  const { DrillProvider } = await import("@/components/drill/drill")
  const View = await load()
  return render(<TooltipProvider><SidebarProvider><DrillProvider><View /></DrillProvider></SidebarProvider></TooltipProvider>)
}
const showNode = (node: ReactNode) => show("/", async () => function Node() {
  return node
})
/** Each line as it is seen, without what only a screen reader gets. */
const lines = () => [...document.querySelectorAll("[data-slot=opencti]")].map((e) => [...e.children].filter((c) => !c.classList.contains("sr-only")).map((c) => c.textContent).join(" "))
const text = () => document.body.textContent!
const html = () => document.documentElement.outerHTML
const FULL = "OpenCTI Reports 3 Indicators 2 Score 75"

describe("a line", () => {
  it("has a text for every state, which a screen reader gets with its meaning", async () => {
    await start()
    const { KnownLine } = await import("@/components/opencti")
    const now = Date.now()
    await showNode(<>
      <KnownLine known={{ known: true, at: now, reports: 1234, indicators: 0, score: 0 }} />
      <KnownLine known={{ known: true, at: now, reports: null, indicators: 2, score: null }} />
      <KnownLine known={{ known: false, at: now }} />
      <KnownLine known={{ known: null }} />
      <KnownLine known={{ known: null, at: now }} />
      <KnownLine known={{ known: true, at: now - 3 * DAY, old: true, reports: 1, indicators: 1, score: 5 }} />
      <KnownLine known={undefined} />
    </>)
    expect(lines()).toEqual([
      "OpenCTI Reports 1,234 Indicators 0 Score 0", "OpenCTI Reports – Indicators 2 Score –", "OpenCTI No record", "OpenCTI –", "OpenCTI –", expect.stringMatching(/^OpenCTI Reports 1 Indicators 1 Score 5 \(3 ?d.* ago\)$/),
    ])
    const read = [...document.querySelectorAll(".sr-only")].map((e) => e.textContent!)
    expect(read).toContain("Not looked up at OpenCTI yet")
    expect(read.some((r) => r.startsWith("OpenCTI gave no valid answer"))).toBe(true)
    expect(read.some((r) => r.includes("can't be looked up again"))).toBe(true)
  })
})

describe("on the pages", () => {
  const pages: [string, string, () => Promise<ComponentType>, string, string][] = [
    ["Events", "/events?range=all", async () => (await import("@/app/events/page")).default, ATTACKER, ATTACKER],
    ["Attackers", "/sessions?range=all", async () => (await import("@/app/sessions/page")).default, ATTACKER, ATTACKER],
    ["Sessions", "/sessions?range=all&view=sessions", async () => (await import("@/app/sessions/page")).default, ATTACKER, ATTACKER],
    ["Attacker thread", `/sessions?range=all&ip=${ATTACKER}`, async () => (await import("@/app/sessions/page")).default, ATTACKER, ATTACKER],
    ["Files", "/artifacts?range=all", async () => (await import("@/app/artifacts/page")).default, FILE, ATTACKER],
  ]
  it.each(pages)("%s: for what is public and not listed only, and it fills in by itself", async (_, url, load, value) => {
    await start()
    await show(url, load)
    await waitFor(() => expect(lines()).toContain("OpenCTI –"), SLOW)
    await waitFor(() => expect(lines()).toContain(FULL), SLOW)
    expect(new Set(lines())).toEqual(new Set([FULL]))
    expect(new Set(on.cti.values())).toEqual(new Set([value]))
    const all = `${html()}\n${asked.join("\n")}`
    for (const v of [HIDDEN, SENSOR, HOST, TOKEN]) expect(all).not.toContain(v)
    expect(all).not.toMatch(MARKER)
  })

  it.each(pages)("%s: nothing at all without a server", async (_, url, load, _value, shown) => {
    await start({ token: null })
    await show(url, load)
    await waitFor(() => expect(text()).toContain(shown), SLOW)
    expect(lines()).toEqual([])
    expect(asked.filter((a) => a.includes("/api/opencti/"))).toEqual([])
  })

  it("the panel of an address has a link that doesn't show where it leads", async () => {
    await start()
    const { IpPanel } = await import("@/components/drill/ip-panel")
    await showNode(<IpPanel ip={ATTACKER} />)
    await waitFor(() => expect(text()).toContain("Reports 3"), SLOW)
    const link = screen.getByRole("link", { name: "Open in OpenCTI" })
    expect([link.getAttribute("href"), link.getAttribute("rel"), link.getAttribute("target")]).toEqual([`/api/opencti/open?id=${id(1)}`, "noopener noreferrer", "_blank"])
    expect(text()).toContain("The page that opens shows the server's address.")
    expect(html()).not.toContain(HOST)
  })

  it("so has the panel of an event with a file, but not one that is the operator's", async () => {
    await start()
    const { AddedContext } = await import("@/components/drill/context")
    await showNode(<AddedContext sha256={FILE} />)
    await waitFor(() => expect(text()).toContain("Reports 3"), SLOW)
    expect(screen.getByRole("link", { name: "Open in OpenCTI" })).toBeTruthy()
    cleanup()
    asked = []
    await showNode(<AddedContext sha256={"b2".repeat(32)} />)
    await waitFor(() => expect(asked.length).toBeGreaterThan(0), SLOW)
    await new Promise((r) => setTimeout(r, 300))
    expect(text()).not.toContain("OpenCTI")
  })

  it("the panel of a masked or non-public address has nothing of it", async () => {
    await start()
    const { IpPanel } = await import("@/components/drill/ip-panel")
    const { maskOut } = await import("@/lib/server/always-mask")
    for (const ip of [maskOut(HIDDEN), maskOut(SENSOR), "198.51.100.20"]) {
      await showNode(<IpPanel ip={ip} />)
      await waitFor(() => expect(text()).toContain("root"), SLOW)
      expect(text()).not.toContain("OpenCTI")
      cleanup()
    }
    expect(on.server.seen).toEqual([])
  })

  it("an entry without a valid ID has no link", async () => {
    await start()
    const answer = entry(1)
    on.cti.known = json({ data: { ...answer.data, stixCyberObservables: { edges: [{ node: { ...answer.data.stixCyberObservables.edges[0].node as object, id: "javascript:alert(1)" } }] } } })
    const { IpPanel } = await import("@/components/drill/ip-panel")
    await showNode(<IpPanel ip={ATTACKER} />)
    await waitFor(() => expect(text()).toContain("Reports 1"), SLOW)
    expect(screen.queryByRole("link", { name: "Open in OpenCTI" })).toBeNull()
    expect(html()).not.toContain("javascript:")
  })
})

describe("the card for the server", () => {
  const card = () => show("/settings", async () => (await import("@/components/opencti-card")).OpenctiCard)
  const button = (name: string) => screen.findByRole("button", { name }, SLOW)
  const field = (name: string) => screen.queryByLabelText<HTMLInputElement>(name)
  const fill = (name: string, value: string) => fireEvent.change(field(name)!, { target: { value } })

  it("takes both once, tests them, and then only says that they are there", async () => {
    await start({ token: null })
    await card()
    await waitFor(() => expect(text()).toContain("Server and token: Not set"), SLOW)
    expect(text()).toContain("may first have to be allowed there")
    for (const name of ["Server address", "API token"]) expect(field(name)).toMatchObject({ type: "password", autocomplete: "off", value: "" })
    fill("API token", TOKEN)
    expect(await button("Save and test")).toHaveProperty("disabled", true)
    fill("Server address", SERVER)
    fireEvent.click(await button("Save and test"))
    await waitFor(() => expect(text()).toContain("OpenCTI version: 7.261224.0"), SLOW)
    expect(text()).toContain("Server and token: Set")
    expect(text()).not.toContain("not tested")
    expect(field("API token")).toBeNull()
    expect(html()).not.toContain(TOKEN.slice(0, 8))
    expect(html()).not.toContain(HOST)

    // A new token for the same server.
    fireEvent.click(await button("Replace token or server"))
    expect(field("Server address")!.value).toBe("")
    expect(text()).toContain("Leave empty to keep the current server")
    fill("API token", "another-example-token")
    fireEvent.click(await button("Save and test"))
    await waitFor(() => expect(on.server.seen.at(-1)!.headers.authorization).toBe("Bearer another-example-token"), SLOW)
    expect(on.store.readSettings()!.address).toBe(SERVER)
    fireEvent.click(await button("Remove server and token"))
    await waitFor(() => expect(text()).toContain("Server and token: Not set"), SLOW)
    expect(on.own.sent.join("\n")).not.toMatch(new RegExp(`${TOKEN.slice(0, 8)}|another-example|${HOST.replaceAll(".", "\\.")}`))
  })

  it.each<[string, string, (o: WithOpencti) => void]>([
    ["AUTH_REQUIRED", "OpenCTI refused the token", (o) => (o.cti.first = refusal("AUTH_REQUIRED"))],
    ["IP_FORBIDDEN", "OpenCTI's own list of allowed addresses", (o) => (o.cti.first = refusal("IP_FORBIDDEN"))],
    ["a version", "This version of OpenCTI isn't supported", (o) => (o.cti.version = "6.9.4")],
    ["a private address", "The dashboard's own rule refuses this address", (o) => void o.client.setServer(TOKEN, "https://10.1.2.3")],
  ])("says what is wrong in words of its own: %s", async (_, wanted, change) => {
    await start()
    change(on)
    await on.client.testServer()
    await card()
    await waitFor(() => expect(text()).toContain(wanted), SLOW)
    expect(html()).not.toMatch(/Text of the other side|10\.1\.2\.3/)
  })

  it("says why nothing is sent, and when a token is about to expire", async () => {
    await start({ env: { DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED: "" } })
    on.store.writeSettings({ ...on.store.readSettings()!, expiresAt: Date.now() + 3 * DAY, version: "7.260224.0" })
    await card()
    await waitFor(() => expect(text()).toContain("Nothing is sent to OpenCTI, because:"), SLOW)
    expect(await button("Test connection")).toHaveProperty("disabled", true)
    expect(text()).toContain("7.260224.0 (not tested with this version)")
    expect(document.querySelector("p.text-destructive")!.textContent).toMatch(/^Token expires: .*in 3/)
    expect(html()).not.toMatch(/203\.0\.113/)
    expect(html()).not.toMatch(MARKER)
  })
})
