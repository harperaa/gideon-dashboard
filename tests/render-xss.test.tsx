// @vitest-environment jsdom
import type { ReactNode } from "react"
import { renderToString } from "react-dom/server"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BarList } from "@/components/overview/bar-list"
import { ProtocolBadge } from "@/components/protocol-badge"
import { protocolColor } from "@/lib/protocols"
import type { HistoryEntry } from "@/lib/alerts/types"
import { ATTR_BREAK, CSV_FORMULA, JS_URL, PAYLOADS, SCRIPT, assertNoLiveMarkup, evilEvent } from "./payloads"

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

// Serve canned API responses (as the dashboard API would relay them from the log).
function mockApi(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname
      const body = routes[path]
      if (body === undefined) return new Response(JSON.stringify({ error: "not found" }), { status: 404 })
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
    }),
  )
}

/** Pages need the providers the root layout normally supplies. */
function renderPage(page: ReactNode) {
  return render(
    <TooltipProvider>
      <SidebarProvider>{page}</SidebarProvider>
    </TooltipProvider>,
  )
}

/** Every payload is visible verbatim as text, and appears in HTML only in escaped form. */
function expectEscapedText(root: HTMLElement, payloads: string[] = PAYLOADS) {
  const text = root.textContent ?? ""
  for (const p of payloads) expect(text).toContain(p)
  const html = root.innerHTML
  expect(html).not.toContain("<script>alert(1)</script>")
  expect(html).not.toMatch(/<img[\s>]/i)
  if (payloads.includes(SCRIPT)) expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
  assertNoLiveMarkup(root)
}

beforeEach(() => {
  localStorage.setItem("lang", "en")
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("checker sanity", () => {
  it("detects markup when a payload IS injected as HTML (negative control)", () => {
    for (const p of [SCRIPT, `<a title="${ATTR_BREAK}">x</a>`, `<a href="${JS_URL}">x</a>`]) {
      const { container } = render(<div dangerouslySetInnerHTML={{ __html: p }} />)
      expect(() => assertNoLiveMarkup(container)).toThrow()
      cleanup()
    }
  })
})

describe("events page", () => {
  it("renders attacker-controlled event fields as inert text in the table and detail sheet", async () => {
    const { default: EventsPage } = await import("@/app/events/page")
    const events = [
      evilEvent(),
      evilEvent({ ID: "2", Protocol: "HTTP", HTTPMethod: ATTR_BREAK, RequestURI: JS_URL, Command: "" }),
      evilEvent({ ID: "3", Command: "", User: CSV_FORMULA, Password: SCRIPT }),
      evilEvent({ ID: "4", Command: "", User: "", Password: "", Msg: JS_URL, Protocol: ATTR_BREAK }),
    ]
    mockApi({ "/api/events": { source: "log", total: events.length, items: events, nextCursor: null } })

    renderPage(<EventsPage />)
    const table = await screen.findByRole("table")
    await waitFor(() => expect(within(table).getAllByRole("row").length).toBe(events.length + 1))

    // Table: summary cell and its title attribute keep the payload as plain text.
    expectEscapedText(table, [SCRIPT, ATTR_BREAK, JS_URL, CSV_FORMULA])
    const titled = table.querySelectorAll("[title]")
    expect([...titled].map((e) => e.getAttribute("title"))).toContain(`$ ${SCRIPT}`)
    expect([...titled].map((e) => e.getAttribute("title"))).toContain(`${ATTR_BREAK} ${JS_URL}`)

    // Detail sheet shows every field (including HeadersMap/Metadata objects).
    await act(async () => {
      fireEvent.click(within(table).getAllByRole("row")[1])
    })
    const dialog = await screen.findByRole("dialog")
    expectEscapedText(dialog)
    expect(dialog.textContent).toContain(`"Referer": [\n    "${JS_URL}"\n  ]`)
    // No link is ever made from a log value.
    expect(dialog.querySelectorAll("a")).toHaveLength(0)
    assertNoLiveMarkup(document.body)
  })
})

describe("overview bar lists", () => {
  const items = PAYLOADS.map((key, i) => ({ key, count: 10 - i }))
  const hrefFor = (k: string) => `/events?q=${encodeURIComponent(k)}&range=24h`

  it("server-renders log values escaped, with links only to /events", () => {
    const html = renderToString(<BarList title="Top" items={items} hrefFor={hrefFor} colorFor={protocolColor} />)
    expect(html).not.toContain("<script>")
    expect(html).not.toMatch(/<img[\s>]/i)
    expect(html).not.toMatch(/href="\s*javascript:/i)
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
    expect(html).toContain("&quot;&gt;&lt;img src=x onerror=alert(1)&gt;")
    for (const href of html.match(/href="[^"]*"/g) ?? []) expect(href).toMatch(/^href="\/events\?q=/)
  })

  it("renders in the DOM as text; javascript: keys stay in the query string", () => {
    const { container } = render(<BarList title="Top" items={items} hrefFor={hrefFor} />)
    expectEscapedText(container)
    const links = [...container.querySelectorAll("a")]
    expect(links).toHaveLength(PAYLOADS.length)
    for (const a of links) {
      const url = new URL(a.href)
      expect(url.protocol).toBe("http:")
      expect(url.pathname).toBe("/events")
    }
    expect(links.map((a) => new URL(a.href).searchParams.get("q"))).toEqual(PAYLOADS)
  })

  it("protocol colours only come from the fixed palette", () => {
    for (const p of [...PAYLOADS, "__proto__", "constructor", "toString", "red;background:url(//evil)"]) {
      expect(protocolColor(p)).toBe("var(--muted-foreground)")
    }
    expect(protocolColor("ssh")).toBe("var(--chart-2)")
    const { container } = render(<ProtocolBadge protocol={ATTR_BREAK} />)
    expectEscapedText(container, [ATTR_BREAK])
    expect(container.querySelector("[style]")?.getAttribute("style")).toBe("background: var(--muted-foreground);")
  })
})

describe("alerts history", () => {
  it("renders fired group keys and delivery errors as text", async () => {
    const { default: AlertsPage } = await import("@/app/alerts/page")
    const history: HistoryEntry[] = [
      {
        id: "h1",
        at: "2026-12-19T10:00:00Z",
        ruleId: "r1",
        ruleName: "brute force",
        severity: "critical",
        window: "1h",
        thresholdOp: "gte",
        threshold: 1,
        groupBy: "SourceIp",
        groups: PAYLOADS.map((key) => ({ key, count: 3 })),
        deliveries: [{ channelId: "c1", channelName: "slack", ok: false, error: `HTTP 500: ${SCRIPT}` }],
      },
    ]
    mockApi({ "/api/alerts": { rules: [], channels: [], status: {} }, "/api/alerts/history": history })

    renderPage(<AlertsPage />)
    const tab = await screen.findByRole("tab", { name: /history/i })
    await act(async () => {
      fireEvent.click(tab)
    })
    const table = await screen.findByRole("table")
    await waitFor(() => expect(table.textContent).toContain(SCRIPT))
    expectEscapedText(table)
    expect(table.querySelector(`[title="HTTP 500: ${SCRIPT}"]`)).not.toBeNull()
  })
})
