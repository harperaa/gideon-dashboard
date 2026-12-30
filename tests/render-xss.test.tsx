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
import type { IpProfile, SessionDetail, Stats } from "@/lib/types"
import { useDrill, type DrillApi } from "@/components/drill/drill"
import { ATTR_BREAK, BINARY, BINARY_SHOWN, CSV_FORMULA, JS_URL, PAYLOADS, SCRIPT, assertNoLiveMarkup, evilEvent } from "./payloads"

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

/**
 * The geo-data attribution links (fixed text and URL, never built from data), each checked
 * to open in a new tab without opener or referrer.
 */
function geoAttributionLinks(root: ParentNode): HTMLAnchorElement[] {
  const links = [...root.querySelectorAll<HTMLAnchorElement>('a[href^="https://db-ip.com"]')]
  for (const a of links) {
    expect(a.getAttribute("href")).toBe("https://db-ip.com")
    expect(a.getAttribute("target")).toBe("_blank")
    expect(a.getAttribute("rel")).toBe("noopener noreferrer")
    expect(a.textContent).toBe("DB-IP")
    expect(a.children).toHaveLength(0) // text only: no image or logo
  }
  return links
}
const otherLinks = (root: ParentNode) => [...root.querySelectorAll<HTMLAnchorElement>("a")].filter((a) => !a.href.startsWith("https://db-ip.com"))

/** URLs requested through the mocked fetch since the last unstub. */
function requestedUrls(): URL[] {
  const f = globalThis.fetch as unknown as { mock?: { calls: unknown[][] } }
  return (f.mock?.calls ?? []).map((c) => new URL(String(c[0]), "http://localhost"))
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

// ---- drill-down drawers, replay, overview panels and tooltips ---------------------

const EVIL_GEO = { country: ATTR_BREAK.slice(0, 8), countryName: SCRIPT, city: ATTR_BREAK, lat: 10, lon: 20, asn: SCRIPT.slice(0, 16), org: JS_URL }

/** Opens one drill-down from a button inside the provider (as the pages do). */
function DrillOpener({ open }: { open: (d: DrillApi) => void }) {
  const d = useDrill()
  return (
    <button type="button" onClick={() => open(d)}>
      open
    </button>
  )
}
async function openDrill(open: (d: DrillApi) => void) {
  const { DrillProvider } = await import("@/components/drill/drill")
  renderPage(
    <DrillProvider>
      <DrillOpener open={open} />
    </DrillProvider>,
  )
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "open" }))
  })
  return screen.findByRole("dialog")
}

describe("IP drawer", () => {
  it("renders the attacker profile (geo, sessions, credentials, commands, paths, UAs) as text", async () => {
    const profile: IpProfile = {
      ip: ATTR_BREAK,
      geo: EVIL_GEO,
      total: 4,
      firstSeen: "2026-12-18T10:00:00Z",
      lastSeen: "2026-12-19T10:00:00Z",
      truncated: false,
      protocols: [{ key: ATTR_BREAK, count: 2 }, { key: "SSH-LLM", count: 2 }],
      services: [{ key: SCRIPT, count: 4 }],
      serviceKinds: { [SCRIPT]: ATTR_BREAK },
      credentials: [{ user: ATTR_BREAK, password: CSV_FORMULA, count: 2 }],
      commands: [{ key: SCRIPT, count: 2 }],
      uris: [{ key: JS_URL, count: 1 }],
      userAgents: [{ key: SCRIPT, count: 1 }],
      clients: [{ key: ATTR_BREAK, count: 1 }],
      sessions: [{ id: SCRIPT, protocol: ATTR_BREAK, service: SCRIPT, user: CSV_FORMULA, start: "2026-12-19T09:00:00Z", end: "2026-12-19T09:05:00Z", events: 3, commands: 1 }],
      daily: [{ t: Date.parse("2026-12-19T00:00:00Z"), count: 4 }],
      recent: [evilEvent(), evilEvent({ ID: "2", Protocol: "HTTP", Command: "" })],
    }
    mockApi({ "/api/insights/ip": profile })
    const dialog = await openDrill((d) => d.openIp(ATTR_BREAK))
    await waitFor(() => expect(dialog.textContent).toContain(CSV_FORMULA))
    expectEscapedText(dialog)
    // Links only ever go to the events and sessions pages, with the value in the query string
    // (plus the fixed geo-data attribution, shown because this IP has a geo entry).
    expect(geoAttributionLinks(dialog)).toHaveLength(1)
    for (const a of otherLinks(dialog)) {
      const url = new URL(a.href)
      expect(url.protocol).toBe("http:")
      expect(["/events", "/sessions"]).toContain(url.pathname)
    }
    assertNoLiveMarkup(document.body)
  })
})

describe("session replay", () => {
  it("replays commands, outputs and credentials as inert text", async () => {
    const events = [
      evilEvent({ Status: "Start", Command: "", CommandOutput: "" }),
      evilEvent(),
      evilEvent({ Command: `${ATTR_BREAK}; ${JS_URL}`, CommandOutput: CSV_FORMULA }),
      evilEvent({ Status: "End", Command: "", CommandOutput: "" }),
    ]
    const detail: SessionDetail = {
      id: SCRIPT,
      ip: ATTR_BREAK,
      geo: EVIL_GEO,
      protocol: "SSH-LLM",
      service: SCRIPT,
      user: ATTR_BREAK,
      password: CSV_FORMULA,
      client: SCRIPT,
      start: events[0].DateTime,
      end: events[3].DateTime,
      events,
    }
    mockApi({ "/api/insights/session": detail })
    const dialog = await openDrill((d) => d.openSession(SCRIPT))
    await waitFor(() => expect(dialog.textContent).toContain(`${ATTR_BREAK}; ${JS_URL}`))
    expectEscapedText(dialog)
    expect(geoAttributionLinks(dialog)).toHaveLength(1)
    for (const a of otherLinks(dialog)) expect(["/events", "/sessions"]).toContain(new URL(a.href).pathname)
    assertNoLiveMarkup(document.body)
  })
})

describe("geo data attribution", () => {
  const mapStats = (geoLoaded: boolean | undefined, withData: boolean): Stats =>
    ({
      source: "log",
      logFile: "",
      range: "24h",
      geoLoaded,
      extra: {
        countries: withData ? [{ key: "XA", count: 3, label: "Eastmarch" }] : [],
        countryCounts: withData ? [{ key: "XA", count: 3, label: "Eastmarch" }] : [],
        asns: [],
        mapPoints: withData ? [{ ip: "203.0.113.7", count: 3, lat: 10, lon: 20, country: "XA", countryName: "Eastmarch", city: "" }] : [],
      },
    }) as unknown as Stats

  async function renderMap(stats: Stats) {
    const { AttackMap } = await import("@/components/overview/attack-map")
    const { DrillProvider } = await import("@/components/drill/drill")
    return renderPage(
      <DrillProvider>
        <AttackMap stats={stats} />
      </DrillProvider>,
    )
  }

  it("shows a plain attribution link on the map when geo data is loaded", async () => {
    const { container } = await renderMap(mapStats(true, true))
    expect(container.textContent).toContain("IP Geolocation by DB-IP")
    expect(geoAttributionLinks(container)).toHaveLength(1)
    assertNoLiveMarkup(container)
  })

  it("hides it on the map when no geo data is loaded", async () => {
    for (const stats of [mapStats(false, false), mapStats(undefined, false)]) {
      const { container, unmount } = await renderMap(stats)
      expect(container.textContent).toContain("No geo data configured")
      expect(container.textContent).not.toContain("DB-IP")
      expect(geoAttributionLinks(container)).toHaveLength(0)
      unmount()
    }
  })

  it("hides it on the map when geo is loaded but this view has nothing to show", async () => {
    const { container } = await renderMap(mapStats(true, false))
    expect(container.textContent).not.toContain("No geo data configured")
    expect(container.textContent).not.toContain("DB-IP")
  })

  it("shows it in the IP drawer only for an IP with geo data", async () => {
    const { GeoLine } = await import("@/components/drill/parts")
    const { container, rerender } = render(<GeoLine geo={{ country: "XA", countryName: "Eastmarch", city: "", asn: "AS64500", org: "Example Net" }} />)
    expect(container.textContent).toContain("IP Geolocation by DB-IP")
    expect(geoAttributionLinks(container)).toHaveLength(1)
    rerender(<GeoLine geo={null} />)
    expect(container.textContent).toBe("")
  })
})

describe("event drawer", () => {
  it("shows every field of one event as text, with no links", async () => {
    const dialog = await openDrill((d) => d.openEvent(evilEvent({ Kind: ATTR_BREAK })))
    expectEscapedText(dialog)
    expect(dialog.querySelectorAll("a")).toHaveLength(0)
    // The derived kind is not presented as a log field.
    expect([...dialog.querySelectorAll("dt")].map((e) => e.textContent)).not.toContain("Kind")
  })
})

describe("artifacts and download URLs", () => {
  const URLS = [JS_URL, "http://192.0.2.1/a", `http://192.0.2.1/\u202e\u0007${SCRIPT}`]
  const URLS_SHOWN = [JS_URL, "http://192.0.2.1/a", `http://192.0.2.1/\\u{202e}\\x07${SCRIPT}`]
  const HASH = "ab".repeat(32)
  const evilFile = (over: Parameters<typeof evilEvent>[0] = {}) =>
    evilEvent({
      Status: "Stateless", Command: "", CommandOutput: "", Msg: "Artifact captured",
      Artifact: { SHA256: HASH, MD5: JS_URL, SSDeep: ATTR_BREAK, Size: 2048, MimeType: SCRIPT, Source: "http://192.0.2.1/a", Truncated: true, Stored: false, Link: JS_URL },
      ...over,
    })
  /** The text is there, and nothing around it can be followed. */
  const expectNoAnchors = (root: ParentNode) => {
    expect(root.querySelectorAll("a, [href], [role=link]")).toHaveLength(0)
    assertNoLiveMarkup(root)
  }
  const urlLists = (root: ParentNode) => [...root.querySelectorAll("[data-slot=artifact-urls]")]

  it("event view: URLs are escaped text without an anchor", async () => {
    mockApi({ "/api/artifacts": { items: [] } })
    const dialog = await openDrill((d) => d.openEvent(evilEvent({ ArtifactURLs: URLS })))
    const [list] = urlLists(dialog)
    expect([...list.children].map((li) => li.textContent)).toEqual(URLS_SHOWN)
    expectNoAnchors(dialog)
  })

  it("event view: shows the files joined by ID, without applying the search", async () => {
    mockApi({ "/api/artifacts": { items: [evilFile()] } })
    const dialog = await openDrill((d) => d.openEvent(evilEvent({ Protocol: "HTTP", Status: "Stateless", ID: "req-1" })))
    await waitFor(() => expect(dialog.querySelector("[data-slot=artifact]")?.textContent).toContain(HASH))
    const join = requestedUrls().find((u) => u.pathname === "/api/artifacts")!
    expect(join.searchParams.get("session")).toBe("req-1")
    expect(join.searchParams.has("q")).toBe(false)
    expectNoAnchors(dialog)
  })

  it("event view: an artifact shows its request, its hashes with copy buttons, and unknown fields as text", async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    mockApi({ "/api/events": { items: [evilEvent({ Protocol: "HTTP", Status: "Stateless", Command: "", HTTPMethod: "POST", RequestURI: JS_URL }), evilFile()] } })
    const dialog = await openDrill((d) => d.openEvent(evilFile()))
    await waitFor(() => expect(dialog.textContent).toContain(`POST ${JS_URL}`))
    const card = dialog.querySelector<HTMLElement>("[data-slot=artifact]")!
    for (const s of [HASH, "2.0 KB", SCRIPT, "Truncated", "Not stored", `Link${JS_URL}`]) expect(card.textContent).toContain(s)
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Copy SHA256" }))
    })
    expect(writeText).toHaveBeenCalledWith(HASH)
    expectNoAnchors(dialog)
  })

  it("event view: malformed fields fall back to raw text", async () => {
    mockApi({ "/api/artifacts": { items: [] } })
    const dialog = await openDrill((d) => d.openEvent(evilEvent({ Artifact: [SCRIPT], ArtifactURLs: { u: JS_URL } })))
    expect(dialog.textContent).toContain(`"u": "${JS_URL}"`)
    expect(urlLists(dialog)).toHaveLength(0)
    expectNoAnchors(dialog)
  })

  it("session view: URLs and files are text outside the row's button", async () => {
    const events = [evilFile(), evilEvent({ ArtifactURLs: URLS })]
    const detail: SessionDetail = {
      id: "s", ip: "203.0.113.5", geo: null, protocol: "SSH", service: "x", user: "", password: "", client: "",
      start: events[0].DateTime, end: events[1].DateTime, events,
    }
    mockApi({ "/api/insights/session": detail })
    const dialog = await openDrill((d) => d.openSession("s"))
    await waitFor(() => expect(urlLists(dialog)).toHaveLength(1))
    const list = urlLists(dialog)[0]
    expect([...list.children].map((li) => li.textContent)).toEqual(URLS_SHOWN)
    expect(list.closest("button, a")).toBeNull()
    expect(dialog.querySelector("[data-slot=artifact]")?.textContent).toContain(HASH)
    expect(dialog.querySelector("button button")).toBeNull()
    expectNoAnchors(dialog.querySelector("ol")!) // the header links to the events page
    assertNoLiveMarkup(document.body)
  })

  it("artifacts page: every field is text, and headers sort on the server", async () => {
    const { default: ArtifactsPage } = await import("@/app/artifacts/page")
    mockApi({ "/api/artifacts": { source: "log", total: 2, items: [evilFile(), evilEvent({ Artifact: null })], nextCursor: null } })
    renderPage(<ArtifactsPage />)
    const table = await screen.findByRole("table")
    await waitFor(() => expect(table.textContent).toContain(HASH.slice(0, 16)))
    expect(table.textContent).toContain("http://192.0.2.1/a")
    expectEscapedText(table, [SCRIPT])
    expectNoAnchors(table)
    await act(async () => {
      fireEvent.click(within(table).getByRole("button", { name: "Size" }))
    })
    await waitFor(() => expect(requestedUrls().some((u) => u.searchParams.get("sort") === "size" && u.searchParams.get("dir") === "desc")).toBe(true))
  })
})

describe("analysis, enrichment and answers", () => {
  const HOSTILE = `http://192.0.2.1/\u202e\u0007${SCRIPT}`
  const SHOWN = `http://192.0.2.1/\\u{202e}\\x07${SCRIPT}`
  const Analysis = {
    Status: "ok", Summary: SCRIPT, Intent: JS_URL, Risk: ATTR_BREAK, Techniques: ["T1105", JS_URL], IOCs: [HOSTILE],
    Payloads: [{ Encoding: SCRIPT, Excerpt: HOSTILE, Explanation: JS_URL }], Provider: ATTR_BREAK, Model: SCRIPT, Link: JS_URL,
  }
  const Enrichment = { ASN: 64500, ASOrg: SCRIPT, ReverseDNS: [HOSTILE, JS_URL], Reputation: [{ Source: JS_URL, Score: 80, Categories: [SCRIPT] }], Page: JS_URL }
  const about = (over: Parameters<typeof evilEvent>[0]) => evilEvent({ Status: "Stateless", Command: "", ...over })
  const context = { analysis: about({ Msg: "Session analysis", Analysis }), enrichment: about({ Msg: "IP enrichment", Enrichment }) }
  const expectNoAnchors = (root: ParentNode) => {
    expect(root.querySelectorAll("a, [href], [role=link]")).toHaveLength(0)
    assertNoLiveMarkup(root)
  }
  const slot = (root: ParentNode, name: string) => root.querySelector<HTMLElement>(`[data-slot=${name}]`)

  it("joined values are escaped text without an anchor", async () => {
    mockApi({ "/api/insights/context": context, "/api/analyst/ask": { enabled: false, ready: false } })
    const dialog = await openDrill((d) => d.openEvent(evilEvent({ ID: "s-1", SourceIp: "203.0.113.5" })))
    await waitFor(() => expect(slot(dialog, "analysis")).not.toBeNull())
    for (const s of [SCRIPT, JS_URL, ATTR_BREAK, "T1105", SHOWN, `Link${JS_URL}`]) expect(slot(dialog, "analysis")!.textContent).toContain(s)
    for (const s of ["AS64500", SCRIPT, SHOWN, "80 / 100", `Page${JS_URL}`]) expect(slot(dialog, "enrichment")!.textContent).toContain(s)
    const join = requestedUrls().find((u) => u.pathname === "/api/insights/context")!
    expect(Object.fromEntries(join.searchParams)).toEqual({ session: "s-1", ip: "203.0.113.5" })
    expectNoAnchors(dialog)
    expect(dialog.textContent).not.toContain("Ask the analyst") // off: hidden
  })

  it("a sandbox report shows as raw text, with both analyses of its file", async () => {
    const Artifact = { SHA256: "ab".repeat(32) }
    mockApi({ "/api/insights/context": { ...context, enrichment: null, detonationAnalysis: about({ Msg: "Detonation analysis", Analysis }) } })
    const dialog = await openDrill((d) => d.openEvent(about({ Msg: "Detonation", Protocol: "", SourceIp: "", Artifact, Detonation: { Verdict: "suspicious", Processes: [{ Command: JS_URL }] } })))
    await waitFor(() => expect(dialog.querySelectorAll("[data-slot=analysis]")).toHaveLength(2))
    expect(dialog.textContent).toContain("Sandbox run analysis")
    expect(dialog.textContent).toContain(`"Command": "${JS_URL}"`)
    expectNoAnchors(dialog)
  })

  it("an analysis event shows its own values, and malformed ones as raw text", async () => {
    mockApi({})
    const dialog = await openDrill((d) => d.openEvent(about({ Msg: "Artifact analysis", ID: "", Protocol: "", SourceIp: "", Analysis, Enrichment: [JS_URL] })))
    expect(slot(dialog, "analysis")!.textContent).toContain(SCRIPT)
    expect(slot(dialog, "enrichment")).toBeNull()
    expect(dialog.textContent).toContain(`"${JS_URL}"`)
    expectNoAnchors(dialog)
  })

  it("events table shows an IP's network as text", async () => {
    const { default: EventsPage } = await import("@/app/events/page")
    mockApi({ "/api/events": { source: "log", total: 1, items: [evilEvent({ SourceIp: "203.0.113.5" })], nextCursor: null, enrichment: { "203.0.113.5": Enrichment } } })
    renderPage(<EventsPage />)
    await waitFor(() => expect(slot(document.body, "enrichment-line")?.textContent).toContain(`AS64500 ${SCRIPT}`))
    assertNoLiveMarkup(document.body)
  })

  it("asks through the dashboard's own API and shows answers and errors as text", async () => {
    mockApi({ "/api/analyst/ask": { enabled: true, ready: true, answer: `${HOSTILE} [x](${JS_URL})`, provider: SCRIPT, model: "m" } })
    const dialog = await openDrill((d) => d.openEvent(evilEvent({ ID: "req-1", Protocol: "HTTP", Status: "Stateless" })))
    const box = await within(dialog).findByRole("textbox", { name: "Question" })
    fireEvent.change(box, { target: { value: " Why? " } })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Ask" }))
    })
    await waitFor(() => expect(slot(dialog, "answer")?.textContent).toContain(`${SHOWN} [x](${JS_URL})`))
    const calls = (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls
    expect(JSON.parse(String(calls.find(([, i]) => i?.method === "POST")![1].body))).toEqual({ question: "Why?", sessionId: "req-1" })
    expectNoAnchors(dialog)

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: SCRIPT, code: "busy", retryAfter: 5 }, { status: 503 })))
    fireEvent.change(box, { target: { value: "Again" } })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Ask" }))
    })
    expect((await within(dialog).findByRole("alert")).textContent).toBe("The analyst is busy. Try again shortly (try again in 5 s)")
    expect(box).toHaveProperty("value", "Again") // kept for a retry
  })

  it("analyst page: every value is text, headers sort on the server, and a row opens the event", async () => {
    const { default: AnalystPage } = await import("@/app/analyst/page")
    const items = [about({ Msg: "Session analysis", ID: "s-1", SourceIp: "203.0.113.5", Analysis }), about({ Msg: "Artifact analysis", ID: "", SourceIp: "", Artifact: { SHA256: SCRIPT }, Analysis: { Status: "unavailable" } })]
    mockApi({ "/api/analyses": { source: "log", total: 2, items, nextCursor: null }, "/api/analyst/ask": { enabled: false, ready: false } })
    renderPage(<AnalystPage />)
    const table = await screen.findByRole("table")
    await waitFor(() => expect(table.textContent).toContain("203.0.113.5"))
    for (const s of [SCRIPT, JS_URL, ATTR_BREAK, "Unavailable"]) expect(table.textContent).toContain(s)
    expectNoAnchors(table)
    // Off: no question box, but a note on how to turn it on.
    await waitFor(() => expect(document.body.textContent).toContain("Set GIDEON_ANALYST_URL"))
    expect(screen.queryByRole("textbox", { name: "Question" })).toBeNull()
    await act(async () => {
      fireEvent.click(within(table).getByRole("button", { name: "Risk" }))
    })
    await waitFor(() => expect(requestedUrls().some((u) => u.searchParams.get("sort") === "risk" && u.searchParams.get("dir") === "desc")).toBe(true))
    await act(async () => {
      fireEvent.click(within(table).getByRole("button", { name: SCRIPT }))
    })
    expect(slot(await screen.findByRole("dialog"), "analysis")!.textContent).toContain(SCRIPT)
  })

  it("analyst page: a general question names no session or file", async () => {
    const { default: AnalystPage } = await import("@/app/analyst/page")
    mockApi({ "/api/analyses": { source: "log", total: 0, items: [], nextCursor: null }, "/api/analyst/ask": { enabled: true, ready: true, answer: `[x](${JS_URL})`, provider: "p", model: "m" } })
    renderPage(<AnalystPage />)
    fireEvent.change(await screen.findByRole("textbox", { name: "Question" }), { target: { value: "What is T1105?" } })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Ask" }))
    })
    await waitFor(() => expect(slot(document.body, "answer")?.textContent).toContain(`[x](${JS_URL})`))
    const calls = (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls
    expect(JSON.parse(String(calls.find(([, i]) => i?.method === "POST")![1].body))).toEqual({ question: "What is T1105?" })
    expectNoAnchors(slot(document.body, "answer")!)
  })

  it("is disabled with a reason when misconfigured", async () => {
    mockApi({ "/api/analyst/ask": { enabled: true, ready: false } })
    const dialog = await openDrill((d) => d.openEvent(evilEvent({ ID: "req-1", Protocol: "HTTP", Status: "Stateless" })))
    expect(await within(dialog).findByRole("textbox", { name: "Question" })).toHaveProperty("disabled", true)
    expect(dialog.textContent).toContain("The analyst is misconfigured")
  })
})

describe("overview page", () => {
  it("renders every top-N panel, the map tooltip and the live feed as text", async () => {
    const { default: Overview } = await import("@/app/page")
    const top = PAYLOADS.map((key, i) => ({ key, count: 10 - i, label: SCRIPT }))
    const now = Date.now()
    const stats: Stats = {
      source: "log",
      logFile: SCRIPT,
      range: "24h",
      totals: { events: 10, uniqueIps: 4, sessions: 1, credentials: 3, commands: 2 },
      timeline: [{ t: now - 3600_000, SSH: 3, "SSH-LLM": 2 }, { t: now, SSH: 1 }],
      protocols: [{ key: ATTR_BREAK, count: 3 }, { key: "SSH-LLM", count: 2 }],
      topIps: top,
      topUsers: top,
      topPasswords: top,
      topCommands: top,
      topUris: top,
      topUserAgents: top,
      services: top,
      baitReads: top,
      extra: {
        dataFrom: now - 60 * 24 * 3600_000,
        rangeLoaded: true,
        prevTotals: { events: 5, uniqueIps: 2, sessions: 1, credentials: 1, commands: 1 },
        spark: { events: [1, 2], uniqueIps: [1, 1], sessions: [0, 1], credentials: [1, 2], commands: [0, 2] },
        llmTotals: { events: 2, uniqueIps: 1, sessions: 1, credentials: 0, commands: 1 },
        statuses: [{ key: SCRIPT, count: 1 }],
        countries: top,
        countryCounts: [...top, { key: "US", count: 7, label: `${SCRIPT} ${ATTR_BREAK}` }],
        asns: top,
        mapPoints: [{ ip: ATTR_BREAK, count: 9, lat: 10, lon: 20, country: ATTR_BREAK.slice(0, 8), countryName: SCRIPT, city: JS_URL }],
        credentials: [{ user: ATTR_BREAK, password: SCRIPT, count: 2 }],
        hourly: new Array(168).fill(1),
        hourlyStart: now - 168 * 3600_000,
        geo: Object.fromEntries(PAYLOADS.map((p) => [p, EVIL_GEO])),
        serviceActivity: PAYLOADS.map((key) => ({ key, kind: ATTR_BREAK, count: 1, ips: 1, lastSeen: "2026-12-19T10:00:00Z", spark: [1] })),
      },
    }
    mockApi({
      "/api/stats": stats,
      "/api/events": { source: "log", total: 2, items: [evilEvent(), evilEvent({ ID: "2", Protocol: "HTTP", Command: "" })], nextCursor: null },
    })
    const { DrillProvider } = await import("@/components/drill/drill")
    renderPage(
      <DrillProvider>
        <Overview />
      </DrillProvider>,
    )
    await screen.findByText(/Top credential pairs/i)
    await waitFor(() => expect(document.body.textContent).toContain(`$ ${SCRIPT}`)) // live feed row

    // Hover the map bubble: the tooltip shows IP, country name and city as text.
    const bubble = document.querySelector("svg[role=img] circle.cursor-pointer")
    expect(bubble).not.toBeNull()
    await act(async () => {
      fireEvent.mouseMove(bubble!)
    })
    expect(document.body.textContent).toContain(`${SCRIPT} · ${JS_URL}`)

    // Hover a shaded country: the tooltip shows the geo file's country name as text,
    // and the same name only ever lands in an attribute value (aria-label).
    const country = [...document.querySelectorAll("svg[role=img] path[role=link]")].find((p) =>
      p.getAttribute("aria-label")?.startsWith(`${SCRIPT} ${ATTR_BREAK}:`),
    )
    expect(country).toBeDefined()
    await act(async () => {
      fireEvent.mouseMove(country!)
    })
    const tip = document.querySelector(".bg-popover")
    expect(tip?.textContent).toContain(`US${SCRIPT} ${ATTR_BREAK}`)
    expect(tip?.textContent).toContain("7 events")
    expect(document.querySelector("svg[role=img] script, svg[role=img] img, svg[role=img] foreignObject")).toBeNull()

    expectEscapedText(document.body)
    for (const a of document.querySelectorAll("a")) {
      const url = new URL(a.href)
      expect(url.protocol).toBe("http:")
      expect(["/events", "/alerts", "/services", "/llm", "/settings", "/"]).toContain(url.pathname)
    }
  })
})

describe("chart tooltips", () => {
  it("render series names, labels and values as text (no HTML)", async () => {
    const { ChartContainer, ChartTooltip, ChartTooltipContent } = await import("@/components/ui/chart")
    const { Bar, BarChart } = await import("recharts")
    const config = { evil: { label: SCRIPT, color: "var(--chart-1)" } }
    const data = [{ name: ATTR_BREAK, evil: 3 }]
    const { container } = render(
      <ChartContainer config={config} initialDimension={{ width: 400, height: 200 }}>
        <BarChart data={data} width={400} height={200}>
          <ChartTooltip defaultIndex={0} active content={<ChartTooltipContent labelFormatter={() => JS_URL} />} />
          <Bar dataKey="evil" />
        </BarChart>
      </ChartContainer>,
    )
    await waitFor(() => expect(container.textContent).toContain(SCRIPT))
    expectEscapedText(container, [SCRIPT, JS_URL])
    // Series colours are custom properties on the container, not generated <style> markup.
    expect(container.querySelector("style")).toBeNull()
    expect((container.querySelector("[data-slot=chart]") as HTMLElement).style.getPropertyValue("--color-evil")).toBe("var(--chart-1)")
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

describe("binary input", () => {
  /** No raw control, invalid-byte or bidi characters reach the rendered text. */
  const expectNoHiddenChars = (root: HTMLElement) => {
    expect(root.textContent).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f\ufffd\u202e]/)
    for (const el of root.querySelectorAll("[title]")) expect(el.getAttribute("title")).not.toMatch(/[\u0000-\u001f\u007f\ufffd\u202e]/)
  }

  it("shows control characters and invalid bytes as dim escapes in the events table, with turns on the replay badge", async () => {
    const { default: EventsPage } = await import("@/app/events/page")
    const events = [evilEvent({ ID: "tcp-1", Protocol: "TCP", Kind: "TCP-LLM", Command: BINARY, CommandOutput: "" })]
    mockApi({ "/api/events": { source: "log", total: 1, items: events, nextCursor: null, turns: { "tcp-1": 3 }, bytes: [12_700] } })
    renderPage(<EventsPage />)
    const table = await screen.findByRole("table")
    await waitFor(() => expect(table.textContent).toContain(BINARY_SHOWN))
    expectNoHiddenChars(table)
    const escaped = [...table.querySelectorAll("[data-escaped]")].map((e) => e.textContent)
    expect(escaped).toContain("\\x16\\x03\\x01\\0··")
    expect(escaped.join("")).not.toContain("<script>") // the markup is plain text, not an escape
    expect([...table.querySelectorAll("[title]")].map((e) => e.getAttribute("title"))).toContain(`$ ${BINARY_SHOWN}`)
    expect(table.querySelector('button[title="Session replay"] [title="3 turns"]')).not.toBeNull()
    // Bytes column, right after Status: human-readable, exact count in the tooltip.
    const headers = within(table).getAllByRole("columnheader").map((h) => h.textContent)
    expect(headers.slice(headers.indexOf("Status"), headers.indexOf("Status") + 2)).toEqual(["Status", "Bytes"])
    expect(table.querySelector('[title="12,700 bytes in this session"]')?.textContent).toBe("12.4 KB")
    // Only this table asks the API for the per-session stats.
    expect(requestedUrls().some((u) => u.pathname === "/api/events" && u.searchParams.get("withStats") === "1")).toBe(true)
    assertNoLiveMarkup(document.body)
    // The event drawer keeps the original bytes.
    await act(async () => {
      fireEvent.click(within(table).getAllByRole("row")[1])
    })
    const dialog = await screen.findByRole("dialog")
    expect(dialog.textContent).toContain(BINARY)
    assertNoLiveMarkup(document.body)
  })

  it("escapes them in the live feed", async () => {
    const { LiveFeed } = await import("@/components/overview/live-feed")
    const { DrillProvider } = await import("@/components/drill/drill")
    mockApi({ "/api/events": { source: "log", total: 1, items: [evilEvent({ Command: BINARY })], nextCursor: null } })
    const { container } = renderPage(
      <DrillProvider>
        <LiveFeed />
      </DrillProvider>,
    )
    await waitFor(() => expect(container.textContent).toContain(BINARY_SHOWN))
    expectNoHiddenChars(container)
    assertNoLiveMarkup(container)
    // The feed polls every 5 s, so it never asks for the per-session stats.
    const feedCalls = requestedUrls().filter((u) => u.pathname === "/api/events")
    expect(feedCalls.length).toBeGreaterThan(0)
    for (const u of feedCalls) expect(u.searchParams.has("withStats")).toBe(false)
  })

  it("escapes them in the replay, keeping line breaks in multi-line output", async () => {
    const events = [
      evilEvent({ Status: "Interaction", Protocol: "TCP", Command: BINARY, CommandOutput: `line one\r\nline two\u0000${SCRIPT}` }),
    ]
    const detail: SessionDetail = {
      id: "tcp-1", ip: "203.0.113.5", geo: null, protocol: "TCP-LLM", service: "TCP console", user: "", password: "", client: "",
      start: events[0].DateTime, end: events[0].DateTime, events,
    }
    mockApi({ "/api/insights/session": detail })
    const dialog = await openDrill((d) => d.openSession("tcp-1"))
    await waitFor(() => expect(dialog.textContent).toContain(BINARY_SHOWN))
    expect(dialog.textContent).toContain(`line one\nline two\\0${SCRIPT}`)
    expectNoHiddenChars(dialog)
    assertNoLiveMarkup(document.body)
  })
})

describe("session replay turn badge", () => {
  it("shows the count with a text label, and nothing for 0 or unknown", async () => {
    const { ReplayIcon } = await import("@/components/drill/replay-icon")
    const { container } = render(
      <div>
        <span data-testid="four"><ReplayIcon turns={4} /></span>
        <span data-testid="one"><ReplayIcon turns={1} /></span>
        <span data-testid="zero"><ReplayIcon turns={0} /></span>
        <span data-testid="unknown"><ReplayIcon /></span>
        <span data-testid="bad"><ReplayIcon turns={Number.NaN} /></span>
      </div>,
    )
    expect(screen.getByTestId("four").querySelector("[title]")?.getAttribute("title")).toBe("4 turns")
    expect(screen.getByTestId("four").textContent).toBe("44 turns") // visible "4" + screen-reader label
    expect(screen.getByTestId("one").querySelector("[title]")?.getAttribute("title")).toBe("1 turn")
    for (const id of ["zero", "unknown", "bad"]) expect(screen.getByTestId(id).textContent).toBe("")
    assertNoLiveMarkup(container)
  })
})

describe("global search", () => {
  it("shows the query in the header bar and the chip as text only", async () => {
    const { SearchBar, SearchChip } = await import("@/components/search")
    // The server answers with what was typed, as nothing in it is always masked.
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => Response.json(JSON.parse(String(init.body))))
    const query = PAYLOADS.join(" ")
    const { container } = render(
      <div>
        <SearchBar />
        <SearchChip />
      </div>,
    )
    const box = screen.getByRole("searchbox")
    await act(async () => {
      fireEvent.change(box, { target: { value: query } })
      fireEvent.keyDown(box, { key: "Enter" }) // applies at once (no 300 ms pause)
    })
    expect((box as HTMLInputElement).value).toBe(query)
    const chip = () => [...container.querySelectorAll("[title]")].find((e) => e.getAttribute("title") === query)
    await vi.waitFor(() => expect(chip()?.textContent).toBe(query))
    expectEscapedText(container)
    // Clearing from the chip empties the bar too.
    await act(async () => {
      fireEvent.click(within(container).getAllByRole("button", { name: /clear search/i }).at(-1)!)
    })
    expect((box as HTMLInputElement).value).toBe("")
    expect(container.textContent).not.toContain(SCRIPT)
    vi.unstubAllGlobals()
  })
})
