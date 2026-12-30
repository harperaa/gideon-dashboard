// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ComponentType, ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MARKER } from "./always-mask-fixture"
import { json, KEY, pub, pulses, SENSOR, withOtx, type WithOtx } from "./otx-util"
import { ev, iso } from "./thread-events"

// The counts on the pages, and the card for the key, on top of the real routes and the stand-in.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const SLOW = { timeout: 20_000 }

const ATTACKER = pub(1)
const HIDDEN = pub(9)
const at = Date.now() - 20 * 60_000
const EVENTS = [ATTACKER, HIDDEN, SENSOR, "198.51.100.20"].map((SourceIp, i) => ev({ DateTime: iso(at + i * 1000), ID: `s-${i}`, SourceIp, User: "root", Command: "id" }))
const HOSTILE = ["<img src=x onerror=alert(1)>", "[click](https://example.com/x) **bold**", "right \u202eto left\u0007", "https://example.com/y", "in\u200bside a word"]

let on: WithOtx
let asked: string[]
beforeEach(() => {
  asked = []
  // Pages look for missing counts every 10 s.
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

async function start(options: Parameters<typeof withOtx>[0] = {}) {
  on = await withOtx({ events: EVENTS, lists: { ips: [HIDDEN] }, ...options })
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
const counts = () => [...document.querySelectorAll("[data-slot=otx]")].map((e) => e.querySelector("[aria-hidden]")!.textContent)
const text = () => document.body.textContent!

describe("a count", () => {
  it("has a text for every state, which a screen reader gets with its meaning", async () => {
    await start()
    const { PulseCount } = await import("@/components/otx")
    const now = Date.now()
    await showNode(<>
      <PulseCount pulses={{ count: 1234, at: now }} />
      <PulseCount pulses={{ count: 0, at: now }} />
      <PulseCount pulses={{ count: null }} />
      <PulseCount pulses={{ count: null, at: now }} />
      <PulseCount pulses={{ count: 5, at: now - 3 * 24 * 60 * 60_000, old: true, falsePositive: true, whitelisted: true }} />
      <PulseCount pulses={undefined} />
    </>)
    expect(counts()).toEqual(["OTX 1,234", "OTX 0", "OTX –", "OTX –", expect.stringMatching(/^OTX 5 \(3 ?d.* ago\)$/)])
    const read = [...document.querySelectorAll(".sr-only")].map((e) => e.textContent)
    expect(read).toContain("OTX –: This IP has not been looked up at OTX yet")
    expect(read.some((r) => r!.startsWith("OTX –: OTX gave no valid number"))).toBe(true)
    expect(read.some((r) => r!.includes("can't be looked up again"))).toBe(true)
    expect(text()).toContain("Known false positive")
    expect(text()).toContain("Whitelisted")
  })
})

describe("on the pages", () => {
  const pages: [string, string, () => Promise<ComponentType>][] = [
    ["Events", "/events?range=all", async () => (await import("@/app/events/page")).default],
    ["Attackers", "/sessions?range=all", async () => (await import("@/app/sessions/page")).default],
    ["Sessions", "/sessions?range=all&view=sessions", async () => (await import("@/app/sessions/page")).default],
    ["Attacker thread", `/sessions?range=all&ip=${ATTACKER}`, async () => (await import("@/app/sessions/page")).default],
  ]
  it.each(pages)("%s: one for the public address, and none for the others", async (_, url, load) => {
    await start()
    await show(url, load)
    await waitFor(() => expect(counts()).toContain("OTX –"), SLOW)
    // It fills in by itself.
    await waitFor(() => expect(counts()).toContain("OTX 3"), SLOW)
    expect(counts().length).toBe(1)
    expect(on.otx.asked()).toEqual([ATTACKER])
    const all = `${document.documentElement.outerHTML}\n${asked.join("\n")}`
    for (const v of [HIDDEN, SENSOR]) expect(all).not.toContain(v)
    expect(all).not.toMatch(MARKER)
  })

  it.each(pages)("%s: nothing at all without a key", async (_, url, load) => {
    await start({ key: null })
    await show(url, load)
    await waitFor(() => expect(text()).toContain(ATTACKER), SLOW)
    expect(counts()).toEqual([])
    expect(asked.filter((a) => a.includes("/api/otx/"))).toEqual([])
  })

  it.each(pages.slice(0, 3).flatMap((page) => [KEY, null].map((key) => [...page, key] as const)))("%s: a source that is a name of a property elsewhere breaks nothing (%#)", async (_, url, load, key) => {
    const odd = ["constructor", "__proto__", "toString"].map((SourceIp, i) => ev({ DateTime: iso(at + i * 1000), ID: `odd-${i}`, SourceIp, User: "root", Command: "id" }))
    await start({ key, events: [...EVENTS, ...odd] })
    await show(url, load)
    await waitFor(() => expect(text()).toContain("constructor"), SLOW)
    expect(counts()).toHaveLength(key ? 1 : 0)
  })

  it("the panel of an address: names as plain text, and one link", async () => {
    await start()
    on.otx.reply = json(pulses(40, HOSTILE))
    const { IpPanel } = await import("@/components/drill/ip-panel")
    await showNode(<IpPanel ip={ATTACKER} />)
    await waitFor(() => expect(text()).toContain("OTX pulses: 40"), SLOW)
    expect(text()).toContain(HOSTILE[0])
    expect(text()).toContain(HOSTILE[1])
    expect(text()).toContain("right to left")
    expect(text()).toContain("36 more") // the last one isn't kept
    expect(text()).not.toMatch(/[\u202e\u0007\u200b]|side a word/)
    expect(document.querySelector("img")).toBeNull()
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a[href^=http]")]
    expect(links.map((a) => [a.getAttribute("href"), a.rel, a.target])).toEqual([[`https://otx.alienvault.com/indicator/ip/${ATTACKER}`, "noopener noreferrer", "_blank"]])
  })

  it("the panel of a masked or non-public address: no count and no link", async () => {
    await start()
    const { IpPanel } = await import("@/components/drill/ip-panel")
    const { maskOut } = await import("@/lib/server/always-mask")
    for (const ip of [maskOut(HIDDEN), maskOut(SENSOR), "198.51.100.20"]) {
      await showNode(<IpPanel ip={ip} />)
      await waitFor(() => expect(asked.at(-1)).toBeTruthy(), SLOW)
      await waitFor(() => expect(text()).toContain("root"), SLOW)
      expect(text()).not.toContain("OTX")
      expect(document.querySelector("a[href*=alienvault]")).toBeNull()
      cleanup()
    }
    expect(on.otx.seen).toEqual([])
  })
})

describe("the card for the key", () => {
  const card = () => show("/settings", async () => (await import("@/components/otx-card")).OtxCard)
  const button = (name: string) => screen.findByRole("button", { name }, SLOW)
  const field = () => screen.queryByLabelText<HTMLInputElement>("OTX API Key")

  it("takes the key once, and then only says that there is one", async () => {
    await start({ key: null })
    await card()
    await waitFor(() => expect(text()).toContain("API Key: Not set"), SLOW)
    expect(field()).toMatchObject({ type: "password", autocomplete: "off", value: "" })
    fireEvent.change(field()!, { target: { value: KEY } })
    fireEvent.click(await button("Save key"))
    await waitFor(() => expect(text()).toContain("API Key: Set"), SLOW)
    expect(field()).toBeNull()
    fireEvent.click(await button("Test key"))
    await waitFor(() => expect(on.otx.seen.map((r) => r.url)).toEqual(["/api/v1/users/me"]), SLOW)
    fireEvent.click(await button("Replace key"))
    expect(field()!.value).toBe("")
    fireEvent.click(await button("Cancel"))
    expect(field()).toBeNull()
    expect(document.documentElement.outerHTML).not.toContain(KEY.slice(0, 8))
    expect(on.own.sent.join("\n")).not.toContain(KEY.slice(0, 8))
    fireEvent.click(await button("Remove key"))
    await waitFor(() => expect(text()).toContain("API Key: Not set"), SLOW)
  })

  it("says in plain words why nothing is sent, without a value", async () => {
    await start({ env: { DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED: "", DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.0/99" } })
    on.saveLists({ maskOnlyIps: [] })
    await card()
    await waitFor(() => expect(text()).toContain("Nothing is sent to OTX, because:"), SLOW)
    expect(text()).toContain("DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true")
    expect(text()).toContain("The masking list has no address of the sensor")
    expect(text()).toContain("has an invalid entry")
    expect(await button("Test key")).toHaveProperty("disabled", true)
    expect(document.documentElement.outerHTML).not.toMatch(/203\.0\.113/)
    expect(document.documentElement.outerHTML).not.toMatch(MARKER)
  })

  it("warns of entries that look like a mistyped address, with their source and number", async () => {
    await start({ env: { DASHBOARD_OWNER_IDENTIFIERS: `${pub(191)},203.0.113.999` }, lists: { hostnames: ["203.O.113.9", "203.0.113", "host.example.com"] }, purge: "strings:\n  - 203.0.113.256\n" })
    await card()
    await waitFor(() => expect(text()).toContain("Some entries look like a mistyped IP address, so the address that was meant isn't masked:"), SLOW)
    expect(text()).toContain("In the server's environment: 1. Nothing is sent to OTX until it is corrected.")
    expect(text()).toContain("Always masked values: 2")
    expect(text()).toContain("In the file with the purge identifiers: 1")
    expect(document.documentElement.outerHTML).not.toMatch(/203\.[0O]/)
    vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", pub(191))
    on.saveLists({ hostnames: ["host.example.com"] })
    fireEvent.click(await button("Remove key"))
    await waitFor(() => expect(text()).not.toContain("In the server's environment"), SLOW)
    expect(text()).not.toContain("Always masked values")
    expect(text()).toContain("In the file with the purge identifiers: 1")
  })

  it("says that the key was refused", async () => {
    await start()
    on.otx.reply = json("", 401)
    await on.client.testKey()
    await card()
    await waitFor(() => expect(text()).toContain("OTX refused this key, so lookups are paused."), SLOW)
  })
})
