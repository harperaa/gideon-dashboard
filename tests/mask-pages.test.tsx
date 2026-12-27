// @vitest-environment jsdom
import fs from "node:fs/promises"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ComponentType, ReactElement } from "react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { HOST, PRIVATE, SECRET, setupMasked, V4, type Masked } from "./mask-fixture"

// The configuration pages on top of the real routes: no real value is in the page until
// one field is revealed, and no mask shows the ID it carries.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const SLOW = { timeout: 15_000 }

let base: string
let m: Masked
beforeAll(async () => {
  await fs.mkdir(path.join(process.cwd(), ".tmp"), { recursive: true })
  base = await fs.mkdtemp(path.join(process.cwd(), ".tmp", "mask-pages-"))
})
afterAll(() => fs.rm(base, { recursive: true, force: true }))
beforeEach(async () => {
  m = await setupMasked(base)
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => m.call(String(url), init))
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

/** Imported after resetModules, so page and providers share the same contexts. */
async function show(element: Promise<ReactElement>) {
  const { SidebarProvider } = await import("@/components/ui/sidebar")
  const { TooltipProvider } = await import("@/components/ui/tooltip")
  const content = await element
  return render(<TooltipProvider><SidebarProvider>{content}</SidebarProvider></TooltipProvider>)
}
async function page(load: Promise<{ default: ComponentType }>) {
  const { default: Page } = await load
  return <Page />
}
async function editor(file: string) {
  const { ServiceEditor } = await import("@/components/service-editor/service-editor")
  return <ServiceEditor file={file} />
}

const fields = () => [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")]
/** Everything in the page: its HTML, and what is in its fields. */
const everything = () => document.documentElement.outerHTML + fields().map((f) => f.value).join("\n")
/** What people see or hear. */
const visible = () =>
  [document.body.textContent, ...[...document.querySelectorAll("*")].flatMap((e) => ["title", "aria-label", "placeholder", "alt"].map((a) => e.getAttribute(a) ?? ""))].join("\n")
function expectMasked(...masks: string[]) {
  const html = everything()
  for (const v of PRIVATE) expect(html).not.toContain(v)
  expect(visible()).not.toMatch(/‹[0!]/)
  for (const mask of masks) expect(visible()).toContain(mask)
}
const found = (text: string | RegExp) => waitFor(() => expect(visible()).toMatch(text), SLOW)
const tab = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }))
/** Opens every closed section, such as the rules of a service. */
const expand = () => {
  for (const b of document.querySelectorAll<HTMLElement>('[data-slot="accordion-trigger"][aria-expanded="false"]')) fireEvent.click(b)
}

describe("pages without real values", () => {
  it("Core config, with the persona and the purge identifiers", async () => {
    await show(page(import("@/app/settings/page")))
    await found(/\*{3}\.\*{3}\.\*{3}\.42:2113/)
    await found(/….log/)
    expectMasked("[****:…:1a2b]:2112", "https://****.net", "****.net")
    // The values that are always masked, and those of the purge.
    const buttons = await screen.findAllByRole("button", { name: "Show identifiers" }, SLOW)
    expect(buttons).toHaveLength(2)
    for (const b of buttons) fireEvent.click(b)
    await found(/…yops/)
    expectMasked()
  })

  it("the purge identifiers: only counts until they are opened", async () => {
    const asked: string[] = []
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      asked.push(String(url))
      return m.call(String(url), init)
    })
    const card = async () => {
      const { PurgeIdentifiersCard } = await import("@/components/purge-identifiers-card")
      return <PurgeIdentifiersCard />
    }
    const closed = async () => {
      await found("IP addresses: 2 · Username: 1 · User-Agent: 1 · Text substrings: 1")
      expect(everything()).not.toMatch(/‹|\*{3}|…/)
      expect(fields()).toEqual([])
    }
    await show(card())
    await closed()
    expect(asked).toEqual(["/api/purge/identifiers?counts=1"])
    expect(Object.keys(JSON.parse(m.sent.at(-1)!))).toEqual(["configured", "reason", "counts"])

    fireEvent.click(screen.getByRole("button", { name: "Show identifiers" }))
    await found(/…yops/)
    expect(asked.at(-1)).toBe("/api/purge/identifiers")
    expectMasked("***.***.***.42")
    fireEvent.click(screen.getByRole("button", { name: "Hide identifiers" }))
    await closed()

    // A reload starts closed again.
    fireEvent.click(screen.getByRole("button", { name: "Show identifiers" }))
    await found(/…yops/)
    cleanup()
    await show(card())
    await closed()
  })

  it("Services, with the traffic of a masked service", async () => {
    await show(page(import("@/app/services/page")))
    await found(/Front of \*{4}\.net/)
    const link = () => document.querySelector('a[href="/events?service=web.yaml&range=24h"]')
    await waitFor(() => expect(link()?.textContent).toMatch(/^1 events · 24 h1 IPs/), SLOW)
    expectMasked("***.***.***.42:8080", "Files at ***.***.***.42")
  })

  it("the service filter of Sessions", async () => {
    await show(page(import("@/app/sessions/page")))
    const box = (await screen.findAllByRole("combobox", {}, SLOW)).find((b) => b.textContent?.includes("All services"))!
    fireEvent.click(box)
    await screen.findByRole("option", { name: "Front of ****.net · web.yaml" }, SLOW)
    expect(screen.getByRole("option", { name: "Tools" })).toBeTruthy()
    expectMasked()
  })

  it.each([
    ["web.yaml", ["***.***.***.42:8080", "Front of ****.net", "….pem"]],
    ["files.yaml", ["Files at ***.***.***.42"]],
    ["agent.yaml", ["Asks ****.net", "such as ***.***.***.42"]],
  ])("the service editor, form and YAML: %s", async (file, masks) => {
    await show(editor(file))
    await found(/apiVersion/)
    expand()
    await found(new RegExp(masks[0].replace(/[.*]/g, "\\$&")))
    expectMasked(...masks)
    tab(/^YAML$/)
    await waitFor(() => expect(fields().some((f) => f.value.includes("protocol:"))).toBe(true), SLOW)
    // The text keeps the IDs, so that it can be edited in part.
    for (const v of PRIVATE) expect(everything()).not.toContain(v)
  })

  it("Decoy Content", async () => {
    await show(page(import("@/app/decoys/page")))
    await screen.findByRole("tab", { name: "FTP files" }, SLOW)
    await screen.findByRole("button", { name: /Grafana/ }, SLOW)
    tab(/^FTP files$/)
    await found(/\/etc\/\*{4}\.conf/)
    expand()
    await found(/server \*{3}\.\*{3}/)
    expectMasked()
    tab(/^HTTP responses$/)
    await found(/fallback/i)
    expand()
    await found(/see \*{4}\.net/)
    expectMasked()
  })

  it("LLM, with its dialog", async () => {
    await show(page(import("@/app/llm/page")))
    await found(/Box \*{3}\.\*{3}\.\*{3}\.42/)
    expectMasked("http://***.***.***.42:11434", "Key: •••• set")
    fireEvent.click(screen.getAllByRole("button", { name: /^Edit/ })[0])
    await screen.findByRole("dialog", {}, SLOW)
    expectMasked()
  })

  it("Alerts, with the dialogs of a rule and a channel", async () => {
    await show(page(import("@/app/alerts/page")))
    fireEvent.click(await screen.findByRole("tab", { name: /^Rules/ }, SLOW))
    await found(/Traffic from \*{3}\.\*{3}/)
    expectMasked("Hook on ****.net")
    fireEvent.click(screen.getByRole("button", { name: "Edit" }))
    await screen.findByRole("dialog", {}, SLOW)
    expectMasked("…yops")
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SLOW)
    tab(/^Channels|^Notification channels/)
    await found(/https:\/\/\*{4}\.net/)
    expectMasked()
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0])
    const dialog = await screen.findByRole("dialog", {}, SLOW)
    expectMasked("•••• set")
    // The masks are enough to save, and to send a test.
    expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty("disabled", false)
  })

  it("Exposure", async () => {
    await show(page(import("@/app/exposure/page")))
    await found(/Edge \*{3}\.\*{3}\.\*{3}\.42 \(\*{4}\.net\)/)
    expectMasked("***.***.***.42:2113", "Front of ****.net")
  })

  it("the Infrastructure builder with a saved spec", async () => {
    await show(page(import("@/app/infrastructure/page")))
    await screen.findByTestId("spec-preview", {}, SLOW)
    fireEvent.click(screen.getAllByRole("combobox")[0])
    const item = await screen.findByRole("option", { name: "lab.yaml" }, SLOW)
    fireEvent.pointerDown(item)
    fireEvent.click(item)
    await waitFor(() => expect(screen.getByTestId("spec-preview").textContent).toContain("own-company"), SLOW)
    expand()
    await found(/passwords\.txt/)
    expectMasked("c***@***", "…yops", "/****.net/report.txt")
  })
})

describe("a masked field", () => {
  const field = () => screen.getByLabelText(/^Listen address/) as HTMLInputElement
  const eye = () => within(field().parentElement!).queryByRole("button", { name: /the real value/ })!
  const open = async () => {
    await show(editor("web.yaml"))
    await screen.findByLabelText(/^Listen address/, {}, SLOW)
  }
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }))
  const reveal = async () => {
    fireEvent.click(eye())
    await waitFor(() => expect(field().value).toBe(`${V4}:8080`), SLOW)
  }

  it("is empty with the mask as placeholder, and shows the real value until it is left", async () => {
    await open()
    expect(field().value).toBe("")
    expect(field().placeholder).toBe("***.***.***.42:8080")
    expect(eye().getAttribute("aria-pressed")).toBe("false")
    await reveal()
    expect(document.activeElement).toBe(field())
    expect(eye().getAttribute("aria-pressed")).toBe("true")
    // Only this field.
    expect(everything()).not.toContain(HOST)
    fireEvent.blur(field(), { relatedTarget: document.body })
    expect(field().value).toBe("")
    expect(everything()).not.toContain(V4)

    await reveal()
    fireEvent.click(eye())
    expect(field().value).toBe("")
    await reveal()
    cleanup()
    await open()
    expect(field().value).toBe("")
  })

  it("does not show a value that arrives after the field was left", async () => {
    await open()
    let answer = () => {}
    const wait = new Promise<void>((r) => (answer = r))
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const res = await m.call(String(url), init)
      await wait
      return res
    })
    fireEvent.click(eye())
    field().blur()
    answer()
    await new Promise((r) => setTimeout(r, 200))
    expect(field().value).toBe("")
    expect(everything()).not.toContain(V4)
  })

  it("saves what was typed, and keeps the stored value when it is emptied again", async () => {
    await open()
    fireEvent.change(field(), { target: { value: ":9" } })
    fireEvent.change(field(), { target: { value: "" } })
    expect(field().placeholder).toBe("***.***.***.42:8080")
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: "Edited" } })
    save()
    await waitFor(async () => expect(await m.read("services/web.yaml")).toMatchObject({ address: `${V4}:8080`, description: "Edited", plugin: { openAISecretKey: SECRET } }), SLOW)
    // The answer replaces what is in the form, so wait for it too: nothing is masked in this field then.
    await waitFor(() => expect(within(screen.getByLabelText(/^Description/).parentElement!).queryByRole("button")).toBeNull(), SLOW)

    fireEvent.change(field(), { target: { value: ":8081" } })
    save()
    await waitFor(async () => expect((await m.read("services/web.yaml")).address).toBe(":8081"), SLOW)
    // Then there is no older value to go back to.
    await waitFor(() => expect(eye()).toBeNull(), SLOW)
    expect(field().value).toBe(":8081")
  })

  it("can be edited in part once it is revealed", async () => {
    await open()
    await reveal()
    fireEvent.change(field(), { target: { value: `${V4}:8090` } })
    expect(field().value).toBe(`${V4}:8090`)
    save()
    await waitFor(async () => expect((await m.read("services/web.yaml")).address).toBe(`${V4}:8090`), SLOW)
    await waitFor(() => expect(everything()).not.toContain(V4), SLOW)
    expect(field().placeholder).toBe("***.***.***.42:8090")
  })

  it("can be cleared", async () => {
    await open()
    const text = screen.getByLabelText(/^Description/) as HTMLInputElement
    fireEvent.click(within(text.parentElement!).getByRole("button", { name: "Clear this field" }))
    expect(text.placeholder).not.toContain("****.net")
    save()
    await waitFor(async () => expect(await m.read("services/web.yaml")).not.toHaveProperty("description"), SLOW)
  })
})
