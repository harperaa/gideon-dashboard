// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Table, TableHeader, TableRow } from "@/components/ui/table"
import type { GideonEvent } from "@/lib/types"

// Sortable headers in the browser: aria-sort, the click cycle, list tables sorted with the
// shared helper, and the events page keeping sort/dir in the URL next to the search.
// Documentation IP ranges only.

let search = ""
let path = "/events"
const replace = vi.fn((url: string) => {
  // The router writes the URL; reflect it the way the browser would.
  window.history.replaceState(null, "", url)
})
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search),
  usePathname: () => path,
  useRouter: () => ({ push: () => {}, replace, refresh: () => {}, prefetch: () => {} }),
}))

const { SortHeader } = await import("@/components/sortable")
const { BarList } = await import("@/components/overview/bar-list")
const { CredentialsCard } = await import("@/components/overview/credentials-card")
const { SearchSync } = await import("@/components/search")

beforeEach(() => localStorage.setItem("lang", "en"))
afterEach(() => {
  cleanup()
  replace.mockClear()
  vi.unstubAllGlobals()
})

const headers = (root: HTMLElement) => within(root).getAllByRole("columnheader")
const sortOf = (root: HTMLElement) =>
  Object.fromEntries(headers(root).map((h) => [h.textContent?.trim() ?? "", h.getAttribute("aria-sort")]))

describe("SortHeader", () => {
  it("is a button inside the header cell; only the active column carries aria-sort", () => {
    const onSort = vi.fn()
    const { container } = render(
      <Table>
        <TableHeader>
          <TableRow>
            <SortHeader column="name" sort={{ key: "name", dir: "asc" }} onSort={onSort}>Name</SortHeader>
            <SortHeader column="count" sort={{ key: "name", dir: "asc" }} onSort={onSort}>Count</SortHeader>
          </TableRow>
        </TableHeader>
      </Table>,
    )
    const [name, count] = container.querySelectorAll("th")
    expect(name.getAttribute("aria-sort")).toBe("ascending")
    expect(count.hasAttribute("aria-sort")).toBe(false)
    const button = within(count).getByRole("button", { name: "Count" })
    expect(button.getAttribute("type")).toBe("button") // a real button: focusable, Enter/Space activate it
    button.focus()
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    expect(onSort).toHaveBeenCalledWith("count")
  })

  it("descending shows as descending; in a list it is a columnheader div", () => {
    render(
      <div role="table">
        <div role="row">
          <SortHeader as="div" column="n" sort={{ key: "n", dir: "desc" }} onSort={() => {}}>N</SortHeader>
        </div>
      </div>,
    )
    const h = screen.getByRole("columnheader")
    expect(h.tagName).toBe("DIV")
    expect(h.getAttribute("aria-sort")).toBe("descending")
  })
})

describe("client-side lists", () => {
  const items = [
    { key: "198.51.100.7", count: 5 },
    { key: "192.0.2.10", count: 9 },
    { key: "2001:db8::1", count: 7 },
    { key: "192.0.2.9", count: 1 },
  ]
  const keys = (root: HTMLElement) => within(root).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent)

  it("keeps the given order until a header is clicked, then toggles", () => {
    const { container } = render(<BarList title="Top" items={items} keyLabel="Source IP" keyType="ip" />)
    const table = within(container).getByRole("table")
    // As delivered (count, high to low), and the arrow says so.
    expect(keys(table)).toEqual(items.map((i) => i.key))
    expect(sortOf(table)).toEqual({ "Source IP": null, Count: "descending" })

    fireEvent.click(within(table).getByRole("button", { name: "Source IP" }))
    expect(keys(table)).toEqual(["192.0.2.9", "192.0.2.10", "198.51.100.7", "2001:db8::1"])
    expect(sortOf(table)).toEqual({ "Source IP": "ascending", Count: null })

    fireEvent.click(within(table).getByRole("button", { name: "Source IP" }))
    expect(keys(table)).toEqual(["2001:db8::1", "198.51.100.7", "192.0.2.10", "192.0.2.9"])
    expect(sortOf(table)).toEqual({ "Source IP": "descending", Count: null })

    fireEvent.click(within(table).getByRole("button", { name: "Count" }))
    expect(keys(table)).toEqual(["192.0.2.10", "2001:db8::1", "198.51.100.7", "192.0.2.9"])
    fireEvent.click(within(table).getByRole("button", { name: "Count" }))
    expect(keys(table)).toEqual(["192.0.2.9", "198.51.100.7", "2001:db8::1", "192.0.2.10"])
    expect(sortOf(table)).toEqual({ "Source IP": null, Count: "ascending" })
  })

  it("sorts credentials case-insensitively, empty usernames last", () => {
    const creds = [
      { user: "root", password: "x", count: 3 },
      { user: "", password: "blank", count: 9 },
      { user: "Admin", password: "y", count: 2 },
      { user: "admin", password: "z", count: 1 },
    ]
    const { container } = render(<CredentialsCard items={creds} range="24h" />)
    const table = within(container).getByRole("table")
    fireEvent.click(within(table).getByRole("button", { name: "Username" }))
    const users = within(table).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[1].textContent)
    expect(users).toEqual(["y", "z", "x", "blank"]) // Admin, admin (ties keep order), root, then the empty user
    fireEvent.click(within(table).getByRole("button", { name: "Username" }))
    const desc = within(table).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[1].textContent)
    expect(desc).toEqual(["x", "y", "z", "blank"])
  })
})

// ---- the events page: sort lives in the URL ----

function ev(i: number, ip: string): GideonEvent {
  return {
    DateTime: new Date(Date.now() - i * 60_000).toISOString(), RemoteAddr: "", Protocol: "SSH", Command: `cmd${i}`, CommandOutput: "",
    Status: "Stateless", Msg: "", ID: "", Environ: "", User: "", Password: "", Client: "", Headers: "", Cookies: "", UserAgent: "",
    HostHTTPRequest: "", Body: "", HTTPMethod: "", RequestURI: "", Description: "SSH decoy", SourceIp: ip, SourcePort: "40000",
    TLSServerName: "", Handler: "",
  }
}

function mockEvents() {
  const items = [ev(1, "192.0.2.10"), ev(2, "192.0.2.9")]
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ source: "log", total: items.length, items, nextCursor: null }), { status: 200 })),
  )
}
const eventsRequests = () =>
  ((globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls ?? [])
    .map((c) => new URL(String(c[0]), "http://localhost"))
    .filter((u) => u.pathname === "/api/events")

async function openEvents(url: string) {
  const u = new URL(url, "http://localhost")
  path = u.pathname
  search = u.search
  window.history.replaceState(null, "", url)
  const { default: EventsPage } = await import("@/app/events/page")
  const page = () => (
    <TooltipProvider>
      <SidebarProvider>
        <SearchSync />
        <EventsPage />
      </SidebarProvider>
    </TooltipProvider>
  )
  const r = render(page())
  const table = await screen.findByRole("table")
  await waitFor(() => expect(within(table).getAllByRole("row").length).toBe(3))
  return { r, table, page }
}

describe("events page sorting", () => {
  it("reads sort/dir from the URL and asks the server for that order, with the search", async () => {
    mockEvents()
    const { table } = await openEvents("/events?range=24h&q=wget&sort=source&dir=asc")
    await waitFor(() => expect(eventsRequests().some((u) => u.searchParams.get("sort") === "source")).toBe(true))
    const req = eventsRequests().find((u) => u.searchParams.get("sort") === "source")!
    expect(req.searchParams.get("dir")).toBe("asc")
    expect(req.searchParams.get("q")).toBe("wget")
    expect(sortOf(table)).toMatchObject({ Source: "ascending", Time: null, Bytes: null })
  })

  it("a header click writes sort/dir to the URL next to q and range, and starts from the first page", async () => {
    mockEvents()
    const { table } = await openEvents("/events?range=24h&q=wget")
    expect(sortOf(table)).toMatchObject({ Time: "descending" }) // the default order, newest first
    replace.mockClear()
    await act(async () => fireEvent.click(within(table).getByRole("button", { name: "Bytes" })))
    await waitFor(() => expect(replace).toHaveBeenCalled())
    const written = new URL(replace.mock.calls.at(-1)![0], "http://localhost")
    expect(written.pathname).toBe("/events")
    expect(Object.fromEntries(written.searchParams)).toEqual({ range: "24h", sort: "bytes", dir: "desc", q: "wget" })
    await waitFor(() => expect(eventsRequests().some((u) => u.searchParams.get("sort") === "bytes" && !u.searchParams.get("cursor"))).toBe(true))
    expect(sortOf(table)).toMatchObject({ Bytes: "descending", Time: null })
    // Clicking it again flips the direction.
    await act(async () => fireEvent.click(within(table).getByRole("button", { name: "Bytes" })))
    await waitFor(() => expect(new URL(replace.mock.calls.at(-1)![0], "http://localhost").searchParams.get("dir")).toBe("asc"))
  })

  it("follows the URL on back/forward: a URL without sort shows the default order", async () => {
    mockEvents()
    const { r, table, page } = await openEvents("/events?range=24h&q=wget&sort=service&dir=desc")
    expect(sortOf(table)).toMatchObject({ Service: "descending" })
    search = "?range=24h&q=wget"
    window.history.replaceState(null, "", "/events?range=24h&q=wget")
    window.dispatchEvent(new PopStateEvent("popstate"))
    act(() => r.rerender(page()))
    await waitFor(() => expect(sortOf(table)).toMatchObject({ Time: "descending", Service: null }))
    await waitFor(() => expect(eventsRequests().at(-1)!.searchParams.has("sort")).toBe(false))
    expect(eventsRequests().at(-1)!.searchParams.get("q")).toBe("wget")
  })
})
