// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AppSidebar } from "@/components/app-sidebar"
import { DIAGRAMS } from "@/components/docs/diagrams"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { GLOSSARY, termAnchor } from "@/lib/docs/glossary"
import { CONCEPTS, HOWTOS } from "@/lib/docs/guide"
import { STAGES } from "@/lib/threads/stages"
import { SCRIPT, assertNoLiveMarkup } from "./payloads"

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/docs",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

import DocsPage from "@/app/docs/page"

let status = { enabled: true, ready: true }
let reply: () => Response
const calls: { url: string; body?: unknown }[] = []

beforeEach(() => {
  localStorage.setItem("lang", "en")
  window.location.hash = ""
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  status = { enabled: true, ready: true }
  reply = () => Response.json({ answer: "An answer", provider: "p", model: "m" })
  calls.length = 0
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    if (String(url) === "/api/docs/ask") return reply()
    return Response.json(String(url) === "/api/analyst/ask" ? status : {})
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const show = async () => {
  const r = render(<TooltipProvider><SidebarProvider><DocsPage /></SidebarProvider></TooltipProvider>)
  await act(async () => {})
  return r
}
// Not by role: working out the names of everything on this long page takes seconds.
const question = (c: HTMLElement) => c.querySelector('textarea[aria-label="Question"]')
const shown = (c: HTMLElement) => [...c.querySelectorAll("article[id^=term-]")].map((e) => e.id)

describe("diagrams", () => {
  it("render as SVG with a title and description, and load nothing", () => {
    const { container } = render(<>{Object.entries(DIAGRAMS).map(([id, D]) => <div key={id} data-id={id}><D /></div>)}</>)
    expect(fetch).not.toHaveBeenCalled()
    for (const box of container.querySelectorAll("[data-id]")) {
      const svg = box.querySelector("svg[role=img]")!
      expect(svg.querySelector("title")?.textContent).toBeTruthy()
      expect(svg.querySelector("desc")?.textContent).toBeTruthy()
      expect(svg.textContent).not.toMatch(/[\u3400-\u9fff]/)
    }
    expect(container.querySelector("image, img, script, iframe, foreignObject, [href], [src]")).toBeNull()
    expect(container.innerHTML.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(/https?:|url\((?!#)/)
  })
  it("show the real stages in order", () => {
    const { container } = render(<DIAGRAMS.stages />)
    expect([...container.querySelectorAll("[data-stage]")].map((e) => e.getAttribute("data-stage"))).toEqual([...STAGES])
  })
})

describe("/docs", () => {
  it("has every concept, guide and term, each with its anchor, and no dead anchor links", async () => {
    const { container } = await show()
    expect(shown(container).sort()).toEqual(GLOSSARY.map((e) => termAnchor(e.id)).sort())
    for (const id of [...CONCEPTS.map((c) => `concept-${c.id}`), ...HOWTOS.map((h) => `howto-${h.id}`)]) expect(document.getElementById(id), id).not.toBeNull()
    const ids = [...container.querySelectorAll("[id]")].map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const a of container.querySelectorAll("a[href^='#']")) expect(ids).toContain(a.getAttribute("href")!.slice(1))
    expect(container.textContent).not.toMatch(/[\u3400-\u9fff]/)
    for (const href of ["/sessions", "/artifacts", "/analyst", "/events"]) expect(container.querySelector(`ol a[href="${href}"]`), href).not.toBeNull()
  })

  it("searches the glossary, and a link to a hidden term shows it again", async () => {
    const { container } = await show()
    const box = container.querySelector('input[aria-label="Search the glossary"]')!
    fireEvent.change(box, { target: { value: "upx" } })
    expect(shown(container)).toEqual(["term-packed"])
    expect(screen.getByText(`1 of ${GLOSSARY.length} terms match`)).toBeTruthy()
    fireEvent.change(box, { target: { value: "zzzz" } })
    expect(shown(container)).toEqual([])
    expect(screen.getByText(/No term matches/)).toBeTruthy()

    window.location.hash = "#term-sha256"
    fireEvent(window, new HashChangeEvent("hashchange"))
    await waitFor(() => expect(shown(container)).toHaveLength(GLOSSARY.length))
    expect(document.getElementById("term-sha256")?.hasAttribute("data-marked")).toBe(true)
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  })

  it("asks with the question only, and shows the answer as plain text", async () => {
    reply = () => Response.json({ answer: SCRIPT, provider: "p", model: "m", clipped: true })
    const { container } = await show()
    await waitFor(() => expect(question(container)).not.toBeNull())
    fireEvent.change(question(container)!, { target: { value: "What is entropy?" } })
    fireEvent.click(screen.getByText("Ask"))
    await waitFor(() => expect(container.querySelector("[data-slot=answer]")).not.toBeNull())
    const answer = container.querySelector<HTMLElement>("[data-slot=answer]")!
    // The second one is for showing the question itself with its masks.
    expect(calls.filter((c) => c.body)).toEqual([{ url: "/api/docs/ask", body: { question: "What is entropy?" } }, { url: "/api/mask", body: { text: "What is entropy?" } }])
    expect(answer.textContent).toContain(SCRIPT)
    assertNoLiveMarkup(answer)
    expect(within(answer).getByText(/Only its beginning is shown/)).toBeTruthy()
    expect(screen.getByText(/may be wrong/)).toBeTruthy()
  })

  it.each([
    ["model_unavailable", undefined, "The model provider can't be reached right now. Try again later"],
    ["model_timeout", undefined, "The model took too long. Ask a shorter question, or try again later"],
    ["model_rate_limited", 7, "The model provider is limiting requests. Try again later (try again in 7 s)"],
    ["model_bad_reply", undefined, "The model's answer was empty or too long. Try rephrasing the question"],
    ["analysis_unavailable", undefined, "gideon can't read the stored analysis of this session or file"],
  ])("explains %s", async (code, retryAfter, message) => {
    reply = () => Response.json({ error: "x", code, retryAfter }, { status: 502 })
    const { container } = await show()
    await waitFor(() => expect(question(container)).not.toBeNull())
    fireEvent.change(question(container)!, { target: { value: "What is entropy?" } })
    fireEvent.click(screen.getByText("Ask"))
    await waitFor(() => expect(container.querySelector("[role=alert]")?.textContent).toBe(message))
  })

  it("shows a note instead of the chat when the analyst isn't set up", async () => {
    status = { enabled: false, ready: false }
    const { container } = await show()
    await waitFor(() => expect(container.textContent).toContain("Questions are off"))
    expect(question(container)).toBeNull()
  })

  it("is linked at the bottom of the sidebar", async () => {
    const { container } = render(<TooltipProvider><SidebarProvider><AppSidebar /></SidebarProvider></TooltipProvider>)
    await act(async () => {})
    const link = container.querySelector('[data-slot=sidebar-footer] a[href="/docs"]')
    expect(link?.textContent).toBe("Documentation")
    expect(link?.hasAttribute("data-active")).toBe(true)
  })
})
