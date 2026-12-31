// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { MARKER } from "./always-mask-fixture"
import { refusal, RIGHTS, SERVER } from "./opencti-util"
import { json, pub, type Reply } from "./otx-util"
import { withBoth, type WithBoth } from "./share-opencti-util"
import { DAY, hash, ran } from "./share-util"

// What the pages say about sharing to OpenCTI, on top of the real routes and the stand-in.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/share", useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }) }))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const SLOW = { timeout: 20_000 }

let on: WithBoth
let sent: string[]
beforeEach(() => {
  sent = []
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
})
afterEach(async () => {
  cleanup()
  await on?.close()
  vi.restoreAllMocks()
})

const down: Reply = (req) => void req.socket.destroy()
async function start(options: Parameters<typeof withBoth>[0] = {}) {
  on = await withBoth(options)
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.body) sent.push(String(init.body))
    return on.own.call(String(url), init)
  })
}
async function show(load: () => Promise<ComponentType>) {
  const { SidebarProvider } = await import("@/components/ui/sidebar")
  const { TooltipProvider } = await import("@/components/ui/tooltip")
  const View = await load()
  return render(<TooltipProvider><SidebarProvider><View /></SidebarProvider></TooltipProvider>)
}
const page = () => show(async () => (await import("@/app/share/page")).default)
const text = () => document.body.textContent!
const says = (part: string) => waitFor(() => expect(text()).toContain(part), SLOW)
const click = async (name: string | RegExp) => {
  const b = await screen.findByRole<HTMLButtonElement>("button", { name }, SLOW)
  await waitFor(() => expect(b.disabled).toBe(false), SLOW)
  fireEvent.click(b)
}
const box = (name: string | RegExp) => screen.findByRole<HTMLInputElement>("checkbox", { name }, SLOW)
const confirmIn = async (name: string) => fireEvent.click(within(await screen.findByRole("alertdialog", {}, SLOW)).getByRole("button", { name }))

it("shares to OpenCTI only when that is chosen, and removes it again after a warning", async () => {
  await start()
  await page()
  await click("Preview")
  await says("0 of 3 selected")
  expect([(await box("OTX")).checked, (await box("OpenCTI")).checked]).toEqual([true, false])
  expect(text()).not.toContain("What is sent to OpenCTI")
  fireEvent.click(await box("OpenCTI"))
  fireEvent.click(await box("OTX"))
  for (const part of ["always marked TLP:AMBER", "IP addresses expire after 30 days", "Indicators that this token's user can see at the server already are skipped", "its own enrichment services"]) await says(part)
  await click("Select all")
  await click("Share 3 to OpenCTI")
  await says("Shared to OpenCTI")
  await waitFor(() => expect(on.cti.there()).toEqual([pub(1), pub(2), hash("a")].sort()), SLOW)
  expect(on.server.created()).toEqual([])
  for (const body of sent) expect(body).not.toMatch(/203\.0\.113|aaaaaaaa/)

  // The link goes through the dashboard, and nothing says where the server is.
  const [link] = await screen.findAllByRole("link", { name: "Open in OpenCTI" }, SLOW)
  expect([link.getAttribute("href"), link.getAttribute("rel")]).toEqual([expect.stringMatching(/^\/api\/opencti\/open\?id=[0-9a-f-]{36}$/), "noopener noreferrer"])
  await says("The page that opens shows the server's address.")
  expect(document.documentElement.outerHTML).not.toContain(new URL(SERVER).host)
  expect(document.documentElement.outerHTML).not.toMatch(MARKER)

  await click("Remove all")
  await says("This is final: it is deleted from the server's trash too")
  expect(on.cti.there()).toHaveLength(3)
  await confirmIn("Remove for good")
  await waitFor(() => expect([on.cti.there(), on.cti.trash]).toEqual([[], []]), SLOW)
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove all" })).toBeNull(), SLOW)
})

it("keeps chosen what one of two services didn't get, and offers it for that one", async () => {
  await start({ events: [ran(pub(1))] })
  await page()
  await click("Preview")
  fireEvent.click(await box("OpenCTI"))
  await click("Select all")
  on.cti.first = down
  await click("Share 1 to OTX and 1 to OpenCTI")
  await waitFor(async () => expect(await box("OTX")).toMatchObject({ disabled: true, checked: false }), SLOW) // by then both have answered
  await says("1 of 1 selected")
  expect(on.server.created()).toHaveLength(1)
  on.cti.first = null
  await click("Share 1 to OpenCTI")
  await waitFor(() => expect(on.cti.there()).toEqual([pub(1)]), SLOW)
  expect(on.server.created()).toHaveLength(1)
})

it("says why OpenCTI can't be chosen, and that a token can't delete", async () => {
  await start({ sharing: { user: null, blocks: ["amber", "confidence"], canDelete: false } })
  await page()
  await click("Preview")
  await says("Sharing to OpenCTI isn't possible now:")
  for (const part of ["The token's user isn't allowed the marking TLP:AMBER", "The token's user has no maximum confidence level"]) expect(text()).toContain(part)
  expect(await box("OpenCTI")).toMatchObject({ disabled: true, checked: false })
  await on.set({ sharing: { user: "x", blocks: [], canDelete: false } })
  await click("New preview")
  await says("This token can't delete: what you share to OpenCTI can't be removed from here afterwards")
})

it("works without an OTX key, and says that OTX's flags weren't checked", async () => {
  await start({ otx: false, asked: [pub(1)], events: [ran(pub(1)), ran(pub(2))] })
  await page()
  await click("Preview")
  await says("so OTX's false positive and whitelist flags weren't checked")
  expect(text()).toContain("No valid OpenCTI result from the last 24 hours: 1")
  expect(screen.queryByLabelText("Pulse name")).toBeNull()
  expect(await screen.findByRole("button", { name: "Share" })).toMatchObject({ disabled: true })
  fireEvent.click(await box("OpenCTI"))
  fireEvent.click(await box(`Select ${pub(1)}`))
  await click("Share 1 to OpenCTI")
  await waitFor(() => expect(on.cti.there()).toEqual([pub(1)]), SLOW)
  expect(on.otx.seen).toEqual([])
})

it("says so when the result is unclear, looks for it, and drops a record of another server only after a warning", async () => {
  await start({ events: [ran(pub(1), {}, 3 * DAY)] })
  on.cti.on = (name, { variables }) => (name === "Share" ? (on.cti.add(variables.input as Record<string, unknown>), json({}, 500)) : null)
  await on.to("opencti")
  await page()
  await says("Outcome unknown")
  await click("Look for it in OpenCTI")
  await waitFor(() => expect(screen.queryAllByRole("link", { name: "Open in OpenCTI" })).toHaveLength(1), SLOW)
  cleanup()

  await on.set({ address: "https://203.0.113.160" })
  await page()
  await says("These were shared with another server or user")
  for (const name of ["Remove all", "Look for it in OpenCTI"]) expect(screen.queryByRole("button", { name })).toBeNull()
  await click("Delete this record")
  await says("What is in it may still be at OpenCTI.")
  await confirmIn("Cancel")
  expect(on.record()).toHaveLength(1)
  await click("Delete this record")
  await confirmIn("Delete this record")
  await waitFor(() => expect(on.record()).toEqual([]), SLOW)
})

it("asks for a test after a new token, before it says whose the records are", async () => {
  await start({ events: [ran(pub(1), {}, 3 * DAY)] })
  await on.to("opencti")
  await on.set({ token: "example-token-9876543210", sharing: null })
  await page()
  await says("Test the connection on the core config page first.")
  expect(text()).not.toContain("These were shared with another server or user")
  expect(screen.queryByRole("button", { name: "Remove all" })).toBeNull()
  cleanup()
  expect((await on.own.post<{ result: string }>("/api/config/opencti", { action: "test" })).body.result).toBe("ok")
  await page()
  await screen.findByRole("button", { name: "Remove all" }, SLOW)
  expect(text()).not.toContain("Test the connection on the core config page first.")
})

it("says that something can't be seen any more, and offers nothing else for it", async () => {
  await start({ events: [ran(pub(1), {}, 3 * DAY)] })
  await on.to("opencti")
  on.cti.all.clear()
  expect(await on.act("remove", on.record()[0].id)).toBe("unseen")
  await page()
  await says("Can't be seen: it may be hidden from this user, or somebody else deleted it")
  for (const name of ["Remove all", "Try removal again"]) expect(screen.queryByRole("button", { name })).toBeNull()
})

it.each<[string, boolean, string]>([
  ["found without TLP:AMBER was removed", true, "without a confirmed marking TLP:AMBER, so it was removed"],
  ["wasn't found, as far as this user can see", false, "Not found at OpenCTI, as far as this user can see."],
])("says that something %s", async (_, isThere, said) => {
  await start({ events: [ran(pub(1), {}, 3 * DAY)] })
  on.cti.on = (name, { variables }) => {
    if (name !== "Share") return null
    if (isThere) on.cti.add({ ...(variables.input as Record<string, unknown>), objectMarking: [] })
    return json({}, 500)
  }
  await on.to("opencti")
  await show(async () => {
    const [{ default: Page }, { Toaster }] = await Promise.all([import("@/app/share/page"), import("sonner")])
    return function WithToasts() {
      return <><Page /><Toaster /></>
    }
  })
  await click("Look for it in OpenCTI")
  await says(said)
  expect(on.cti.there()).toEqual([])
})

it("is what the purge dialog tells about", async () => {
  await start()
  await on.to("opencti")
  on.saveLists({ ips: [pub(1)] })
  on.cti.first = down
  await show(async () => (await import("@/components/purge-button")).PurgeButton)
  await click(/^Purge own test data \(\d+\)$/)
  const dialog = await screen.findByRole("dialog", {}, SLOW)
  await waitFor(() => expect(dialog.textContent).toContain("Some of this was shared to OTX or OpenCTI."), SLOW)
  fireEvent.click(within(dialog).getAllByRole<HTMLButtonElement>("button").find((b) => /^(?:Purge|Delete|Confirm)/.test(b.textContent!))!)
  await says("OpenCTI hasn't removed what was shared yet; only the IDs needed for that are kept here.")
  expect(text()).not.toContain("OTX has not removed what was shared yet.")
  expect(on.record()[0]).toMatchObject({ purged: 2, pending: [expect.anything(), expect.anything()] })
})

it("the card in Config says whether sharing is possible, after a test that writes nothing", async () => {
  await start()
  const card = () => show(async () => (await import("@/components/opencti-card")).OpenctiCard)
  on.cti.me = { capabilities: RIGHTS.slice(0, 2), api_tokens: [] }
  await card()
  await click(/^Test/)
  await says("The token lacks the permission Delete knowledge")
  expect(text()).toContain("The test writes nothing, so it can't check")
  expect(on.cti.received()).not.toContain("mutation")
})

it.each<[string, boolean, number]>([
  ["one that it read as missing", true, 2], ["none when it is there", false, 3], ["none when it couldn't be read", false, 0],
])("on a version that can't be shared to, the card names a missing right only when it was read: %s", async (_, isNamed, rights) => {
  await start()
  on.cti.version = "7.260224.0"
  on.cti.me = { capabilities: RIGHTS.slice(0, rights || 3), api_tokens: [] }
  if (!rights) on.cti.on = (name) => (name === "Rights" ? refusal("GRAPHQL_VALIDATION_FAILED") : null)
  await show(async () => (await import("@/components/opencti-card")).OpenctiCard)
  await click(/^Test/)
  await says("older ones aren't tested")
  expect(text().includes("Delete knowledge")).toBe(isNamed)
  expect(text()).not.toContain("couldn't be read")
  expect((await on.list()).opencti.canDelete).toBe(rights ? !isNamed : null)
})

it("the card and the preview ask for a new test when the last one didn't support this version yet", async () => {
  const again = "The connection has to be tested again before anything can be shared"
  await start({ sharing: { user: null, blocks: ["version"], canDelete: false } })
  await page()
  await click("Preview")
  await says(again)
  expect(text()).not.toContain("can be shared to; older ones")
  cleanup()
  await show(async () => (await import("@/components/opencti-card")).OpenctiCard)
  await says(again)
  expect(text()).not.toContain("can be shared to; older ones")
  await click(/^Test/)
  await says("Sharing to OpenCTI: possible")
  expect(text()).not.toContain(again)
})
