// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CanaryBadge, CanaryView } from "@/components/canary-event"
import { Canaries } from "@/components/decoys/canaries"
import { canaryOf, readHit } from "@/lib/canary"
import type { GideonEvent } from "@/lib/types"
import { assertNoLiveMarkup, ATTR_BREAK, BINARY, BINARY_SHOWN, SCRIPT } from "./payloads"

// The Canaries tab: a value shows once and stays in the page's memory only, and labels
// and hit fields are only ever text.

const VALUE = "bait-value-2718281828"
const CANARY = { id: "app-database", type: "credential", label: "app-database", createdAt: "2026-01-02T03:04:05Z", revokedAt: null, placements: [{ service: "ftp", location: "/backup/.env" }], hitCount: 2, lastHitAt: "2026-01-03T03:04:05Z" }

let canaries: object[]
let hits: object[]
let minted: () => Response
let calls: { url: string; method: string; body?: unknown }[]
let stored: string[]

beforeEach(() => {
  canaries = [CANARY]
  hits = []
  minted = () => Response.json({ ...CANARY, username: "svc", password: VALUE }, { status: 201 })
  calls = []
  stored = []
  vi.spyOn(Storage.prototype, "setItem").mockImplementation((k, v) => void stored.push(`${k}=${v}`))
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET"
      calls.push({ url, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
      if (method === "POST") return minted()
      if (method === "DELETE") return new Response(null, { status: 204 })
      return Response.json(url.endsWith("/hits") ? { hits } : { canaries })
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }))
const writes = () => calls.filter((c) => c.method !== "GET")

async function openForm() {
  render(<Canaries ready />)
  await screen.findByText("/backup/.env")
  click("New canary")
  await screen.findByRole("dialog")
}

describe("canaries tab", () => {
  it("asks for nothing while misconfigured", () => {
    render(<Canaries ready={false} />)
    expect(screen.getByText(/Canaries are misconfigured/)).toBeTruthy()
    expect(calls).toEqual([])
  })

  it("shows a new value once, and keeps it out of storage and URLs", async () => {
    await openForm()
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "app-database" } })
    fireEvent.change(screen.getByLabelText("Username (optional)"), { target: { value: "svc" } })
    click("Add a place")
    fireEvent.change(screen.getByLabelText("Service"), { target: { value: "ftp" } })
    fireEvent.change(screen.getByLabelText("Location"), { target: { value: "/backup/.env" } })
    click("Create")
    await screen.findByText(VALUE)
    expect(writes()).toEqual([{ url: "/api/canaries", method: "POST", body: { type: "credential", label: "app-database", username: "svc", placements: [{ service: "ftp", location: "/backup/.env" }] } }])
    expect(screen.getByText(/shown only this once/)).toBeTruthy()

    const write = vi.fn(async () => {})
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText: write } }))
    click("Copy Password")
    await waitFor(() => expect(write).toHaveBeenCalledWith(VALUE))

    // A stray Escape doesn't lose it; the button drops it for good.
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    expect(screen.getByText(VALUE)).toBeTruthy()
    click("I've copied it")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(document.documentElement.outerHTML).not.toContain(VALUE)
    click("New canary")
    await screen.findByRole("dialog")
    expect(document.documentElement.outerHTML).not.toContain(VALUE)

    expect(stored.join("\n")).not.toContain(VALUE)
    expect(document.cookie + location.href + JSON.stringify(history.state) + JSON.stringify(calls)).not.toContain(VALUE)
  })

  it("won't send what gideon refuses, and shows why creating failed", async () => {
    await openForm()
    const create = () => screen.getByRole<HTMLButtonElement>("button", { name: "Create" })
    expect(create().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "app-database" } })
    expect(create().disabled).toBe(false)
    fireEvent.change(screen.getByLabelText("Username (optional)"), { target: { value: "-svc" } })
    expect(create().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText("Username (optional)"), { target: { value: "" } })
    minted = () => Response.json({ error: "A canary with this name already exists", code: "exists" }, { status: 409 })
    click("Create")
    expect((await screen.findByRole("alert")).textContent).toContain("already exists")
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("app-database")
  })

  it("revokes only after confirmation", async () => {
    render(<Canaries ready />)
    await screen.findByText("/backup/.env")
    click("Revoke")
    const dialog = within(await screen.findByRole("alertdialog"))
    expect(writes()).toEqual([])
    fireEvent.click(dialog.getByRole("button", { name: "Revoke" }))
    await waitFor(() => expect(writes()).toEqual([{ url: "/api/canaries/app-database", method: "DELETE" }]))
  })

  it("says what was done with prompt bait, and where", async () => {
    canaries = [{ ...CANARY, id: "prompt-bait-mcp-8000-0a1b2c3d4e", type: "prompt_bait", label: "mcp :8000" }]
    const canary = { DateTime: CANARY.createdAt, SourceIp: "192.0.2.1", Canary: { Where: "mcp_params", FirstHit: false } }
    hits = ["fetch", SCRIPT].map((Action) => readHit({ ...canary, Canary: { ...canary.Canary, Action } })!)
    render(<Canaries ready />)
    expect(await screen.findByText("Prompt bait")).toBeTruthy()
    click("Use history")
    await screen.findByText("Bait token seen again")
    expect(screen.getAllByText("MCP parameters")).toHaveLength(2)
    expect(screen.getByText(SCRIPT)).toBeTruthy()
    assertNoLiveMarkup(document.body)
  })

  it("shows hostile labels, places and hits as text", async () => {
    canaries = [{ ...CANARY, label: SCRIPT, type: ATTR_BREAK, placements: [{ service: BINARY, location: SCRIPT }], revokedAt: "not a date" }]
    hits = [{ at: "nope", eventId: SCRIPT, protocol: ATTR_BREAK, ip: SCRIPT, port: ATTR_BREAK, service: BINARY, where: "constructor", first: true, revoked: true }]
    render(<Canaries ready />)
    expect((await screen.findAllByText(SCRIPT)).length).toBeGreaterThan(0)
    assertNoLiveMarkup(document.body)
    expect(document.body.textContent).toContain(BINARY_SHOWN)
    click("Use history")
    await waitFor(() => expect(document.querySelector("[data-slot=canary-hit]")).toBeTruthy())
    const hit = document.querySelector("[data-slot=canary-hit]")!
    expect(hit.textContent).toContain("constructor")
    expect(hit.textContent).toContain(SCRIPT)
    assertNoLiveMarkup(document.body)
    for (const a of document.querySelectorAll("a")) expect(a.getAttribute("href")).toMatch(/^\/(?:events|sessions)\?/)
  })
})

describe("canary events", () => {
  const event = (Canary: unknown, Msg = "Canary triggered") => ({ Msg, Canary }) as GideonEvent

  it("get a badge", () => {
    const { container, rerender } = render(<CanaryBadge event={event({ CanaryID: "a" })} />)
    expect(container.textContent).toContain("Canary used")
    rerender(<CanaryBadge event={event({ CanaryID: "a" }, "New Event")} />)
    expect(container.innerHTML).toBe("")
  })

  it.each([["tcp_payload", "TCP data"], ["mcp_header", "MCP header"], ["mcp_method", "MCP method"], ["mcp_params", "MCP parameters"], ["new_place", "new_place"]])("say where it was used: %s", (Where, text) => {
    const { container } = render(<CanaryView canary={canaryOf(event({ CanaryID: "a", Where }))!} />)
    expect(container.textContent).toContain(text)
    if (text !== Where) expect(container.textContent).not.toContain(Where)
  })

  it("show every field as text", () => {
    const e = event({ CanaryID: SCRIPT, Type: ATTR_BREAK, Label: SCRIPT, PlacedIn: [{ Service: SCRIPT, Location: BINARY }], Where: SCRIPT, HitCount: 3, Revoked: true })
    render(<CanaryView canary={canaryOf(e)!} />)
    expect(document.body.textContent).toContain(SCRIPT)
    expect(document.body.textContent).toContain(BINARY_SHOWN)
    assertNoLiveMarkup(document.body)
  })

  it("say what was done with prompt bait", () => {
    const show = (Action?: string) => render(<CanaryView canary={canaryOf(event({ CanaryID: "note", Type: "prompt_bait", Where: "command", Action }))!} />).container.textContent
    expect(show("fetch")).toMatch(/Prompt bait.*What it did.*Bait token seen again/)
    expect(show("echo")).toMatch(/Prompt bait.*What it did.*Did what the planted text asks/)
    expect(show(SCRIPT)).toContain(SCRIPT)
    expect(show()).not.toContain("What it did")
    assertNoLiveMarkup(document.body)
  })
})
