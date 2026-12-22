// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LiveIndicator, LiveProvider } from "@/components/live"
import { DrillProvider } from "@/components/drill/drill"
import { LiveFeed } from "@/components/overview/live-feed"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { BINARY, BINARY_SHOWN, assertNoLiveMarkup, evilEvent } from "./payloads"

// The browser side of live events: default off, the indicator, and live rows in the feed.

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

/** Stand-in for the browser's EventSource that the test drives. */
class FakeEventSource {
  static CLOSED = 2
  static instances: FakeEventSource[] = []
  readyState = 1
  onerror: (() => void) | null = null
  private handlers = new Map<string, ((m: MessageEvent<string>) => void)[]>()
  constructor(public url: string) {
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn])
  }
  emit(type: string, data: unknown) {
    for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) } as MessageEvent<string>)
  }
  close() {
    this.readyState = 2
  }
}

let feedCalls = 0

beforeEach(() => {
  FakeEventSource.instances = []
  feedCalls = 0
  vi.stubGlobal("EventSource", FakeEventSource)
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      feedCalls++
      return new Response(JSON.stringify({ source: "log", total: 0, items: [], nextCursor: null }), { headers: { "Content-Type": "application/json" } })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const wrap = (node: React.ReactNode) => (
  <TooltipProvider>
    <SidebarProvider>
      <DrillProvider>{node}</DrillProvider>
    </SidebarProvider>
  </TooltipProvider>
)

const stateOf = (root: HTMLElement) => root.querySelector("[data-live-state]")?.getAttribute("data-live-state")

describe("live events in the browser", () => {
  it("is off without the provider: no stream, and pages poll as before", () => {
    const { container } = render(wrap(<LiveIndicator />))
    expect(stateOf(container)).toBe("off")
    expect(FakeEventSource.instances).toHaveLength(0)
  })

  it("opens one stream, shows its state, and renders live events as text only", async () => {
    const { container } = render(
      wrap(
        <LiveProvider>
          <LiveIndicator />
          <LiveFeed />
        </LiveProvider>,
      ),
    )
    expect(FakeEventSource.instances).toHaveLength(1)
    const es = FakeEventSource.instances[0]
    expect(es.url).toBe("/api/live")
    await waitFor(() => expect(feedCalls).toBeGreaterThan(0))
    act(() => es.emit("status", { state: "connected" }))
    expect(stateOf(container)).toBe("connected")
    act(() => es.emit("event", { event: evilEvent({ Command: BINARY, DateTime: new Date().toISOString() }), extra: { Future: "<b>x</b>" } }))
    await waitFor(() => expect(container.textContent).toContain(BINARY_SHOWN))
    // Fields the UI doesn't know yet are never rendered.
    expect(container.textContent).not.toContain("<b>x</b>")
    assertNoLiveMarkup(container)
  })

  it("stops the feed's polling while connected and resumes it when the stream drops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(wrap(<LiveProvider><LiveFeed /></LiveProvider>))
    const es = FakeEventSource.instances[0]
    await act(() => vi.advanceTimersByTimeAsync(100))
    act(() => es.emit("status", { state: "connected" }))
    await act(() => vi.advanceTimersByTimeAsync(100))
    const before = feedCalls
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(feedCalls).toBe(before)
    act(() => es.onerror?.())
    await act(() => vi.advanceTimersByTimeAsync(11_000))
    expect(feedCalls).toBeGreaterThan(before + 1)
  })

  it("stays off when the server says so, even after the stream closes", () => {
    const { container } = render(wrap(<LiveProvider><LiveIndicator /></LiveProvider>))
    const es = FakeEventSource.instances[0]
    act(() => es.emit("status", { state: "off" }))
    act(() => es.onerror?.())
    expect(stateOf(container)).toBe("off")
  })
})
