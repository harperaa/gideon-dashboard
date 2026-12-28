// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { CopyButton } from "@/components/artifacts"
import { DrillProvider } from "@/components/drill/drill"
import { EventPanel } from "@/components/drill/event-panel"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ev } from "./thread-events"

// A copy button says for a moment that it copied. The timer of that ends with the button.

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/events",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

let copied: () => void
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})))
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => new Promise<void>((done) => (copied = done)) } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each([
  ["a value", <CopyButton key="value" value="example" name="SHA256" />],
  ["an event", <TooltipProvider key="event"><DrillProvider><EventPanel event={ev({ Command: "id" })} /></DrillProvider></TooltipProvider>],
])("copying %s leaves no timer behind", async (_, ui) => {
  const { unmount } = render(ui)
  await act(async () => void vi.runOnlyPendingTimers())
  const before = vi.getTimerCount()
  const button = screen.getAllByRole("button").find((b) => b.querySelector(".lucide-copy"))!
  const click = () => act(async () => {
    fireEvent.click(button)
    copied()
  })
  await click()
  expect(button.querySelector(".lucide-check")).not.toBeNull()
  await click()
  expect(vi.getTimerCount()).toBe(before + 1)
  // The clipboard answers only after the button is gone.
  fireEvent.click(button)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
  await act(async () => copied())
  expect(vi.getTimerCount()).toBe(0)
})
