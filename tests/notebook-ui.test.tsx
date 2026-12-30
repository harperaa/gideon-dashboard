// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DrillProvider } from "@/components/drill/drill"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { InvestigationView } from "@/components/notebook/investigation-view"
import { internalHref, Markdown } from "@/components/notebook/markdown"
import { NotebookView } from "@/components/notebook/notebook-view"
import { NotebookProvider } from "@/components/notebook/provider"
import { StarToggle } from "@/components/notebook/star-toggle"
import { SidebarProvider } from "@/components/ui/sidebar"
import type { Notebook } from "@/lib/notebook/types"
import { applyOp } from "@/lib/server/notebook/ops"
import { NotebookError } from "@/lib/server/notebook/store"
import { assertNoLiveMarkup, ATTR_BREAK, BINARY, PAYLOADS, SCRIPT } from "./payloads"

// The "+" picker, the star, and the notebook's pages, against the real rules for changes.

const push = vi.fn()
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }), usePathname: () => "/notebook", useSearchParams: () => new URLSearchParams() }))
vi.mock("@/components/live", () => ({ LiveIndicator: () => null, useLiveEvents: () => {}, useLive: () => false }))

let nb: Notebook
let posts: { url: string; body: Record<string, unknown> }[]
let askReply: () => Response
beforeEach(() => {
  nb = { version: 1, investigations: [], bookmarks: [] }
  posts = []
  askReply = () => Response.json({ answers: [], saved: false })
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      posts.push({ url, body })
      if (url.endsWith("/ask")) return askReply()
      try {
        return Response.json(applyOp(nb, body, new Date(Date.parse("2026-01-01T00:00:00Z") + posts.length * 1000).toISOString()))
      } catch (e) {
        return Response.json({ error: (e as NotebookError).code }, { status: 409 })
      }
    }
    if (url === "/api/analyst/ask") return Response.json({ enabled: true, ready: true })
    const one = /^\/api\/notebook\/investigations\/(.+)$/.exec(url)
    if (one) return Response.json(nb.investigations.find((i) => i.id === one[1]) ?? { error: "gone" }, { status: nb.investigations.some((i) => i.id === one[1]) ? 200 : 404 })
    const members: Record<string, number[]> = {}
    nb.investigations.forEach((inv, n) => inv.items.forEach((i) => (members[i.key] ??= []).push(n)))
    return Response.json({ investigations: nb.investigations.map((i) => ({ ...i, items: i.items.length, entries: i.entries.length })), bookmarks: nb.bookmarks, members, damaged: [] })
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  push.mockReset()
})

const show = (ui: React.ReactNode) => render(<NotebookProvider><SidebarProvider><DrillProvider>{ui}</DrillProvider></SidebarProvider></NotebookProvider>)
const IP = { type: "ip", value: "203.0.113.7", snapshot: { time: "2026-01-02T03:04:05Z" } } as const
const seed = (...titles: string[]) => titles.map((title) => applyOp(nb, { op: "create", title }).id!)
const plus = () => screen.findByRole("button", { name: "Add 203.0.113.7 to an investigation" })
const badge = () => document.querySelector("[data-slot=investigation-count]")
const button = (name: string | RegExp) => screen.getByRole("button", { name })

describe("AddToInvestigation", () => {
  it("starts a new investigation with the item and a note", async () => {
    show(<AddToInvestigation item={IP} />)
    fireEvent.click(await plus())
    const dialog = await screen.findByRole("dialog")
    const add = within(dialog).getByRole("button", { name: "Add" }) as HTMLButtonElement
    expect(add.disabled).toBe(true) // no title yet
    fireEvent.change(within(dialog).getByLabelText("Investigation title"), { target: { value: "Miner" } })
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "seen twice" } })
    fireEvent.click(add)
    await waitFor(() => expect(badge()?.textContent).toBe("1"))
    expect(posts).toEqual([{ url: "/api/notebook", body: { op: "addItem", title: "Miner", item: IP, note: "seen twice" } }])
    expect(badge()?.getAttribute("title")).toBe("Miner")
  })

  it("adds to a chosen open investigation, once each, and counts all of them", async () => {
    const [a, b, closed] = seed("A", "B", "Closed one")
    applyOp(nb, { op: "addItem", investigation: closed, item: IP })
    applyOp(nb, { op: "update", investigation: closed, status: "closed" })
    show(<AddToInvestigation item={IP} />)
    await waitFor(() => expect(badge()?.textContent).toBe("1"))
    fireEvent.click(await plus())
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getAllByRole("radio").map((r) => (r.parentElement as HTMLElement).textContent)).toEqual(["New investigation", "B", "A"])
    fireEvent.click(within(dialog).getByRole("radio", { name: "A" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }))
    await waitFor(() => expect(badge()?.textContent).toBe("2"))
    expect(posts[0].body).toEqual({ op: "addItem", investigation: a, item: IP })
    expect(badge()?.getAttribute("title")?.split("\n").sort()).toEqual(["A", "Closed one"])

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    fireEvent.click(await plus())
    const again = await screen.findByRole("dialog")
    expect((within(again).getByRole("radio", { name: /^A/ }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(within(again).getByRole("button", { name: "Add" })) // B is chosen by itself
    await waitFor(() => expect(badge()?.textContent).toBe("3"))
    expect(posts[1].body).toMatchObject({ investigation: b })
  })

  describe.each([0, 1, 7, 8, 50])("with %i open investigations", (n) => {
    const titles = Array.from({ length: n }, (_, i) => `Case ${i + 1}`)
    const list = () => document.querySelector<HTMLElement>("[data-slot=open-investigations]")
    async function picker() {
      const ids = seed(...titles)
      const [closed] = seed("Closed one")
      applyOp(nb, { op: "update", investigation: closed, status: "closed" })
      show(<AddToInvestigation item={IP} />)
      fireEvent.click(await plus())
      const dialog = within(await screen.findByRole("dialog"))
      if (n) await dialog.findByRole("radio", { name: "Case 1" })
      return { ids, dialog, fresh: dialog.getByRole("radio", { name: "New investigation" }) as HTMLInputElement }
    }

    it("offers a new one outside of the list that scrolls, in the same group, and creates it", async () => {
      const { dialog, fresh } = await picker()
      const radios = within(dialog.getByRole("radiogroup", { name: "Add to investigation" })).getAllByRole("radio") as HTMLInputElement[]
      expect(radios.map((r) => r.parentElement!.textContent)).toEqual(["New investigation", ...titles.toReversed()])
      expect(new Set(radios.map((r) => r.name)).size).toBe(1)
      // The default: the latest open one, or a new one when there is none.
      expect(radios.filter((r) => r.checked)).toEqual([radios[n ? 1 : 0]])
      if (n) expect(within(dialog.getByRole("group", { name: "Open investigations" })).getAllByRole("radio")).toEqual(radios.slice(1))
      expect(list()?.querySelectorAll("input").length ?? 0).toBe(n)
      fireEvent.click(fresh)
      const title = dialog.getByLabelText("Investigation title")
      for (const control of [fresh, title, dialog.getByLabelText("Note (optional)"), dialog.getByRole("button", { name: "Cancel" }), dialog.getByRole("button", { name: "Add" })]) {
        expect(control.closest("[data-slot=open-investigations]")).toBeNull()
      }
      fireEvent.change(title, { target: { value: "Fresh" } })
      fireEvent.click(dialog.getByRole("button", { name: "Add" }))
      await waitFor(() => expect(badge()?.getAttribute("title")).toBe("Fresh"))
      expect(posts.map((p) => p.body)).toEqual([{ op: "addItem", title: "Fresh", item: IP }])
    })

    it.runIf(n)("adds to the last one of the list", async () => {
      const { ids, dialog } = await picker()
      fireEvent.click(dialog.getByRole("radio", { name: "Case 1" }))
      expect(dialog.queryByLabelText("Investigation title")).toBeNull()
      fireEvent.click(dialog.getByRole("button", { name: "Add" }))
      await waitFor(() => expect(badge()?.getAttribute("title")).toBe("Case 1"))
      expect(posts.map((p) => p.body)).toEqual([{ op: "addItem", investigation: ids[0], item: IP }])
    })
  })

  it("chooses a new one by itself for an item that is in all of the open ones", async () => {
    for (const investigation of seed("A", "B")) applyOp(nb, { op: "addItem", investigation, item: IP })
    show(<AddToInvestigation item={IP} />)
    await waitFor(() => expect(badge()?.textContent).toBe("2"))
    fireEvent.click(await plus())
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getAllByRole("radio").map((r) => [r.parentElement!.textContent, (r as HTMLInputElement).disabled, (r as HTMLInputElement).checked])).toEqual([
      ["New investigation", false, true], ["BAlready in it", true, false], ["AAlready in it", true, false],
    ])
    expect(dialog.getByLabelText("Investigation title")).toBeTruthy()
  })

  it("works from the keyboard and doesn't open the row behind it", async () => {
    const row = vi.fn()
    show(<div onClick={row} onKeyDown={row}><AddToInvestigation item={IP} /></div>)
    const trigger = await plus()
    expect(trigger.tagName).toBe("BUTTON")
    trigger.focus()
    fireEvent.click(trigger) // what Enter and Space do on a button
    const dialog = await screen.findByRole("dialog")
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    const title = within(dialog).getByLabelText("Investigation title")
    fireEvent.change(title, { target: { value: "Keys" } })
    fireEvent.submit(title.closest("form")!) // Enter in the field
    await waitFor(() => expect(nb.investigations[0]?.items).toHaveLength(1))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    fireEvent.click(trigger)
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(row).not.toHaveBeenCalled()
  })

  it("isn't there for a value that is no such thing, or without the provider", async () => {
    show(<><AddToInvestigation item={{ type: "ip", value: SCRIPT }} /><AddToInvestigation item={{ type: "command", value: " " }} /><AddToInvestigation item={{ type: "command", value: ATTR_BREAK }} /></>)
    expect(await screen.findAllByRole("button")).toHaveLength(1)
    assertNoLiveMarkup(document.body)
    cleanup()
    render(<AddToInvestigation item={IP} />)
    expect(screen.queryByRole("button")).toBeNull()
  })
})

describe("StarToggle", () => {
  const session = { type: "session", value: "s-1", snapshot: { title: "SSH" } } as const
  it("adds and removes a bookmark without opening the row behind it", async () => {
    const row = vi.fn()
    show(<div onClick={row}><StarToggle item={session} /></div>)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    await waitFor(() => {
      fireEvent.click(button("Add bookmark"))
      expect(posts).toHaveLength(1)
    })
    await waitFor(() => expect(button("Remove bookmark").getAttribute("aria-pressed")).toBe("true"))
    expect(nb.bookmarks).toMatchObject([{ key: "session:s-1", snapshot: { title: "SSH" } }])
    fireEvent.click(button("Remove bookmark"))
    await waitFor(() => expect(button("Add bookmark").getAttribute("aria-pressed")).toBe("false"))
    expect(nb.bookmarks).toEqual([])
    expect(row).not.toHaveBeenCalled()
  })
  it("is only for sessions and events", async () => {
    show(<><StarToggle item={IP} /><StarToggle item={{ type: "event", value: "e@2026-01-01T00:00:00Z" }} /></>)
    expect(await screen.findAllByRole("button")).toHaveLength(1)
  })
})

describe("Markdown", () => {
  const html = (source: string) => {
    cleanup()
    return render(<Markdown source={source} />).container
  }
  it("shows HTML, scripts and images as text", () => {
    for (const p of [...PAYLOADS, BINARY, "<svg onload=alert(1)>", "![x](http://evil.example/x.png)", "![x](data:image/png;base64,AA)", "a <b>b</b> c", "<!-- c -->", "[x]: javascript:alert(1)\n\n[x]"]) {
      const root = html(p)
      assertNoLiveMarkup(root)
      expect(root.querySelector("a, b, svg")).toBeNull()
    }
    expect(html(SCRIPT).textContent).toBe(SCRIPT)
    expect(html("![x](http://evil.example/x.png)").textContent).toBe("![x](http://evil.example/x.png)")
  })
  it("links to pages of the dashboard only, and spells out every other address", () => {
    const link = html("[thread](/sessions?ip=192.0.2.1#x)").querySelector("a")
    expect([link?.getAttribute("href"), link?.textContent]).toEqual(["/sessions?ip=192.0.2.1#x", "thread"])
    for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "http://evil.example/", "//evil.example/", "/\\evil.example/", "data:text/html,x", "/api/notebook/export", "mailto:a@evil.example", "sessions"]) {
      const root = html(`[safe](<${href}>)`)
      expect(root.querySelector("a"), href).toBeNull()
      expect(root.textContent).toContain("safe (")
    }
    expect(html("see http://evil.example/x").querySelector("a")).toBeNull()
    expect(html("see http://evil.example/x").textContent).toBe("see http://evil.example/x")
    expect([internalHref("/\t/evil.example"), internalHref("/a/../api/x"), internalHref("/events")]).toEqual([null, null, "/events"])
  })
  it("formats the rest, and survives absurd nesting", () => {
    const root = html("# Title\n\n**bold** *em* `code`\n\n- one\n- two\n\n```\nblock\n```")
    expect([...root.querySelectorAll("strong, em, code, li, pre")].map((e) => e.textContent)).toEqual(["bold", "em", "code", "one", "two", "block"])
    expect(html(`${">".repeat(5000)} x`).textContent).toContain("x")
    expect(html(`${"[".repeat(5000)}x`).textContent).toContain("x")
  })
})

describe("investigation page", () => {
  const session = (n: number) => ({ type: "session", value: `s-${n}`, snapshot: { protocol: "SSH", title: `session ${n}`, time: `2026-01-0${9 - n}T00:00:00Z` } })
  function open() {
    const id = applyOp(nb, { op: "addItem", title: ATTR_BREAK, item: IP, note: SCRIPT }).id!
    for (const n of [1, 2, 3, 4]) applyOp(nb, { op: "addItem", investigation: id, item: session(n) })
    applyOp(nb, { op: "addItem", investigation: id, item: { type: "command", value: BINARY + PAYLOADS.join(" ") } })
    show(<InvestigationView id={id} />)
    return id
  }

  it("groups the items, orders the timeline, and shows everything as text", async () => {
    const id = open()
    applyOp(nb, { op: "addEntry", investigation: id, body: PAYLOADS.join("\n\n"), refs: ["session:s-1"] })
    const items = within(await screen.findByRole("region", { name: "Items" }))
    expect(items.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["IP (1)", "Session (4)", "Command (1)"])
    const line = [...screen.getByRole("region", { name: "Timeline" }).querySelectorAll("li button")].map((b) => b.textContent)
    expect(line).toEqual(["203.0.113.7", "session 4", "session 3", "session 2", "session 1"])
    const body = () => document.querySelector("[data-slot=comments] [data-slot=markdown]")?.textContent
    expect(body()).toBe(SCRIPT) // a short thread is open from the start
    fireEvent.click(items.getByRole("button", { name: "Comments (1)" }))
    expect(body()).toBeUndefined()
    fireEvent.click(items.getByRole("button", { name: "Comments (1)" }))
    expect(body()).toBe(SCRIPT)
    assertNoLiveMarkup(document.body)
  })

  it("comments on an item, and refers to ticked items in a note", async () => {
    open()
    const items = within(await screen.findByRole("region", { name: "Items" }))
    fireEvent.click(items.getAllByRole("button", { name: "Add a comment" })[1])
    fireEvent.change(items.getByLabelText("Write a comment"), { target: { value: "odd" } })
    fireEvent.click(items.getByRole("button", { name: "Comment" }))
    await waitFor(() => expect(nb.investigations[0].items[1].comments).toMatchObject([{ body: "odd" }]))
    fireEvent.click(items.getByRole("checkbox", { name: "Select session 2" }))
    fireEvent.change(screen.getByLabelText("Write a note"), { target: { value: "both *here*" } })
    fireEvent.click(button("Add note"))
    await waitFor(() => expect(nb.investigations[0].entries).toMatchObject([{ body: "both *here*", refs: ["session:s-2"] }]))
  })

  it("asks about ticked items by key, three at most, and never sends the others", async () => {
    const id = open()
    const items = within(await screen.findByRole("region", { name: "Items" }))
    const ask = within(await screen.findByRole("region", { name: "Ask the analyst" }))
    const tick = (name: string) => fireEvent.click(items.getByRole("checkbox", { name: `Select ${name}` }))
    const send = () => ask.getByRole("button", { name: "Ask" }) as HTMLButtonElement
    fireEvent.change(ask.getByLabelText("Question"), { target: { value: "Why?" } })
    tick("203.0.113.7")
    expect(ask.getByText(/takes sessions and files only/)).toBeTruthy()
    expect(send().disabled).toBe(true)
    for (const n of [1, 2, 3, 4]) tick(`session ${n}`)
    expect(send().disabled).toBe(true)
    expect(ask.getByText("Ask about 3 items at most at a time")).toBeTruthy()
    tick("session 4")
    askReply = () => {
      nb.investigations[0].entries.push({ id: "run", at: "2026-01-01T00:00:00Z", body: "Why?", refs: [], answers: [{ key: "session:s-1", answer: `${SCRIPT} [x](/events)`, provider: "p", model: "m" }, { key: "session:s-2", error: "rate_limited" }] })
      return Response.json({ answers: [], saved: true })
    }
    fireEvent.click(send())
    await screen.findByText("Model output, may be wrong")
    expect(posts.at(-1)).toEqual({ url: `/api/notebook/investigations/${id}/ask`, body: { question: "Why?", items: ["session:s-1", "session:s-2", "session:s-3"] } })
    expect(screen.getByText(`${SCRIPT} [x](/events)`)).toBeTruthy() // no Markdown in an answer
    assertNoLiveMarkup(document.body)
  })

  it("can only be reopened once closed", async () => {
    open()
    fireEvent.click(await screen.findByRole("button", { name: "Close investigation" }))
    await screen.findByRole("button", { name: "Reopen" })
    expect(screen.queryByRole("checkbox")).toBeNull()
    expect(screen.queryByLabelText("Write a note")).toBeNull()
    expect(screen.queryByRole("region", { name: "Ask the analyst" })).toBeNull()
    fireEvent.click(button("Reopen"))
    await screen.findByLabelText("Write a note")
  })

  it("defangs the indicators until raw addresses are asked for, also in the export links", async () => {
    open()
    const box = within(await screen.findByRole("region", { name: "Indicators and export" }))
    const href = () => screen.getByText("Export Markdown").closest("a")!.getAttribute("href")
    expect(box.getByText("203[.]0[.]113[.]7")).toBeTruthy()
    expect(href()).not.toContain("raw")
    fireEvent.click(box.getByRole("switch"))
    expect(box.getByText("203.0.113.7")).toBeTruthy()
    expect(href()).toContain("raw=1")
  })
})

describe("notebook page", () => {
  it("lists open investigations first, and filters bookmarks by tag", async () => {
    const [a] = seed("Old", "Current")
    applyOp(nb, { op: "update", investigation: a, status: "closed" })
    for (const n of [1, 2]) applyOp(nb, { op: "bookmark", item: { type: "session", value: `s-${n}`, snapshot: { title: `mark ${n}` } } })
    applyOp(nb, { op: "tag", key: "session:s-1", tags: ["miner"] })
    show(<NotebookView />)
    await screen.findByText("Current")
    expect(screen.queryByText("Old")).toBeNull()
    fireEvent.click(screen.getByRole("radio", { name: "Closed" }))
    expect(screen.getByText("Old").closest("a")?.getAttribute("href")).toBe(`/notebook/${a}`)
    fireEvent.click(button("miner"))
    expect(screen.getByText("mark 1")).toBeTruthy()
    expect(screen.queryByText("mark 2")).toBeNull()
  })
  it("asks before a bookmark with comments goes", async () => {
    applyOp(nb, { op: "bookmark", item: { type: "session", value: "s-1", snapshot: { title: "mark" } } })
    applyOp(nb, { op: "addComment", key: "session:s-1", body: "keep" })
    show(<NotebookView />)
    fireEvent.click(await screen.findByRole("button", { name: "Remove bookmark" }))
    const dialog = await screen.findByRole("alertdialog")
    expect(posts).toEqual([])
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    await waitFor(() => expect(nb.bookmarks).toEqual([]))
  })
})
