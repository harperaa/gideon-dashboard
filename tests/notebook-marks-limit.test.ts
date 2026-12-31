import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { textAt, textCheck, type TextSpot } from "@/lib/notebook/marks"
import { itemKey, type Bookmark, type Investigation, type Item, type NotebookIndex } from "@/lib/notebook/types"
import { setup, type Own } from "./always-mask-fixture"
import { mixes } from "./mixed-texts"

// A notebook with more encoded parts in its texts than are searched for one answer. What is masked in
// a text then depends on those before it, and a selection in it has to find the same text again.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

const LISTS = { version: 1, ips: ["203.0.113.9", "192.0.2.10"], hostnames: ["host.example.com"], usernames: ["caseyops"] }
const AT = "2026-01-01T00:00:00.000Z"

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})

/** Each starts with a word of its own, and ends in a value with an encoded digit. */
const hostile = (seed: number, count: number, length: number) => mixes(seed, count, length).map((text, i) => `n${i} ${text} 203.0.113.%39 end`)
const itemOf = (type: Item["type"], value: string, title?: string): Item => ({ key: itemKey(type, value), type, value, snapshot: title ? { title } : {}, addedAt: AT, comments: [] })
const seed = (notebook: object) => fs.writeFileSync(path.join(own.dir, "ir-notebook.json"), JSON.stringify({ version: 1, investigations: [], bookmarks: [], ...notebook }))

type Source = Parameters<typeof textAt>[0] & { marks?: Item["marks"] }
interface Text { record: object; spot: TextSpot; of: Source }

/**
 * Marks the end of some texts as the browser has them, behind all masks in them: of the first, and
 * of two that have more masked than they would have by themselves. Gives all texts as they are shown,
 * and which were marked. Not all are, for each time the whole answer is masked again.
 */
async function markSome(real: string[], read: () => Promise<Text[]>) {
  const { changeWith } = await import("@/lib/server/notebook/ops")
  const { maskOut } = await import("@/lib/server/always-mask")
  const before = (await read()).map(({ record, spot, of }) => ({ record, spot, text: textAt(of, spot)! }))
  const more = before.flatMap(({ text }, i) => (plainMasks(text) === plainMasks(maskOut(real[i])) ? [] : [i]))
  expect(more.length).toBeGreaterThan(1)
  const marked = new Set([0, more[0], more[more.length - 1]])
  for (const i of marked) {
    const { record, spot, text } = before[i]
    await changeWith({ op: "highlight", ...record, ...spot, from: text.length - 3, to: text.length, check: textCheck(text), color: 0 })
  }
  const texts = (await read()).map(({ spot, of }, i) => {
    const text = textAt(of, spot)!
    expect(text).toBe(before[i].text)
    const parts = (of.marks ?? []).filter((m) => m.field === spot.field && m.n === spot.n).map((m) => text.slice(m.from, m.to))
    expect(parts).toEqual(marked.has(i) ? ["end"] : [])
    return text
  })
  return { texts, marked }
}

it("an investigation: its texts can be marked, and are exported with the marks", async () => {
  const [values, answers] = [hostile(1, 40, 900), hostile(2, 40, 900)]
  const summary = `Case ${hostile(3, 1, 400)[0]}`
  const investigation = "example-1"
  const items = values.map((v) => itemOf("command", v))
  seed({
    investigations: [{
      id: investigation, title: "Case", status: "open", summary, createdAt: AT, updatedAt: AT, items,
      entries: [{ id: "run", at: AT, body: "Who?", refs: [], answers: answers.map((answer) => ({ key: items[0].key, answer, provider: "p", model: "m" })) }],
    }],
  })
  const { texts, marked } = await markSome([summary, ...values, ...answers], async () => {
    const inv = await own.get<Investigation>(`/api/notebook/investigations/${investigation}`)
    return [
      { record: { investigation }, spot: { field: "summary" }, of: { inv, marks: inv.marks } },
      ...inv.items.map((item, i): Text => ({ record: { investigation, key: items[i].key }, spot: { field: "text" }, of: { item, marks: item.marks } })),
      ...answers.map((_, n): Text => ({ record: { investigation, entry: "run" }, spot: { field: "answer", n }, of: { entry: inv.entries[0], marks: inv.entries[0].marks } })),
    ]
  })
  for (const query of [`investigation=${investigation}&`, ""]) {
    const { investigations: [inv] } = await own.get<{ investigations: { items: { value: string; highlights?: { text: string }[] }[] }[] }>(`/api/notebook/export?${query}format=json&raw=1`)
    expect(inv.items.map((i) => i.value)).toEqual(texts.slice(1, 1 + values.length).map(plainMasks))
    expect(inv.items.map((i) => i.highlights?.map((h) => h.text))).toEqual(values.map((_, i) => (marked.has(i + 1) ? ["end"] : undefined)))
  }
}, 120_000)

it("a highlight masks the whole investigation only for a text that needs it, and once for the same list", async () => {
  const values = [...hostile(1, 60, 900), "wget http://203.0.113.9/a end"]
  const items = values.map((v) => itemOf("command", v))
  const investigation = "example-1"
  seed({ investigations: [{ id: investigation, title: "Case", status: "open", summary: "", createdAt: AT, updatedAt: AT, items, entries: [] }] })
  const { changeWith } = await import("@/lib/server/notebook/ops")
  const { maskOut } = await import("@/lib/server/always-mask")
  const shown = async () => (await own.get<Investigation>(`/api/notebook/investigations/${investigation}`)).items.map((item) => textAt({ item }, { field: "text" })!)
  const mark = (i: number, text: string) => changeWith({ op: "highlight", investigation, key: items[i].key, field: "text", from: text.length - 3, to: text.length, check: textCheck(text), color: 0 })
  const whole = () => (globalThis as { __markedAnswer?: { masked: unknown } }).__markedAnswer?.masked
  const before = whole()

  const texts = await shown()
  const more = texts.flatMap((text, i) => (plainMasks(text) === plainMasks(maskOut(values[i])) ? [] : [i]))
  expect(more.length).toBeGreaterThan(2)
  await mark(values.length - 1, texts[values.length - 1])
  expect(whole()).toBe(before)
  await mark(more[0], texts[more[0]])
  const masked = whole()
  expect(masked).not.toBe(before)
  await mark(more[1], texts[more[1]])
  expect(whole()).toBe(masked)

  // Another list: another answer, and a selection in the one before isn't placed in it.
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ ...LISTS, usernames: [...LISTS.usernames, "end"] }))
  const last = more[2]
  await expect(mark(last, texts[last])).rejects.toThrow()
  expect(whole()).not.toBe(masked)
  const now = await shown()
  expect(plainMasks(now[last])).not.toBe(plainMasks(texts[last]))
  await mark(last, now[last])
}, 120_000)

it("bookmarks, behind investigations that take long too", async () => {
  const titles = hostile(4, 150, 270)
  const bookmarks = titles.map((title, i): Bookmark => ({ ...itemOf("session", `s-${i}`, title), type: "session", tags: [] }))
  const investigations = hostile(5, 60, 900).map((summary, i) => ({ id: `example-${i}`, title: "Case", status: "open", summary, createdAt: AT, updatedAt: AT, items: [], entries: [] }))
  seed({ investigations, bookmarks })
  await markSome(titles, async () => {
    const index = await own.get<NotebookIndex>("/api/notebook")
    return index.bookmarks.map((item, i) => ({ record: { key: bookmarks[i].key }, spot: { field: "text" }, of: { item, marks: item.marks } }))
  })
}, 120_000)
