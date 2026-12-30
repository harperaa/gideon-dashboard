// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import fs from "node:fs"
import type { ComponentType } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { SharedList } from "@/lib/share"
import { MARKER } from "./always-mask-fixture"
import { json, KEY, pub } from "./otx-util"
import { dropped, hash, ran, withShare, type WithShare } from "./share-util"

// The Share page and what the purge dialog says, on top of the real routes and the stand-in.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/share", useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }) }))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const SLOW = { timeout: 20_000 }

let on: WithShare
let sent: string[]
/** Requests without an answer yet. */
const open = new Set<Promise<Response>>()
beforeEach(() => {
  sent = []
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
})
afterEach(async () => {
  cleanup()
  // What the page still asked for ends in this test, and not after the last one.
  while (open.size) await Promise.allSettled(open)
  await on?.close()
  vi.restoreAllMocks()
})

async function start(options: Parameters<typeof withShare>[0] = {}) {
  on = await withShare(options)
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.body) sent.push(String(init.body))
    const answer = on.own.call(String(url), init)
    open.add(answer)
    const done = () => void open.delete(answer)
    answer.then(done, done)
    return answer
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
const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>("button", { name }, SLOW)
const click = async (name: string | RegExp) => {
  const b = await button(name)
  await waitFor(() => expect(b.disabled).toBe(false), SLOW)
  fireEvent.click(b)
}
const boxes = () => screen.getAllByRole<HTMLInputElement>("checkbox")

it("previews, shares what is checked, and removes it again", async () => {
  await start({ lists: { ips: [pub(9)] }, events: [ran(pub(1)), ran(pub(2)), ran(pub(9)), dropped(pub(1), hash("a"))] })
  await page()
  await waitFor(() => expect(text()).toContain("Nothing has been shared yet."), SLOW)
  await click("Preview")
  await waitFor(() => expect(text()).toContain("0 of 3 selected"), SLOW)
  // All that would be sent is there, and nothing is chosen.
  for (const part of [pub(1), pub(2), hash("a"), "Source of hostile activity", "File left by a hostile source", "IP addresses that ran commands or left files"]) expect(text()).toContain(part)
  expect(text()).toContain("1 left out:")
  expect(text()).toContain("On the masking list, not a public address, or part of your own activity: 1")
  expect(boxes().map((b) => b.checked)).toEqual([false, false, false])
  expect(await button("Share 0 to OTX")).toHaveProperty("disabled", true)
  expect((await screen.findByLabelText<HTMLInputElement>("Pulse name")).value).toBe("Hostile activity indicators")
  expect(screen.getByRole("switch", { name: "Share publicly" }).getAttribute("aria-checked")).toBe("false")

  fireEvent.click(screen.getByRole("checkbox", { name: `Select ${pub(1)}` }))
  await click("Share 1 to OTX")
  await waitFor(() => expect(text()).toContain("TLP:AMBER"), SLOW)
  await waitFor(() => expect(text()).toContain("0 of 2 selected"), SLOW)
  expect(on.server.created().map((p) => [p.public, p.TLP, p.indicators.map((i) => i.indicator)])).toEqual([[false, "amber", [pub(1)]]])
  // The browser named no value, and the pages have nothing of the operator's.
  for (const body of sent) expect(body).not.toMatch(/203\.0\.113|aaaaaaaa/)
  expect(document.documentElement.outerHTML).not.toContain(pub(9))
  expect(document.documentElement.outerHTML).not.toMatch(MARKER)
  const link = screen.getByRole("link", { name: "Open in OTX" })
  expect([link.getAttribute("href"), link.getAttribute("rel"), link.getAttribute("target")]).toEqual([`https://otx.alienvault.com/pulse/${on.ledger()[0].pulse}`, "noopener noreferrer", "_blank"])

  await click("Remove pulse")
  const dialog = await screen.findByRole("alertdialog", {}, SLOW)
  expect(dialog.textContent).toContain("Copies that others made can't be recalled.")
  expect(on.server.all.size).toBe(1)
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove pulse" }))
  await waitFor(() => expect(on.server.all.size).toBe(0), SLOW)
  await waitFor(() => expect(screen.queryByRole("link", { name: "Open in OTX" })).toBeNull(), SLOW)
})

it("warns before something is public, and takes amber away then", async () => {
  await start()
  await page()
  await click("Preview")
  await click("Select all")
  fireEvent.click(await screen.findByRole("switch", { name: "Share publicly" }, SLOW))
  await waitFor(() => expect(text()).toContain("Once it is public, anyone can copy it at once. Removing it later may not undo that."), SLOW)
  await click("Share 3 publicly to OTX")
  await waitFor(() => expect(on.server.created()).toHaveLength(1), SLOW)
  expect(on.server.created()[0]).toMatchObject({ public: true, TLP: "green" })
})

it("saves the chosen rows as a file, and keeps them chosen", async () => {
  await start()
  const files: Blob[] = []
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => (files.push(b), "blob:x"), revokeObjectURL: () => {} }))
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
  await page()
  await click("Preview")
  fireEvent.click(await screen.findByRole("checkbox", { name: `Select ${hash("a")}` }, SLOW))
  await click("Download STIX 2.1 file")
  await waitFor(() => expect(files).toHaveLength(1), SLOW)
  await waitFor(() => expect(text()).toContain("1 of 3 selected"), SLOW)
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: `Select ${hash("a")}` }).checked).toBe(true)
  expect(on.otx.seen).toEqual([])
})

it("says so when OTX gave no clear answer, and looks for it", async () => {
  await start()
  on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? (on.server.create(body), json({}, 500)) : null)
  await page()
  await click("Preview")
  await click("Select all")
  await click("Share 3 to OTX")
  await waitFor(() => expect(text()).toContain("it isn't known whether OTX has this pulse"), SLOW)
  expect(text()).toContain("Outcome unknown")
  await click("Look for it at OTX")
  await waitFor(() => expect(screen.queryByRole("link", { name: "Open in OTX" })).not.toBeNull(), SLOW)
})

it("says why it can't share", async () => {
  await start({ key: null })
  await page()
  await click("Preview")
  await waitFor(() => expect(text()).toContain("No OTX key is set. Sharing and downloading need one"), SLOW)
  expect(text()).toContain("3 left out:")
  expect(screen.queryAllByRole("checkbox")).toEqual([])

  on.saveLists({ maskOnlyIps: [] })
  await click("New preview")
  await waitFor(() => expect(text()).toContain("The masking list has no address of the sensor"), SLOW)
  expect(screen.queryAllByRole("checkbox")).toEqual([])
  expect(document.documentElement.outerHTML).not.toContain(KEY)
})

it("shows a name as plain text, whatever is in it", async () => {
  await start()
  const { SharedPulses } = await import("@/components/share/shared-pulses")
  const list: SharedList = {
    damaged: false,
    opencti: { shares: [], damaged: false, canDelete: null },
    pulses: [{ id: "1", service: "otx", name: "<img src=x onerror=alert(1)> [a](https://example.com) \u202eleft\u0007", public: false, tlp: "amber", at: Date.now(), state: "shared", items: [{ n: 0, type: "ip", value: pub(1), state: "shared", listed: true }], purged: 2, pending: 1 }],
  }
  await show(async () => function List() {
    return <SharedPulses list={list} onChanged={() => {}} />
  })
  expect(text()).toContain("<img src=x onerror=alert(1)> [a](https://example.com)")
  expect(text()).not.toMatch(/[\u202e\u0007]/)
  expect(document.querySelector("img, a")).toBeNull()
  expect(text()).toContain("On the masking list by now, or left by an address on it: better remove it")
  expect(text()).toContain("OTX still has to remove 1.")
  expect(await button("Try removal again")).toBeTruthy()
})

it("deletes a record whose pulse can't be found any more only after a warning", async () => {
  await start({ events: [ran(pub(1)), ran(pub(2))] })
  on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? (on.server.create(body), json({}, 500)) : null)
  await on.share()
  on.saveLists({ ips: [pub(1)] })
  const { purgeShared } = await import("@/lib/server/share/ledger")
  const { ownOf } = await import("@/lib/server/purge-stores")
  purgeShared(ownOf({ ips: [pub(1)], usernames: [], userAgents: [], strings: [] }))
  fs.rmSync(on.file("shared.key"))
  await page()
  await waitFor(() => expect(text()).toContain("The marks to know this pulse by are missing"), SLOW)
  expect(text()).not.toContain("This record can be deleted once it is certain")
  await click("Delete this record")
  await waitFor(() => expect(text()).toContain("OTX may still have what was purged. Once this record is deleted"), SLOW)
  await click("Cancel")
  expect(on.ledger()).toHaveLength(1)
  expect(sent.join()).not.toContain("forget")
  await click("Delete this record")
  const dialog = await screen.findByRole("alertdialog", {}, SLOW)
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete this record" }))
  await waitFor(() => expect(text()).toContain("Nothing has been shared yet."), SLOW)
  expect(on.ledger()).toEqual([])
})

it("is what the purge dialog tells about, before and after", async () => {
  await start()
  await on.share()
  on.saveLists({ ips: [pub(1)] })
  on.server.first = () => (req) => void req.socket.destroy()
  await show(async () => (await import("@/components/purge-button")).PurgeButton)
  await click(/^Purge own test data \(\d+\)$/)
  const dialog = await screen.findByRole("dialog", {}, SLOW)
  await waitFor(() => expect(dialog.textContent).toContain("Some of this was shared to OTX or OpenCTI."), SLOW)
  expect(dialog.textContent).toContain("copies that others made can't be taken back.")
  const go = within(dialog).getAllByRole<HTMLButtonElement>("button").find((b) => /^(?:Purge|Delete|Confirm)/.test(b.textContent!))!
  fireEvent.click(go)
  await waitFor(() => expect(on.ledger()[0].purged).toBe(2), SLOW)
  await waitFor(() => expect(text()).toContain("OTX has not removed what was shared yet."), SLOW)
})
