// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DrillProvider } from "@/components/drill/drill"
import { InvestigationView } from "@/components/notebook/investigation-view"
import { NotebookView } from "@/components/notebook/notebook-view"
import { NotebookProvider } from "@/components/notebook/provider"
import { SidebarProvider } from "@/components/ui/sidebar"
import type { Notebook, NotebookOp } from "@/lib/notebook/types"
import { newMarks, withMarks, type Marks } from "@/lib/server/notebook/marks"
import { applyOp } from "@/lib/server/notebook/ops"
import type { NotebookError } from "@/lib/server/notebook/store"
import { assertNoLiveMarkup, ATTR_BREAK, BINARY, SCRIPT } from "./payloads"

// Selecting text in the notebook, the toolbar, and the way between a text and its comment,
// against the real rules for changes.

const push = vi.fn()
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }), usePathname: () => "/notebook", useSearchParams: () => new URLSearchParams() }))
vi.mock("@/components/live", () => ({ LiveIndicator: () => null, useLiveEvents: () => {}, useLive: () => false }))

let nb: Notebook
let marks: Marks
let posts: Record<string, unknown>[]
let coarse: boolean
let clock: number
beforeEach(() => {
  nb = { version: 1, investigations: [], bookmarks: [] }
  marks = newMarks()
  posts = []
  coarse = false
  clock = 0
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: coarse && q.includes("coarse"), addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      posts.push(body)
      try {
        return Response.json(apply(body as NotebookOp))
      } catch (e) {
        return Response.json({ error: (e as NotebookError).code }, { status: 409 })
      }
    }
    if (url === "/api/analyst/ask") return Response.json({ enabled: false, ready: false })
    if (!url.startsWith("/api/notebook")) return Response.json({ error: "none" }, { status: 404 })
    const one =/^\/api\/notebook\/investigations\/(.+)$/.exec(url)
    if (one) return Response.json(withMarks(nb, marks, { investigation: one[1] }).investigations.find((i) => i.id === one[1]))
    const { investigations, bookmarks } = withMarks(nb, marks, { bookmarks: true })
    return Response.json({ investigations: investigations.map((i) => ({ ...i, items: i.items.length, entries: i.entries.length })), bookmarks, members: {}, damaged: [], damagedMarks: ["ir-notebook-marks.damaged-x.json"] })
  }))
})
afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
  vi.unstubAllGlobals()
  push.mockReset()
})

const apply = (op: NotebookOp) => applyOp(nb, op, new Date(Date.parse("2026-01-01T00:00:00Z") + ++clock * 1000).toISOString(), marks)
const show = (ui: React.ReactNode) => render(<NotebookProvider><SidebarProvider><DrillProvider>{ui}</DrillProvider></SidebarProvider></NotebookProvider>)
const URL_ITEM = "http://files.example.com/a.sh"
const ANSWER = "It fetched a file.\nThen it used T1105 and left."

function seed(value = URL_ITEM, type: "url" | "command" = "url") {
  const id = apply({ op: "addItem", title: "Case", summary: "Came in twice.", item: { type, value } } as NotebookOp).id!
  apply({ op: "addItem", investigation: id, item: { type: "session", value: "s-1", snapshot: { title: "root on the shell", service: "SSH interactive" } } } as NotebookOp)
  nb.investigations[0].entries.push({ id: "run", at: "2026-01-01T00:00:00Z", body: "What was it?", refs: [], answers: [{ key: "session:s-1", answer: ANSWER, provider: "p", model: "m" }] })
  return id
}
const texts = () => [...document.querySelectorAll<HTMLElement>("[data-slot=record-text]")]
/** The text on the page that starts with `start`. */
const textOf = async (start: string) => (await waitFor(() => expect(texts().some((e) => e.textContent!.startsWith(start))).toBe(true)), texts().find((e) => e.textContent!.startsWith(start))!)
const marked = () => [...document.querySelectorAll("[data-slot=text-mark]")].map((e) => e.textContent)

/** Selects characters of what is drawn, as a pointer or the keyboard would. */
function select(root: Element, from: number, to: number) {
  const ends: [Node, number][] = []
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let at = 0
  for (let n = nodes.nextNode(); n; n = nodes.nextNode()) {
    const { length } = n as Text
    if (!ends.length && from < at + length) ends.push([n, from - at])
    if (ends.length === 1 && to <= at + length) ends.push([n, to - at])
    at += length
  }
  window.getSelection()!.setBaseAndExtent(...ends[0], ...ends[1])
  document.dispatchEvent(new Event("selectionchange"))
}
const selectText = (root: Element, part: string) => {
  const from = root.textContent!.indexOf(part)
  expect(from).toBeGreaterThanOrEqual(0)
  select(root, from, from + part.length)
}
const toolbar = () => screen.findByRole("toolbar")
const noToolbar = async () => {
  await new Promise((r) => setTimeout(r, 350))
  expect(screen.queryByRole("toolbar")).toBeNull()
}

describe("a selection", () => {
  it("gets a toolbar, and is highlighted in yellow or in another colour", async () => {
    const id = seed()
    show(<InvestigationView id={id} />)
    selectText(await textOf("http"), "files.example.com")
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Highlight" }))
    await waitFor(() => expect(marked()).toEqual(["files.example.com"]))
    // Positions and a check, and nothing of the text.
    expect(posts[0]).toEqual({ op: "highlight", investigation: id, key: `url:${URL_ITEM}`, field: "text", from: 7, to: 24, check: expect.any(Number), color: 0 })
    expect(screen.queryByRole("toolbar")).toBeNull()
    selectText(await textOf("Came"), "twice")
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Highlight: blue" }))
    await waitFor(() => expect(marked()).toEqual(["twice", "files.example.com"]))
    expect(posts[1]).toMatchObject({ field: "summary", color: 2 })
    selectText(await textOf("SSH"), "interactive")
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Highlight: green" }))
    await waitFor(() => expect(posts[2]).toMatchObject({ key: "session:s-1", field: "service", from: 4, to: 15 }))
  })

  it("over a line break and the name of a technique has the positions of the text", async () => {
    const id = seed()
    show(<InvestigationView id={id} />)
    selectText(await textOf("It fetched"), "file.\nThen it used T1105 and")
    fireEvent.keyDown(document.body, { key: "h", ctrlKey: true }) // the browser's own
    fireEvent.keyDown((await toolbar()).ownerDocument.body, { key: "h" })
    await waitFor(() => expect(marked()).toEqual(["file.\nThen it used T1105 and"]))
    expect(posts).toHaveLength(1)
    const from = ANSWER.indexOf("file")
    expect(posts[0]).toMatchObject({ op: "highlight", entry: "run", field: "answer", n: 0, from, to: from + 28 })
  })

  it("of nothing, of more than one text, or beside the texts gets none", async () => {
    show(<InvestigationView id={seed()} />)
    const [a, b] = [await textOf("http"), await textOf("root")]
    const first = (e: Element) => document.createTreeWalker(e, NodeFilter.SHOW_TEXT).nextNode()!
    window.getSelection()!.setBaseAndExtent(first(a), 3, first(b), 4)
    document.dispatchEvent(new Event("selectionchange"))
    await noToolbar()
    window.getSelection()!.setBaseAndExtent(first(a), 3, first(a), 3)
    document.dispatchEvent(new Event("selectionchange"))
    await noToolbar()
    window.getSelection()!.selectAllChildren(screen.getByRole("heading", { name: "Notes" }))
    document.dispatchEvent(new Event("selectionchange"))
    await noToolbar()
  })

  it("waits for the end of a drag", async () => {
    show(<InvestigationView id={seed()} />)
    const text = await textOf("http")
    fireEvent.pointerDown(text, { pointerType: "mouse" })
    selectText(text, "files")
    await noToolbar()
    fireEvent.pointerUp(text, { pointerType: "mouse" })
    await toolbar()
  })
})

describe("the link of an item", () => {
  it("opens with a click, and doesn't when the click ended a selection", async () => {
    show(<InvestigationView id={seed()} />)
    const link = within(await textOf("http")).getByRole("link")
    expect(link.getAttribute("draggable")).toBe("false")
    selectText(link, "files")
    expect(fireEvent.click(link, { detail: 1 })).toBe(false) // stopped
    const session = within(await textOf("root")).getByRole("button")
    selectText(session, "root")
    fireEvent.click(session, { detail: 1 })
    expect(screen.queryByRole("dialog")).toBeNull()
    window.getSelection()!.removeAllRanges()
    fireEvent.click(session, { detail: 1 })
    expect(await screen.findByRole("dialog")).toBeTruthy()
  })

  it("is a text that acts like one under a finger, also from the keyboard", async () => {
    coarse = true
    show(<InvestigationView id={seed()} />)
    const link = within(await textOf("http")).getByRole("link")
    expect(link.tagName).toBe("SPAN")
    selectText(link, "files")
    fireEvent.click(link, { detail: 1 })
    expect(push).not.toHaveBeenCalled()
    fireEvent.keyDown(link, { key: "Enter" })
    expect(push).toHaveBeenCalledTimes(1)
    window.getSelection()!.removeAllRanges()
    fireEvent.click(link, { detail: 1 })
    expect(push).toHaveBeenCalledTimes(2)
  })
})

describe("a highlight", () => {
  async function highlighted() {
    const id = seed()
    show(<InvestigationView id={id} />)
    select(await textOf("http"), 0, URL_ITEM.length)
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Highlight" }))
    await waitFor(() => expect(marked()).toEqual([URL_ITEM]))
    return { id, mark: () => document.querySelector<HTMLElement>("[data-slot=text-mark]")! }
  }

  it("can be clicked to change its colour, open the item, or remove it", async () => {
    const { mark } = await highlighted()
    fireEvent.click(mark())
    const menu = within(await toolbar())
    expect(menu.getByRole("button", { name: "Highlight: yellow" }).getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(menu.getByRole("button", { name: "Highlight: pink" }))
    await waitFor(() => expect(mark().title).toBe("Highlight: pink"))
    expect(posts[1]).toMatchObject({ op: "recolor", color: 3 })
    // All of the text is marked, so there is no link left to click.
    fireEvent.keyDown(mark(), { key: "Enter" })
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Open item" }))
    expect(push).toHaveBeenCalledTimes(1)
    fireEvent.click(mark())
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Remove highlight" }))
    await waitFor(() => expect(marked()).toEqual([]))
    expect(marks.list).toEqual([])
  })

  it("is named before its item or the investigation is removed", async () => {
    await highlighted()
    fireEvent.click(screen.getByRole("button", { name: `Remove ${URL_ITEM} from the investigation` }))
    const dialog = await screen.findByRole("alertdialog")
    expect(dialog.textContent).toContain("Highlights in it are deleted too.")
    expect(dialog.textContent).not.toContain("comments")
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0])
    expect((await screen.findByRole("alertdialog")).textContent).toContain("Highlights in it are deleted too.")
  })
})

describe("a comment on a text", () => {
  const write = async (body: string) => {
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Comment" }))
    const form = within(await screen.findByRole("dialog"))
    fireEvent.change(form.getByLabelText("Write a comment"), { target: { value: body } })
    fireEvent.click(form.getByRole("button", { name: "Comment" }))
    await waitFor(() => expect(screen.queryByLabelText("Write a comment")).toBeNull())
  }

  it("is in the thread of its item with the text, and each leads to the other", async () => {
    const id = seed()
    show(<InvestigationView id={id} />)
    selectText(await textOf("http"), "a.sh")
    await write("the *tool*")
    const [comment] = nb.investigations[0].items[0].comments
    expect(comment.body).toBe("the *tool*")
    const quote = await waitFor(() => document.querySelector<HTMLElement>("[data-slot=comments] [data-slot=comment-quote]")!)
    expect(quote.textContent).toBe("a.sh")
    expect(marked()).toEqual(["a.sh"])
    fireEvent.click(quote)
    expect(document.activeElement?.textContent).toBe("a.sh")
    expect(document.activeElement?.className).toContain("mark-flash")
    // A folded thread opens for the comment that is looked for.
    fireEvent.click(screen.getByRole("button", { name: "Comments (1)" }))
    expect(document.querySelector("[data-slot=comment-quote]")).toBeNull()
    fireEvent.click(document.querySelector("[data-slot=text-mark]")!)
    await waitFor(() => expect(document.querySelector("[data-slot=comments] .mark-flash")?.textContent).toContain("the tool"))
    // Edited and deleted as any other.
    const thread = within(document.querySelector("[data-slot=comment-quote]")!.closest<HTMLElement>("[data-slot=comments]")!)
    fireEvent.click(thread.getByRole("button", { name: "Edit" }))
    fireEvent.change(thread.getByLabelText("Edit"), { target: { value: "changed" } })
    fireEvent.click(thread.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(nb.investigations[0].items[0].comments[0].body).toBe("changed"))
    await waitFor(() => expect(document.querySelector("[data-slot=comment-quote]")?.textContent).toBe("a.sh"))
    fireEvent.click(thread.getByRole("button", { name: "Delete" }))
    await waitFor(() => expect(marked()).toEqual([]))
  })

  it("on an answer is a note with the text, which refers to the item of the answer", async () => {
    show(<InvestigationView id={seed()} />)
    selectText(await textOf("It fetched"), "fetched a file")
    await write("which one?")
    expect(nb.investigations[0].entries[1]).toMatchObject({ body: "which one?", refs: ["session:s-1"] })
    const notes = screen.getByRole("region", { name: "Notes" })
    await waitFor(() => expect(notes.querySelector("[data-slot=comment-quote]")?.textContent).toBe("fetched a file"))
  })

  it("says so when the text is another one now", async () => {
    const id = seed()
    show(<InvestigationView id={id} />)
    selectText(await textOf("Came"), "twice")
    await write("really?")
    cleanup()
    nb.investigations[0].summary = "Came in once."
    show(<InvestigationView id={id} />)
    expect(await screen.findByText("The text this comment was on has changed")).toBeTruthy()
    expect(marked()).toEqual([])
    expect(screen.getByText("really?")).toBeTruthy()
  })

  it("is not lost by a click beside it, or when it is refused", async () => {
    show(<InvestigationView id={seed()} />)
    selectText(await textOf("Came"), "twice")
    fireEvent.keyDown((await toolbar()).ownerDocument.body, { key: "c" })
    const box = await screen.findByLabelText<HTMLTextAreaElement>("Write a comment")
    fireEvent.change(box, { target: { value: "half a tho" } })
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
    expect(screen.getByLabelText<HTMLTextAreaElement>("Write a comment").value).toBe("half a tho")
    nb.investigations[0].summary = "Changed in another tab."
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Comment" }))
    await waitFor(() => expect(posts).toHaveLength(1))
    await waitFor(() => expect(document.body.textContent).toContain("Changed in another tab."))
    expect(screen.getByLabelText<HTMLTextAreaElement>("Write a comment").value).toBe("half a tho")
    expect(nb.investigations[0].entries).toHaveLength(1)
  })
})

describe("a closed investigation", () => {
  it("shows them, and lets nothing be changed", async () => {
    const id = seed()
    show(<InvestigationView id={id} />)
    selectText(await textOf("http"), "files")
    fireEvent.keyDown((await toolbar()).ownerDocument.body, { key: "h" })
    await waitFor(() => expect(marked()).toEqual(["files"]))
    fireEvent.click(screen.getByRole("button", { name: "Close investigation" }))
    await screen.findByRole("button", { name: "Reopen" })
    const mark = [...document.querySelectorAll("mark")].find((m) => m.textContent === "files")!
    expect(mark.className).toContain("bg-mark-yellow")
    fireEvent.click(mark)
    selectText(await textOf("http"), "a.sh")
    await noToolbar()
    fireEvent.keyDown(document.body, { key: "h" })
    expect(posts).toHaveLength(2) // the highlight and the closing
  })
})

describe("the bookmarks", () => {
  it("have them too, and ask before one with a highlight goes", async () => {
    apply({ op: "bookmark", item: { type: "session", value: "s-1", snapshot: { title: "root on the shell" } } } as NotebookOp)
    show(<NotebookView />)
    selectText(await textOf("root"), "shell")
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Highlight" }))
    await waitFor(() => expect(marked()).toEqual(["shell"]))
    expect(posts[0]).not.toHaveProperty("investigation")
    expect(screen.getByText(/ir-notebook-marks\.damaged-x\.json/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Remove bookmark" }))
    const dialog = await screen.findByRole("alertdialog")
    expect(dialog.textContent).toContain("Highlights in it are deleted too.")
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    await waitFor(() => expect(nb.bookmarks).toEqual([]))
  })
})

describe("text of an attacker", () => {
  it("stays text in a highlight and in the quote of a comment, at the right place", async () => {
    // The normal form of a command has no spaces at its ends.
    const value = `a ${BINARY}${ATTR_BREAK} \u{1f600}e\u0301\u202egnp.exe ${SCRIPT}`
    const id = seed(value, "command")
    show(<InvestigationView id={id} />)
    const root = await textOf("a ")
    const drawn = root.textContent!
    // From within an escape, which is marked as a whole, to within a pair.
    select(root, drawn.indexOf("\\x16") + 1, drawn.indexOf("\u{1f600}") + 1)
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Highlight" }))
    await waitFor(() => expect(marks.list).toHaveLength(1))
    const [{ start, end }] = marks.list
    const saved = nb.investigations[0].items[0].value
    expect(saved.slice(start, end)).toBe(`${saved.slice(2, saved.indexOf("\u{1f600}"))}\u{1f600}`)
    selectText(await textOf("a "), `gnp.exe ${SCRIPT}`)
    fireEvent.click(within(await toolbar()).getByRole("button", { name: "Comment" }))
    fireEvent.change(await screen.findByLabelText("Write a comment"), { target: { value: SCRIPT } })
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Comment" }))
    await waitFor(() => expect(document.querySelector("[data-slot=comment-quote]")?.textContent).toBe(`gnp.exe ${SCRIPT}`))
    expect(document.body.textContent).not.toMatch(/[\u202e\u0016]/)
    await waitFor(() => assertNoLiveMarkup(document.body))
  })
})
