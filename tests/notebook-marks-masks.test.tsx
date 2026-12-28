// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { cleanup } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { hasRef, plainMasks, refParts } from "@/lib/mask-ref"
import { textAt, textCheck, type TextMark, type TextSpot } from "@/lib/notebook/marks"
import type { Investigation, Notebook } from "@/lib/notebook/types"
import type { Marks } from "@/lib/server/notebook/marks"
import type { Own } from "./always-mask-fixture"
import { expectClean, HOST, LISTS, maskedPages, startMasked, USER, V4, V6 } from "./mask-checks"

// A highlight or a comment on a text with listed values in it: wherever the selection starts
// and ends, no answer, page, export or file says more about a value than its mask does.

const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(window.location.search) }))
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("@/components/live", () => ({ LiveIndicator: () => null, useLiveEvents: () => {}, useLive: () => false }))

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await startMasked([], NONE)
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})

const NONE = { ips: [], hostnames: [], usernames: [] }
const setList = (lists: object) => fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ...lists }))

const VALUES = { IPv4: V4, IPv6: V6, "host name": HOST, username: USER }
const base64 = (v: string) => Buffer.from(v).toString("base64")
const FORMS = Object.entries(VALUES).flatMap(([name, v]) => [[name, v], [`${name}, base64`, base64(v)]])
const AROUND = (form: string) => `echo ${form} | sh`

/** An investigation in memory with the text as the value of an item, an answer and the summary. */
async function notebook(text: string) {
  const { applyOp } = await import("@/lib/server/notebook/ops")
  const { newMarks, withMarks } = await import("@/lib/server/notebook/marks")
  const { maskOut } = await import("@/lib/server/always-mask")
  const nb: Notebook = { version: 1, investigations: [], bookmarks: [] }
  const investigation = applyOp(nb, { op: "addItem", title: "Case", summary: text, item: { type: "command", value: text } }).id!
  const inv = nb.investigations[0]
  inv.entries.push({ id: "run", at: inv.createdAt, body: text, refs: [], answers: [{ key: inv.items[0].key, answer: text, provider: "p", model: "m" }] })
  const marks: Marks = newMarks()
  const answer = () => maskOut(withMarks(nb, marks, { investigation })).investigations[0]
  const RECORDS: [object, TextSpot, (i: Investigation) => Parameters<typeof textAt>[0] & { marks?: TextMark[] }][] = [
    [{ key: inv.items[0].key }, { field: "text" }, (i) => ({ item: i.items[0], marks: i.items[0].marks })],
    [{ entry: "run" }, { field: "answer", n: 0 }, (i) => ({ entry: i.entries[0], marks: i.entries[0].marks })],
    [{ entry: "run" }, { field: "question" }, (i) => ({ entry: i.entries[0], marks: i.entries[0].marks })],
    [{}, { field: "summary" }, (i) => ({ inv: i, marks: i.marks })],
  ]
  return {
    marks,
    answer,
    records: RECORDS.map(([record, spot, of]) => {
      /** The text as the browser has it now, and what is marked in it. */
      const shown = () => {
        const all = answer()
        const source = of(all)
        const text = textAt(source, spot)!
        return { text, marks: source.marks ?? [], all: JSON.stringify(all) }
      }
      /** Marks a part of the text as the browser has it; pass that text when it is known, masking it again is slow. */
      const mark = (from: number, to: number, as: "highlight" | "comment" = "highlight", text = shown().text) => {
        marks.list = []
        const range = { ...spot, from, to, check: textCheck(text) }
        if (as === "highlight") applyOp(nb, { op: "highlight", investigation, ...record, ...range, color: 0 }, undefined, marks)
        else if ("key" in record) applyOp(nb, { op: "addComment", investigation, ...record, body: "note", on: range }, undefined, marks)
        else applyOp(nb, { op: "addEntry", investigation, body: "note", refs: [], on: { ...record, ...range } }, undefined, marks)
        return marks.list[0]
      }
      return { shown, mark }
    }),
  }
}
/** Where the mask is in a masked text. */
function maskIn(text: string) {
  let at = 0
  const found = []
  for (const p of refParts(text)) {
    if (p.id) found.push({ from: at, to: at + p.text.length })
    at += p.text.length
  }
  expect(found).toHaveLength(1)
  return found[0]
}

describe.each(FORMS)("%s", (_, form) => {
  const text = AROUND(form)
  const start = text.indexOf(form)
  const end = start + form.length

  it("listed before: a selection that has any of the mask has all of the value", async () => {
    setList(LISTS.ips)
    const { records } = await notebook(text)
    for (const { shown, mark } of records) {
      const before = shown()
      expect(hasRef(before.text)).toBe(true)
      expectClean(before.all, "answer")
      const mask = maskIn(before.text)
      for (let from = 0; from < before.text.length; from++) {
        for (const to of new Set([from + 1, mask.from, mask.from + 1, Math.floor((mask.from + mask.to) / 2), mask.to - 1, mask.to, mask.to + 1, before.text.length])) {
          if (to <= from) continue
          const m = mark(from, to, "highlight", before.text)
          const touches = from < mask.to && to > mask.from
          // In the file: all of the value or nothing of it.
          expect([Math.min(m.start, start), Math.max(m.end, end)]).toEqual(touches ? [m.start, m.end] : [m.end <= start ? m.start : start, m.end <= start ? end : m.end])
          const after = shown()
          expect(after.text).toBe(before.text)
          expect(after.marks).toHaveLength(1)
          expect({ from: after.marks[0].from, to: after.marks[0].to }).toEqual(touches ? { from: Math.min(from, mask.from), to: Math.max(to, mask.to) } : { from, to })
          expectClean(after.all, "answer")
        }
      }
    }
  }, 60_000)

  it("listed after: a mark that ends inside the value grows to the mask, the same from every character of it", async () => {
    const { records } = await notebook(text)
    for (const [n, { shown, mark }] of records.entries()) {
      const seen = new Set<string>()
      for (let i = start; i < end; i++) {
        for (const [from, to] of [[0, i + 1], [i, text.length], [i, i + 1]]) {
          setList(NONE)
          expect(shown().text).toBe(text)
          const { start: s, end: e } = mark(from, to, (i + n) % 2 ? "comment" : "highlight", text)
          expect([s, e]).toEqual([from, to])
          setList(LISTS.ips)
          const { text: masked, marks: [m, ...more], all } = shown()
          const mask = maskIn(masked)
          expect(more).toEqual([])
          expect(m.gone).toBeUndefined()
          expect([m.from, m.to]).toEqual([Math.min(from, mask.from), to > end ? masked.length : mask.to])
          seen.add(`${from === 0} ${to === text.length}: ${m.from}-${m.to}`)
          expectClean(all, "answer")
          // Off the list again, it is where it was.
          setList(NONE)
          expect(shown().marks[0]).toMatchObject({ from, to })
        }
      }
      expect(seen.size).toBe(3) // to the end, from the start, and inside: never which character
    }
  }, 60_000)

  it("taken off the list: what was marked by its mask is all of the value", async () => {
    const { records } = await notebook(text)
    for (const { shown, mark } of records) {
      setList(LISTS.ips)
      const mask = maskIn(shown().text)
      mark(mask.from + 3, mask.from + 4)
      setList(NONE)
      const { text: plain, marks: [m] } = shown()
      expect(plain.slice(m.from, m.to)).toBe(form)
    }
  })

  it("a selection made before the list was changed is refused, not placed", async () => {
    const { records } = await notebook(text)
    const { applyOp } = await import("@/lib/server/notebook/ops")
    const nb = (await notebook(text)).answer()
    expect(records).toHaveLength(4)
    const old = { field: "summary", from: start + 1, to: end, check: textCheck(nb.summary) }
    const copy: Notebook = { version: 1, investigations: [structuredClone(nb)], bookmarks: [] }
    setList(LISTS.ips)
    expect(() => applyOp(copy, { op: "highlight", investigation: nb.id, ...old, color: 0 })).toThrow("moved")
  })
})

describe("the length of a value", () => {
  it("doesn't show in any position", async () => {
    const at = []
    for (const v of ["192.0.2.10", "198.51.100.10"]) { // a mask has the last part
      setList({ ...NONE, ips: [v] })
      const { records: [{ shown, mark }] } = await notebook(`ping ${v} now`)
      const mask = maskIn(shown().text)
      mark(mask.from + 5, mask.to + 2)
      const { text, marks: [m] } = shown()
      at.push([plainMasks(text), m.from, m.to, text.length])
    }
    expect(at[0]).toEqual(at[1])
  })
})

describe("through the routes", () => {
  const ALL = FORMS.map(([, form]) => form)
  const ANSWER = `It said ${ALL.join(" and ")}.`

  /** An investigation with a mark from the middle of each value, in its item and its answer; every other one is a comment. */
  async function seed() {
    const post = async (body: object) => {
      const r = await own.post<{ id?: string; error?: string }>("/api/notebook", body)
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      return r.body
    }
    const { id: investigation } = await post({ op: "addItem", title: "Case", item: { type: "command", value: AROUND(ALL[0]) } })
    for (const form of ALL.slice(1)) await post({ op: "addItem", investigation, item: { type: "command", value: AROUND(form) } })
    const { saveAnswers } = await import("@/lib/server/notebook/ops")
    await saveAnswers(investigation!, "Who?", [{ key: "command:x", answer: ANSWER, provider: "p", model: "m" }])
    const url = `/api/notebook/investigations/${investigation}`
    const inv = await own.get<Investigation>(url)
    for (const [i, item] of inv.items.entries()) {
      const spot = { field: "text", from: 7, to: 9, check: textCheck(item.value) }
      await post(i % 2 ? { op: "highlight", investigation, key: item.key, ...spot, color: 1 } : { op: "addComment", investigation, key: item.key, body: `on ${i}`, on: spot })
    }
    const { answer } = inv.entries[0].answers![0]
    const masks = answer!.split(" and ").map((part) => answer!.indexOf(part))
    for (const [i, from] of masks.entries()) {
      const spot = { field: "answer", n: 0, entry: inv.entries[0].id, from: from + (i ? 4 : 12), to: from + (i ? 5 : 13), check: textCheck(answer!) }
      await post(i % 2 ? { op: "highlight", investigation, ...spot, color: 2 } : { op: "addEntry", investigation, body: `about ${i}`, refs: [], on: spot })
    }
    return url
  }

  async function checkAll(url: string) {
    const sent = [await own.call(url), await own.call("/api/notebook")]
    for (const format of ["md", "json"]) for (const raw of ["", "&raw=1"]) sent.push(await own.call(`/api/notebook/export?format=${format}${raw}`))
    const texts = []
    for (const res of sent) {
      expect(res.status).toBe(200)
      texts.push(await res.text())
      expectClean(texts.at(-1)!, "answer")
    }
    expect(texts[2].match(/About|Highlight/g)!.length).toBeGreaterThanOrEqual(2 * ALL.length)
    const { investigations: [inv] } = JSON.parse(texts[4]) as { investigations: { items: { highlights?: object[]; comments: { on?: object }[] }[] }[] }
    expect(inv.items.filter((i) => i.highlights?.length || i.comments[0]?.on)).toHaveLength(ALL.length)
    const pages = maskedPages(own, nav)
    const { InvestigationView } = await import("@/components/notebook/investigation-view")
    const { NotebookProvider } = await import("@/components/notebook/provider")
    await pages.show(url.slice(4), async () => ({ default: () => <NotebookProvider><InvestigationView id={url.split("/").at(-1)!} /></NotebookProvider> }))
    await pages.waitForText("It said")
    await pages.expectWell("page")
    expect(document.querySelectorAll("[data-slot=record-text] mark")).toHaveLength(2 * ALL.length)
    for (const el of document.querySelectorAll("[data-slot=comment-quote]")) expect(hasRef(el.textContent!)).toBe(true)
    expect(document.querySelectorAll("[data-slot=comment-quote]")).toHaveLength(ALL.length)
    cleanup()
  }

  it.each(["listed before", "listed after"])("nothing readable in an answer, a page, an export or the marks file: %s", async (when) => {
    if (when === "listed before") setList(LISTS.ips)
    const url = await seed()
    setList(LISTS.ips)
    await checkAll(url)
    const file = own.read("ir-notebook-marks.json")
    expectClean(file, "marks file")
    for (const v of ALL) expect(file).not.toContain(v)
    expect((JSON.parse(file) as { marks: object[] }).marks).toHaveLength(2 * ALL.length)
  }, 60_000)

  it("a text or a value that the browser sends for a place is not used", async () => {
    setList(LISTS.ips)
    const url = await seed()
    const inv = await own.get<Investigation>(url)
    const before = own.read("ir-notebook-marks.json")
    const { status, body } = await own.post("/api/notebook", { op: "highlight", investigation: inv.id, key: inv.items[1].key, field: "text", from: 0, to: 4, check: textCheck(inv.items[1].value), color: 0, text: V4, start: 6, end: 8, record: "x" })
    expect([status, body]).toEqual([200, {}])
    const [added] = (JSON.parse(own.read("ir-notebook-marks.json")) as { marks: Record<string, unknown>[] }).marks.filter((m) => !before.includes(String(m.id)))
    expect(added).toMatchObject({ start: 0, end: 4 })
    expect(JSON.stringify(added)).not.toContain(V4)
  })
})
