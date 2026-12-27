// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm, plainMasks } from "@/lib/mask-ref"
import { IP, MARKER, PRIVATE, setup, USER, type Own } from "./always-mask-fixture"

// Pages on top of the real routes: the masks are there, the values are nowhere, and nothing
// in the page says whose they are.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/", replace: vi.fn(), push: vi.fn() }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: nav.push, replace: nav.replace, refresh: () => {}, prefetch: () => {} }),
}))

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const SLOW = { timeout: 20_000 }

let own: Own
let asked: string[]
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await setup()
  asked = []
  nav.replace.mockReset()
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    asked.push(String(url))
    return own.call(String(url), init)
  })
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})

async function token(value: string) {
  return encodeURIComponent(linkForm((await import("@/lib/server/always-mask")).maskOut(value)))
}
async function show(url: string, load: () => Promise<{ default: ComponentType }>) {
  window.history.replaceState(null, "", url)
  nav.path = url.split("?")[0]
  const { SidebarProvider } = await import("@/components/ui/sidebar")
  const { TooltipProvider } = await import("@/components/ui/tooltip")
  const { DrillProvider } = await import("@/components/drill/drill")
  const { default: Page } = await load()
  return render(<TooltipProvider><SidebarProvider><DrillProvider><Page /></DrillProvider></SidebarProvider></TooltipProvider>)
}
const fields = () => [...document.querySelectorAll<HTMLInputElement>("input, textarea")].map((f) => `${f.value}\n${f.placeholder}`).join("\n")
const visible = () => `${document.body.textContent}\n${fields()}`
const found = (text: string) => waitFor(() => expect(visible()).toContain(text), SLOW)
function expectClean() {
  // Links are URL-encoded, so they are read decoded as well.
  const links = [...document.querySelectorAll("[href]")].map((a) => decodeURIComponent(a.getAttribute("href")!)).join("\n")
  const all = [document.documentElement.outerHTML, fields(), links, document.title, window.location.href, ...asked, JSON.stringify(nav.replace.mock.calls)].join("\n").toLowerCase()
  for (const v of PRIVATE) expect(all).not.toContain(v.toLowerCase())
  expect(all).not.toMatch(MARKER)
  // A reference is never what a person reads.
  expect(visible()).not.toMatch(/m:[\w-]{19}/)
}

describe("pages", () => {
  it("Events", async () => {
    await show("/events?range=all", () => import("@/app/events/page"))
    await found("***.***.***.91")
    await found("****:…:9c3e")
    expectClean()
  })

  it("Events with filters from a link", async () => {
    await show(`/events?range=all&ip=${await token(IP)}&user=${await token(USER)}`, () => import("@/app/events/page"))
    await waitFor(() => expect(document.querySelector('[title="…yops"], [title*="yops"]')).toBeTruthy(), SLOW)
    await found("***.***.***.91")
    expectClean()
  })

  it("Sessions, and the thread of one address", async () => {
    await show("/sessions?range=all", () => import("@/app/sessions/page"))
    await found("***.***.***.91")
    expectClean()
    cleanup()
    await show(`/sessions?range=all&ip=${await token(IP)}`, () => import("@/app/sessions/page"))
    await waitFor(() => expect(document.querySelector("h2")?.textContent).toContain("***.***.***.91"), SLOW)
    expectClean()
  })

  it("Overview", async () => {
    await show("/?range=all", () => import("@/app/page"))
    await found("***.***.***.91")
    expectClean()
  })

  it("the lists on Core config", async () => {
    await show("/settings", async () => {
      const { MaskingCard } = await import("@/components/masking-card")
      return { default: MaskingCard }
    })
    await found("IP addresses: 2 · Mask-only IP addresses: 0 · Hostname: 1 · Username: 1")
    await found("Also masked: shared addresses 100.64.0.0/10 · 1 purge identifier(s) · 1 from the environment")
    fireEvent.click(screen.getByRole("button", { name: "Show identifiers" }))
    await found("…yops")
    expectClean()
  })
})

describe("the chat with the analyst", () => {
  it.each([["an answer", 200], ["an error", 502]])("shows the question with its masks, with %s", async (_, status) => {
    const real = globalThis.fetch
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      // gideon, as the route asks it. No model is asked.
      if (String(url).startsWith("http://127.0.0.1:2114/")) return Response.json(status === 200 ? { answer: `\\x31${IP} again`, provider: "p", model: "m" } : { error: `no route to ${IP}` }, { status })
      return real(url, init)
    })
    await show("/analyst", () => import("@/app/analyst/page"))
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Question" }, SLOW)
    fireEvent.change(box, { target: { value: `Who is word_${IP}_80?` } })
    fireEvent.click(screen.getByRole("button", { name: "Ask" }))
    const reads = (text: string) => waitFor(() => expect(plainMasks(visible())).toContain(text), { timeout: 5_000 })
    await reads("Who is word_***.***.***.91_80?")
    if (status === 200) await reads("\\x31***.***.***.91 again")
    else {
      await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), SLOW)
      fireEvent.change(box, { target: { value: "" } }) // what is being typed stays as it is
    }
    expectClean()
  })
})

describe("the search box", () => {
  it("puts a reference in the URL for a value, and shows its mask", async () => {
    await show("/events?range=all", () => import("@/app/events/page"))
    const box = screen.getByRole("searchbox") as HTMLInputElement
    fireEvent.change(box, { target: { value: IP } })
    fireEvent.keyDown(box, { key: "Enter" })
    await waitFor(() => expect(box.value).toContain("***.***.***.91"), SLOW)
    const last = nav.replace.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("q=")).at(-1)!
    expect(last).toContain(`q=${await token(IP)}`)
    await waitFor(() => expect(asked.some((u) => u.startsWith("/api/events?") && u.includes("q=m%3A"))).toBe(true), SLOW)
    expectClean()

    fireEvent.click(screen.getAllByRole("button", { name: "Clear search" })[0])
    expect(box.value).toBe("")
  })

  it("does not search when the server can't say what is safe", async () => {
    await show("/events?range=all", () => import("@/app/events/page"))
    const before = nav.replace.mock.calls.length
    const real = globalThis.fetch
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (String(url) === "/api/mask" ? Promise.resolve(Response.json({ error: "x" }, { status: 500 })) : real(url, init)))
    const box = screen.getByRole("searchbox") as HTMLInputElement
    fireEvent.change(box, { target: { value: IP } })
    fireEvent.keyDown(box, { key: "Enter" })
    await new Promise((r) => setTimeout(r, 600))
    expect(nav.replace.mock.calls.slice(before).filter((c) => String(c[0]).includes("q="))).toEqual([])
    expect(asked.join("\n")).not.toContain(IP)
  })
})
