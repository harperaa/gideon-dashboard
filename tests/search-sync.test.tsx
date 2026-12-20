// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

// The global search and the URL: the URL is the source of truth. A `q` in it wins,
// back/forward to a URL without one clears the search, and only a new navigation to a
// URL without `q` carries the active search over.

let search = ""
let path = "/"
const replace = vi.fn()
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search),
  usePathname: () => path,
  useRouter: () => ({ push: () => {}, replace, refresh: () => {}, prefetch: () => {} }),
}))

const { SearchSync, useSearchQuery } = await import("@/components/search")

function Harness() {
  const q = useSearchQuery()
  return (
    <>
      <SearchSync />
      <output>{q}</output>
    </>
  )
}

/** Renders the harness at a URL, as a navigation (or back/forward when `history`). */
function go(r: ReturnType<typeof render> | null, url: string, history = false) {
  const u = new URL(url, "http://localhost")
  path = u.pathname
  search = u.search
  if (history) window.dispatchEvent(new PopStateEvent("popstate"))
  if (!r) return render(<Harness />)
  act(() => r.rerender(<Harness />))
  return r
}
const shown = (r: ReturnType<typeof render>) => r.container.querySelector("output")?.textContent

afterEach(() => {
  cleanup()
  replace.mockReset()
})

describe("search and browser history", () => {
  it("takes the query from the URL", () => {
    const r = go(null, "/?q=wget")
    expect(shown(r)).toBe("wget")
  })

  it("carries the search over on a new navigation to a URL without q", () => {
    const r = go(null, "/?q=wget")
    go(r, "/events?range=24h")
    expect(shown(r)).toBe("wget")
    expect(replace).toHaveBeenCalledWith("/events?range=24h&q=wget", { scroll: false })
  })

  it("clears it on back/forward to a URL without q", () => {
    const r = go(null, "/?q=wget")
    go(r, "/events", true)
    expect(shown(r)).toBe("")
    expect(replace).not.toHaveBeenCalled()
    // Forward again to the searched page: the URL's q comes back.
    go(r, "/?q=wget", true)
    expect(shown(r)).toBe("wget")
  })

  it("follows a different q on back/forward", () => {
    const r = go(null, "/?q=root")
    go(r, "/?q=admin", true)
    expect(shown(r)).toBe("admin")
  })

  it("a stale back/forward signal doesn't clear a later navigation's search", () => {
    const r = go(null, "/?q=wget")
    window.dispatchEvent(new PopStateEvent("popstate")) // changes nothing SearchSync watches
    vi.useFakeTimers({ now: Date.now() + 10_000, toFake: ["Date"] })
    try {
      go(r, "/events")
      expect(shown(r)).toBe("wget")
      expect(replace).toHaveBeenCalledWith("/events?q=wget", { scroll: false })
    } finally {
      vi.useRealTimers()
    }
  })
})
