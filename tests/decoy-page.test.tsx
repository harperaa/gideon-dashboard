// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import DecoysPage from "@/app/decoys/page"
import { SidebarProvider } from "@/components/ui/sidebar"
import { BAIT_TEMPLATES } from "@/lib/bait"
import { DECOYS, decoyList } from "@/lib/decoys"
import type { ServiceConfig, ServiceFile } from "@/lib/types"

// The Decoy Content page: the pack as text, adding through the confirmation dialog, and
// what the two editors send.

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/decoys",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

const HTML = '<img src=x onerror="alert(1)">'
const http: ServiceConfig = {
  protocol: "http",
  address: ":8080",
  description: "Site",
  commands: [{ regex: "^/$", handler: HTML }, { regex: "^/ai$", plugin: "LLMHoneypot" }],
  fallbackCommand: { handler: "nope" },
}
let services: ServiceFile[]
let sent: { url: string; body: unknown }[]

beforeEach(() => {
  services = [
    { file: "ftp-2121.yaml", enabled: true, config: DECOYS.get("ftp-2121.yaml")!.config },
    { file: "site.yaml", enabled: true, config: http },
  ]
  sent = []
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.body) sent.push({ url, body: JSON.parse(String(init.body)) })
      const one = /^\/api\/config\/decoys\/(.+)$/.exec(url)
      const body = one
        ? { file: one[1], source: DECOYS.get(one[1])!.source, config: DECOYS.get(one[1])!.config }
        : url === "/api/config/decoys"
          ? init?.body ? { written: [] } : { decoys: decoyList() }
          : url === "/api/config/services"
            ? { services }
            : url === "/api/config/bait" ? { templates: [...BAIT_TEMPLATES.values()], operator: ["own-notes"], directory: "ok", seed: true } : {}
      return new Response(JSON.stringify(body))
    }),
  )
  render(<SidebarProvider><DecoysPage /></SidebarProvider>)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }))
const panel = () => within(screen.getByRole("tabpanel"))
const save = () => panel().getByRole("button", { name: "Save" }) as HTMLButtonElement

it("shows a decoy as text and adds it through the confirmation dialog", async () => {
  fireEvent.click(await screen.findByRole("button", { name: /Grafana/ }))
  await screen.findByText(DECOYS.get("http-3000-grafana.yaml")!.source)
  const section = screen.getByRole("region", { name: "Bait paths and responses" })
  expect(section.textContent).toContain("<!DOCTYPE html>")
  expect(section.querySelector("html, form, script, title")).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Add as service" }))
  const dialog = within(await screen.findByRole("dialog"))
  fireEvent.click(await dialog.findByRole("button", { name: "Write 1 service(s)" }))
  await waitFor(() => expect(sent).toEqual([{ url: "/api/config/decoys", body: { files: ["http-3000-grafana.yaml"], overwrite: [] } }]))
})

it("warns about real credentials and lists the bait templates by category", async () => {
  expect(screen.getByText(/never real credentials/)).toBeTruthy()
  tab("Bait templates")
  const documents = within(await screen.findByRole("region", { name: "Documents" }))
  expect(documents.getAllByRole("button").map((b) => b.querySelector("code")!.textContent)).toEqual([
    "passwords", "salaries-csv", "finance-report", "employee-directory",
  ])
  expect(within(screen.getByRole("region", { name: "Your own templates" })).getByText("own-notes")).toBeTruthy()
})

it("edits the FTP tree, blocks invalid entries and keeps the draft across tabs", async () => {
  await screen.findByRole("button", { name: /Grafana/ })
  tab("FTP files")
  const base = services[0].config!.ftp!.files as { path: string }[]
  expect(save().disabled).toBe(true)
  fireEvent.click(panel().getByRole("button", { name: `Delete ${base[0].path}` }))
  fireEvent.click(panel().getByRole("button", { name: "Add entry" }))
  const field = async (label: RegExp, value: string) => fireEvent.change(await panel().findByLabelText(label), { target: { value } })
  await field(/^Path/, "notes.txt")
  expect(save().disabled).toBe(true)
  tab("HTTP responses")
  tab("FTP files")
  await field(/^Path/, "/notes.txt")
  await field(/^Content/, "synthetic")
  fireEvent.click(save())
  await waitFor(() =>
    expect(sent).toEqual([
      { url: "/api/config/services/ftp-2121.yaml/content", body: { base, files: [...base.slice(1), { path: "/notes.txt", content: "synthetic" }] } },
    ]),
  )
})

it("sends only the edited HTTP responses", async () => {
  await screen.findByRole("button", { name: /Grafana/ })
  tab("HTTP responses")
  fireEvent.click(panel().getByRole("button", { name: /\^\/ai\$/ }))
  expect(await panel().findByText("The LLMHoneypot plugin generates this response")).toBeTruthy()
  fireEvent.click(panel().getByRole("button", { name: /\^\/\$/ }))
  const body = (await panel().findByLabelText(/handler/)) as HTMLTextAreaElement
  expect(body.value).toBe(HTML)
  fireEvent.change(body, { target: { value: "new" } })
  expect(save().disabled).toBe(false)
  fireEvent.change(body, { target: { value: HTML } })
  expect(save().disabled).toBe(true)
  fireEvent.change(body, { target: { value: "new" } })
  fireEvent.click(save())
  await waitFor(() =>
    expect(sent).toEqual([{ url: "/api/config/services/site.yaml/content", body: { responses: [{ rule: 0, regex: "^/$", was: HTML, handler: "new" }] } }]),
  )
})
