import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MAX_HIGHLIGHTS, MAX_MARKS, piecesOf, runsOf, textAt, textCheck, type TextMark, type TextSpot } from "@/lib/notebook/marks"
import { itemKey, type Investigation, type Item, type Notebook } from "@/lib/notebook/types"
import { newMarks, parseMarks, recordOf, segmentsOf, textHash, toMasked, toReal, type Marks } from "@/lib/server/notebook/marks"
import { applyOp, changeWith, notebookIndex, saveAnswers } from "@/lib/server/notebook/ops"
import { countNotebook, PURGED, purgeNotebook, type TextMatcher } from "@/lib/server/notebook/purge"
import { changeNotebook, damagedMarks, NotebookError, readNotebook, shownNotebook } from "@/lib/server/notebook/store"
import { changeBefore, loadBefore } from "./notebook-store-before-marks"
import { tempDir } from "./notebook-util"
import { ATTR_BREAK, BINARY, SCRIPT } from "./payloads"

// Highlights and the texts of comments: how they are kept, and what makes them go. What is
// masked in them is in notebook-marks-masks.test.tsx.

// Every change waits for the disk twice, which can be slow where these run.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let dir: string
const NOTEBOOK = "ir-notebook.json"
const MARKS = "ir-notebook-marks.json"
const at = (name: string) => path.join(dir, name)
const read = (name: string) => fs.readFileSync(at(name), "utf8")
const saved = () => parseMarks(read(MARKS)) as Marks
beforeEach(() => {
  dir = tempDir()
  vi.stubEnv("DASHBOARD_DATA_DIR", dir)
  for (const m of ["warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

const KEY = "command:curl http://files.example.com/a.sh"
const SESSION = { type: "session", value: "s-1", snapshot: { title: "root on the shell", service: "SSH interactive" } }
const SUMMARY = "Came in twice, left a file."
const ANSWER = "It fetched a file.\nThen it left."

/** The selection of `part` in a text, as the browser would send it. */
const select = (spot: TextSpot, text: string, part: string) => {
  const from = text.indexOf(part)
  if (from < 0) throw new Error(`${part} is not in ${text}`)
  return { ...spot, from, to: from + part.length, check: textCheck(text) }
}
const TEXT = { field: "text" } as const
const shown = async (id: string) => (await shownNotebook({ investigation: id })).investigations.find((i) => i.id === id)!
const cut = (text: string, marks: TextMark[] = []) => marks.map((m) => (m.gone ? null : text.slice(m.from, m.to)))
const code = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof NotebookError ? e.code : Promise.reject(e)))

/** An investigation with a highlight in each kind of record, and a comment on a text in each. */
async function seed() {
  const id = (await changeWith({ op: "addItem", title: "Case", summary: SUMMARY, item: { type: "command", value: KEY.slice(8) } })).id!
  await changeWith({ op: "addItem", investigation: id, item: SESSION })
  await saveAnswers(id, "What did it do?", [{ key: "session:s-1", answer: ANSWER, provider: "p", model: "m" }])
  const entry = (await readNotebook()).investigations[0].entries[0].id
  const on = { investigation: id }
  await changeWith({ op: "highlight", ...on, key: KEY, ...select(TEXT, KEY.slice(8), "files.example.com"), color: 0 })
  await changeWith({ op: "highlight", ...on, key: "session:s-1", ...select({ field: "service" }, "SSH interactive", "SSH"), color: 1 })
  await changeWith({ op: "highlight", ...on, entry, ...select({ field: "answer", n: 0 }, ANSWER, "file.\nThen"), color: 2 })
  await changeWith({ op: "highlight", ...on, entry, ...select({ field: "question" }, "What did it do?", "did"), color: 3 })
  await changeWith({ op: "highlight", ...on, ...select({ field: "summary" }, SUMMARY, "twice"), color: 0 })
  await changeWith({ op: "addComment", ...on, key: KEY, body: "whole item" })
  const comment = (await changeWith({ op: "addComment", ...on, key: KEY, body: "the tool", on: select(TEXT, KEY.slice(8), "a.sh") })).id!
  const note = (await changeWith({ op: "addEntry", ...on, body: "is that so", refs: [], on: { entry, ...select({ field: "answer", n: 0 }, ANSWER, "it left") } })).id!
  return { id, entry, comment, note }
}
/** What is marked in an investigation: the marked texts, by record. */
function marksOf(inv: Investigation) {
  const [command, session] = [KEY, "session:s-1"].map((k) => inv.items.find((i) => i.key === k))
  const entry = inv.entries.find((e) => e.answers)
  const texts = (source: Parameters<typeof textAt>[0], marks: TextMark[] = []) => marks.map((m) => (m.gone ? null : textAt(source, m)!.slice(m.from, m.to)))
  return { summary: texts({ inv }, inv.marks), command: texts({ item: command }, command?.marks), session: texts({ item: session }, session?.marks), entry: texts({ entry }, entry?.marks).sort() }
}
const ALL = { summary: ["twice"], command: ["files.example.com", "a.sh"], session: ["SSH"], entry: ["did", "file.\nThen", "it left"] }

describe("keeping them", () => {
  it("survives a reload and a new process", async () => {
    const { id, comment } = await seed()
    expect(marksOf(await shown(id))).toEqual(ALL)
    const before = [read(NOTEBOOK), read(MARKS)]
    // A process that has nothing of this one but the files.
    vi.resetModules()
    Reflect.deleteProperty(globalThis, "__notebookQueue")
    const fresh = await import("@/lib/server/notebook/store")
    expect(fresh.shownNotebook).not.toBe(shownNotebook)
    const inv = (await fresh.shownNotebook({ investigation: id })).investigations[0]
    expect(marksOf(inv)).toEqual(ALL)
    expect(inv.items[0].marks!.find((m) => m.comment)?.comment).toBe(comment)
    expect([read(NOTEBOOK), read(MARKS)]).toEqual(before)
  })

  it("leaves a notebook without marks as it is, byte for byte, until something changes", async () => {
    await seed()
    fs.rmSync(at(MARKS))
    const text = ` ${read(NOTEBOOK)}\n` // as this dashboard would not write it
    fs.writeFileSync(at(NOTEBOOK), text)
    const [inv] = (await shownNotebook({})).investigations
    expect(JSON.stringify(inv)).not.toContain('"marks"')
    await notebookIndex()
    expect(read(NOTEBOOK)).toBe(text)
    expect(fs.readdirSync(dir)).toEqual([NOTEBOOK])
    // A change without marks creates no file for them, and a highlight doesn't write the notebook.
    await changeWith({ op: "update", investigation: inv.id, title: "Other" })
    expect(fs.readdirSync(dir)).toEqual([NOTEBOOK])
    const after = read(NOTEBOOK)
    await changeWith({ op: "highlight", investigation: inv.id, ...select({ field: "summary" }, SUMMARY, "file"), color: 0 })
    expect(read(NOTEBOOK)).toBe(after)
    expect(fs.readdirSync(dir).sort()).toEqual([MARKS, NOTEBOOK].sort())
  })

  it("writes a file of its own, for the owner only, with no text and no value in it", async () => {
    const { id, entry, comment, note } = await seed()
    expect(fs.statSync(at(MARKS)).mode & 0o777).toBe(0o600)
    const text = read(MARKS)
    for (const part of ["files", "example", "curl", "SSH", "twice", "fetched", "s-1", "the tool", "root", id, entry, comment, note]) expect(text).not.toContain(part)
    expect(text).toMatch(/^\{"version":1,"key":"[0-9a-f]{64}","marks":\[/)
    for (const m of saved().list) {
      expect(Object.keys(m).filter((k) => !["id", "record", "field", "n", "text", "start", "end", "color", "comment"].includes(k))).toEqual([])
    }
    // Another file has another key, so equal texts can't be told from the hashes.
    const other = newMarks()
    expect(textHash(other, SUMMARY)).not.toBe(textHash(saved(), SUMMARY))
    // The comments are ordinary ones: nothing in the notebook tells of marks.
    expect(read(NOTEBOOK)).not.toMatch(/"marks"|"on"|"color"/)
  })

  it("loses nothing by a rollback and a return", async () => {
    const { id, comment, note } = await seed()
    const marks = read(MARKS)
    const old = (await loadBefore()).investigations[0]
    expect(old.items[0].comments.map((c) => c.body)).toEqual(["whole item", "the tool"])
    expect(old.entries.map((e) => e.body)).toEqual(["What did it do?", "is that so"])
    await changeBefore((nb) => {
      applyOp(nb, { op: "editComment", investigation: id, key: KEY, comment, body: "edited by the old version" })
      applyOp(nb, { op: "addComment", investigation: id, key: "session:s-1", body: "added by it" })
      applyOp(nb, { op: "editEntry", investigation: id, entry: note, body: "note edited by it", refs: [] })
    })
    expect(read(MARKS)).toBe(marks)
    const inv = await shown(id)
    expect(marksOf(inv)).toEqual(ALL)
    expect(inv.items.flatMap((i) => i.comments.map((c) => c.body))).toEqual(["whole item", "edited by the old version", "added by it"])
    expect(inv.items[0].marks!.find((m) => m.comment)?.comment).toBe(comment)
    expect(inv.entries[1].body).toBe("note edited by it")
    // What it deleted takes its marks with it at the next change.
    await changeBefore((nb) => applyOp(nb, { op: "removeItem", investigation: id, key: KEY }))
    expect(marksOf(await shown(id))).toEqual({ ...ALL, command: [] })
    await changeWith({ op: "update", investigation: id, title: "Back" })
    expect(saved().list).toHaveLength(5)
  })
})

describe("what makes them go", () => {
  it("a changed text: the highlight is gone, and the comment stays and says so", async () => {
    const { id } = await seed()
    const on = { investigation: id }
    const note = (await changeWith({ op: "addEntry", ...on, body: "about it", refs: [], on: select({ field: "summary" }, SUMMARY, "left") })).id!
    // By another version, which knows nothing of marks: this one has to see it when it reads.
    await changeBefore((nb) => applyOp(nb, { op: "update", ...on, summary: `So: ${SUMMARY}` }))
    expect((await shown(id)).marks).toEqual([{ field: "summary", comment: note, from: 0, to: 0, gone: true }])
    await changeWith({ op: "update", ...on, title: "x" })
    expect(saved().list.filter((m) => m.field === "summary").map((m) => m.color)).toEqual([undefined])
    // The same text again is the one the comment was on. No place is guessed in between.
    await changeWith({ op: "update", ...on, summary: SUMMARY })
    expect(cut(SUMMARY, (await shown(id)).marks)).toEqual(["left"])
    await changeWith({ op: "update", ...on, summary: "" })
    expect((await shown(id)).entries.at(-1)?.body).toBe("about it")
  })

  it("its record or comment being removed", async () => {
    const { id, entry, comment, note } = await seed()
    const on = { investigation: id }
    const count = async (op: object) => (await changeWith({ ...on, ...op }), saved().list.length)
    expect(saved().list).toHaveLength(7)
    expect(await count({ op: "deleteComment", key: KEY, comment })).toBe(6)
    expect(await count({ op: "deleteEntry", entry: note })).toBe(5)
    expect(await count({ op: "removeItem", key: KEY })).toBe(4)
    // The same item again is another one.
    await count({ op: "addItem", item: { type: "command", value: KEY.slice(8) } })
    expect(marksOf(await shown(id)).command).toEqual([])
    expect(await count({ op: "deleteEntry", entry })).toBe(2)
    await changeWith({ op: "delete", ...on })
    expect(saved().list).toEqual([])
  })

  it("a bookmark is asked about first, and is no copy of the item in an investigation", async () => {
    await seed()
    await changeWith({ op: "bookmark", item: SESSION })
    expect((await notebookIndex()).bookmarks[0].marks).toBeUndefined()
    await changeWith({ op: "highlight", key: "session:s-1", ...select(TEXT, "root on the shell", "shell"), color: 3 })
    const { bookmarks } = await notebookIndex()
    expect(cut("root on the shell", bookmarks[0].marks)).toEqual(["shell"])
    expect(await code(changeWith({ op: "unbookmark", key: "session:s-1" }))).toBe("has_comments")
    await changeWith({ op: "unbookmark", key: "session:s-1", force: true })
    expect(saved().list).toHaveLength(7)
  })

  describe("a purge", () => {
    const own = (...words: string[]): TextMatcher => ({ match: (s) => words.some((w) => s.includes(w)), replace: (s) => words.reduce((t, w) => t.replaceAll(w, PURGED), s) })

    it("of the item: its highlights go, and its comments stay as notes without a place", async () => {
      const { id } = await seed()
      const m = own("files.example.com")
      const counts = await countNotebook(m)
      expect(counts.investigations).toEqual([{ id, items: 1, texts: 0 }])
      expect(await purgeNotebook(m)).toEqual(counts)
      const inv = await shown(id)
      expect(marksOf(inv)).toEqual({ ...ALL, command: [] })
      expect(inv.entries.map((e) => e.body).sort()).toEqual(["What did it do?", "is that so", "the tool", "whole item"])
      expect(saved().list).toHaveLength(5)
    })

    it("of a text: its highlights and places go, and its comments and all other marks stay", async () => {
      const { id } = await seed()
      const m = own("fetched")
      expect(await purgeNotebook(m)).toEqual(await countNotebook(own()).then(() => ({ investigations: [{ id, items: 0, texts: 1 }], bookmarks: { items: 0, texts: 0 }, damagedFiles: 0 })))
      const inv = await shown(id)
      expect(marksOf(inv)).toEqual({ ...ALL, entry: ["did"] })
      expect(inv.entries.map((e) => e.body)).toEqual(["What did it do?", "is that so"])
      expect(JSON.stringify(inv)).not.toContain('"gone"')
    })

    it("counts the same with and without marks, before and after", async () => {
      await seed()
      const [notebook, marks] = [read(NOTEBOOK), read(MARKS)]
      for (const word of ["files.example.com", "fetched", "SSH", "twice", "tool", "absent", saved().list[0].record, "color"]) {
        const m = own(word)
        const results = []
        for (const withMarks of [true, false]) {
          fs.writeFileSync(at(NOTEBOOK), notebook)
          if (withMarks) fs.writeFileSync(at(MARKS), marks)
          else fs.rmSync(at(MARKS))
          results.push(await countNotebook(m), await purgeNotebook(m))
          expect(await countNotebook(m), word).toEqual({ investigations: [], bookmarks: { items: 0, texts: 0 }, damagedFiles: 0 })
        }
        for (const r of results) expect(r, word).toEqual(results[0])
      }
    })
  })
})

describe("when something goes wrong", () => {
  it.each(["{ not json", "[]", '{"version":1}', '{"version":1,"key":"abc","marks":[]}', ""])("sets a damaged file aside, and leaves the notebook alone: %j", async (text) => {
    const { id } = await seed()
    fs.writeFileSync(at(MARKS), text)
    const before = read(NOTEBOOK)
    const inv = await shown(id)
    expect(marksOf(inv)).toEqual({ summary: [], command: [], session: [], entry: [] })
    expect(inv.items[0].comments).toHaveLength(2)
    expect(read(NOTEBOOK)).toBe(before)
    const [aside, ...more] = await damagedMarks()
    expect(more).toEqual([])
    expect(read(aside)).toBe(text)
    expect(fs.statSync(at(aside)).mode & 0o777).toBe(0o600)
    expect((await notebookIndex()).damagedMarks).toEqual([aside])
    await changeWith({ op: "highlight", investigation: id, ...select({ field: "summary" }, SUMMARY, "twice"), color: 0 })
    expect(cut(SUMMARY, (await shown(id)).marks)).toEqual(["twice"])
  })

  it("drops damaged marks only", async () => {
    const { id } = await seed()
    const file = JSON.parse(read(MARKS)) as { marks: object[] }
    const [good] = file.marks
    file.marks.push(5 as never, { ...good, end: 0 }, { ...good, start: -1 }, { ...good, color: 9 }, { ...good, comment: "ab".repeat(16) }, { ...good, field: "value" }, { ...good, record: "x" }, { ...good, start: 1.5 }, { ...good, n: "0" })
    fs.writeFileSync(at(MARKS), JSON.stringify(file))
    expect(marksOf(await shown(id))).toEqual(ALL)
    expect(saved().list).toHaveLength(7)
  })

  it("never writes over marks it can't read, or those of a newer version, and still lets the notebook be used", async () => {
    const { id } = await seed()
    const newer = JSON.stringify({ version: 2, all: "different" })
    const paint = () => code(changeWith({ op: "highlight", investigation: id, ...select({ field: "summary" }, SUMMARY, "file"), color: 0 }))
    fs.writeFileSync(at(MARKS), newer)
    expect(await paint()).toBe("marks_unreadable")
    expect(await code(changeWith({ op: "addComment", investigation: id, key: KEY, body: "x", on: select(TEXT, KEY.slice(8), "a.sh") }))).toBe("marks_unreadable")
    await changeWith({ op: "addComment", investigation: id, key: KEY, body: "an ordinary one" })
    expect((await shown(id)).items[0].comments.map((c) => c.body)).toEqual(["whole item", "the tool", "an ordinary one"])
    expect(read(MARKS)).toBe(newer)
    fs.rmSync(at(MARKS))
    fs.mkdirSync(at(MARKS)) // EISDIR
    expect(await paint()).toBe("marks_unreadable")
    await changeWith({ op: "update", investigation: id, title: "still works" })
    expect(await damagedMarks()).toEqual([])
  })

  it("goes aside with a damaged notebook, so that both can be put back", async () => {
    await seed()
    const marks = read(MARKS)
    fs.writeFileSync(at(NOTEBOOK), "{")
    expect((await shownNotebook({})).investigations).toEqual([])
    await changeWith({ op: "create", title: "New" })
    expect(read((await damagedMarks())[0])).toBe(marks)
  })

  it("a crash between the two files loses the newest place, and never a comment", async () => {
    const { id } = await seed()
    const crash = async (op: object) => {
      const before = read(MARKS)
      await changeWith({ investigation: id, ...op })
      expect(read(MARKS)).not.toBe(before)
      fs.writeFileSync(at(MARKS), before) // the second write never came
    }
    await crash({ op: "addComment", key: KEY, body: "newest", on: select(TEXT, KEY.slice(8), "curl") })
    expect((await shown(id)).items[0].comments.map((c) => c.body)).toEqual(["whole item", "the tool", "newest"])
    expect(marksOf(await shown(id))).toEqual(ALL)
    // The other way round: marks of what is gone do nothing, and go with the next change.
    await crash({ op: "removeItem", key: KEY })
    expect(marksOf(await shown(id))).toEqual({ ...ALL, command: [] })
    expect(saved().list).toHaveLength(7)
    await changeWith({ op: "addItem", investigation: id, item: { type: "command", value: KEY.slice(8) } })
    expect(saved().list).toHaveLength(5)
    expect(marksOf(await shown(id))).toEqual({ ...ALL, command: [] })
  })

  it("writes the notebook first, and says when a place could not be saved", async () => {
    const { id } = await seed()
    const before = read(MARKS)
    const order: string[] = []
    const { rename } = fsp
    vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      order.push(path.basename(String(to)))
      if (String(to).endsWith(MARKS)) throw Object.assign(new Error("no space"), { code: "ENOSPC" })
      await rename(from, to)
    })
    expect(await code(changeWith({ op: "addComment", investigation: id, key: KEY, body: "kept", on: select(TEXT, KEY.slice(8), "curl") }))).toBe("unplaced")
    expect(order).toEqual([NOTEBOOK, MARKS])
    expect((await readNotebook()).investigations[0].items[0].comments.at(-1)?.body).toBe("kept")
    expect(await code(changeWith({ op: "removeItem", investigation: id, key: KEY }))).toBeNull()
    expect(read(MARKS)).toBe(before)
    expect(fs.readdirSync(dir).sort()).toEqual([MARKS, NOTEBOOK].sort())
  })

  it("loses nothing when changes come at once", async () => {
    const { id } = await seed()
    const text = Array.from({ length: 20 }, (_, i) => `w${String(i).padStart(2, "0")}`).join(" ")
    await changeWith({ op: "addItem", investigation: id, item: { type: "command", value: text } })
    const key = itemKey("command", text)
    await Promise.all(Array.from({ length: 20 }, (_, i) => {
      const part = select(TEXT, text, `w${String(i).padStart(2, "0")}`)
      return changeWith(i % 2 ? { op: "highlight", investigation: id, key, ...part, color: i % 4 } : { op: "addComment", investigation: id, key, body: `c${i}`, on: part })
    }))
    const item = (await shown(id)).items.find((i) => i.key === key)!
    expect(cut(text, item.marks)).toEqual(text.split(" "))
    expect(item.comments).toHaveLength(10)
    expect(marksOf(await shown(id))).toEqual(ALL)
  })
})

describe("what is refused", () => {
  it("a place in another text, outside of it, or in a closed investigation", async () => {
    const { id } = await seed()
    const good = { op: "highlight", investigation: id, key: KEY, ...select(TEXT, KEY.slice(8), "curl"), color: 0 }
    const before = [read(NOTEBOOK), read(MARKS)]
    expect(await code(changeWith({ ...good, check: good.check + 1 }))).toBe("moved")
    for (const bad of [
      { from: 5, to: 5 }, { from: -1 }, { to: 10_000 }, { from: 1.5 }, { from: "0" }, { field: "body" }, { field: "answer" }, { field: "summary" }, { n: "x" }, { color: 4 }, { color: "yellow" }, { color: undefined },
    ]) expect(await code(changeWith({ ...good, ...bad })), JSON.stringify(bad)).toBe("invalid")
    expect(await code(changeWith({ ...good, key: "ip:192.0.2.1" }))).toBe("not_found")
    const mark = (await shown(id)).items[0].marks![0].id
    // The mark of another record.
    expect(await code(changeWith({ op: "unhighlight", investigation: id, key: "session:s-1", mark }))).toBe("not_found")
    expect(await code(changeWith({ op: "addEntry", investigation: id, body: "x", refs: [], on: null }))).toBe("invalid")
    // A comment on a text that is refused is no comment on the item.
    expect(await code(changeWith({ op: "addComment", investigation: id, key: KEY, body: "x", on: { ...good, check: 1 } }))).toBe("moved")
    expect([read(NOTEBOOK), read(MARKS)]).toEqual(before)
    await changeWith({ op: "update", investigation: id, status: "closed" })
    for (const op of [good, { op: "recolor", investigation: id, key: KEY, mark, color: 1 }, { op: "unhighlight", investigation: id, key: KEY, mark }]) expect(await code(changeWith(op))).toBe("closed")
    expect(marksOf(await shown(id))).toEqual(ALL)
  })

  it("notes and comments have no highlights of their own", async () => {
    const { id, note } = await seed()
    expect(await code(changeWith({ op: "highlight", investigation: id, entry: note, ...select({ field: "question" }, "is that so", "that"), color: 0 }))).toBe("invalid")
  })

  it("overlapping highlights become one, in the new colour", async () => {
    const { id } = await seed()
    const paint = (part: string, color: number) => changeWith({ op: "highlight", investigation: id, ...select({ field: "summary" }, SUMMARY, part), color })
    await paint("in twice, l", 1)
    await paint("a file", 2)
    const colors = async () => (await shown(id)).marks!.map((m) => [SUMMARY.slice(m.from, m.to), m.color])
    expect(await colors()).toEqual([["in twice, l", 1], ["a file", 2]])
    await paint("left a", 3)
    expect(await colors()).toEqual([["in twice, left a file", 3]])
    const [{ id: mark }] = (await shown(id)).marks!
    await changeWith({ op: "recolor", investigation: id, mark, color: 0 })
    expect(await colors()).toEqual([["in twice, left a file", 0]])
    await changeWith({ op: "unhighlight", investigation: id, mark })
    expect((await shown(id)).marks).toBeUndefined()
  })

  it("more than there is room for", async () => {
    const text = "ab ".repeat(MAX_HIGHLIGHTS + 1)
    const nb: Notebook = { version: 1, investigations: [], bookmarks: [] }
    const id = applyOp(nb, { op: "create", title: "Full", summary: text }).id!
    const marks = newMarks()
    const saved = nb.investigations[0].summary
    const paint = (i: number, len = 1) => applyOp(nb, { op: "highlight", investigation: id, field: "summary", from: i * 3, to: i * 3 + len, check: textCheck(saved), color: 0 }, undefined, marks)
    for (let i = 0; i < MAX_HIGHLIGHTS; i++) paint(i)
    expect(() => paint(MAX_HIGHLIGHTS)).toThrow("marks_full")
    paint(0, 2) // one that takes the place of another
    expect(marks.list).toHaveLength(MAX_HIGHLIGHTS)
  })

  it("more than the file has room for, whoever adds it", async () => {
    const id = (await changeWith({ op: "create", title: "Full" })).id!
    const text = "a ".repeat(MAX_MARKS / 80).trim()
    await changeNotebook((nb) => {
      const inv = nb.investigations[0]
      inv.items = Array.from({ length: 80 }, (_, i): Item => ({ key: `command:${i} ${text}`, type: "command", value: `${i} ${text}`, snapshot: {}, addedAt: "2026-01-01T00:00:00Z", comments: [] }))
      inv.summary = "one more"
    })
    await changeNotebook((nb, marks) => {
      const inv = nb.investigations[0]
      for (const item of inv.items) {
        const [record, hash] = [recordOf(marks!, { inv, item }), textHash(marks!, item.value)]
        for (let i = 0; i < MAX_MARKS / 80; i++) marks!.list.push({ id: `${item.value.split(" ")[0]}-${i}`, record, field: "text", text: hash, start: i * 2, end: i * 2 + 1, color: 0 })
      }
    }, "only")
    const before = read(MARKS)
    expect(saved().list).toHaveLength(MAX_MARKS)
    expect(await code(changeWith({ op: "highlight", investigation: id, ...select({ field: "summary" }, "one more", "one"), color: 0 }))).toBe("marks_full")
    expect(await code(changeWith({ op: "addEntry", investigation: id, body: "x", refs: [], on: select({ field: "summary" }, "one more", "one") }))).toBe("marks_full")
    expect((await readNotebook()).investigations[0].entries).toEqual([])
    expect(read(MARKS)).toBe(before)
  })
})

describe("positions in what an attacker wrote", () => {
  const HOSTILE = [SCRIPT, ATTR_BREAK, BINARY, "a\u202egnp\u202c.exe", "e\u0301\u0301\u0301o\u0308 a\u200db", "\u{1f600}x\u{1f468}\u200d\u{1f469}\u200d\u{1f467}y", "lone \ud83d and \ude00 end", "\u0627\u0644\u0639 left \u05d0\u05d1", "T1105 in <b>T1059.004</b>", "**\u4e2d\u6587** `x`\r\n\ttab"]

  it("are those of the text, wherever a selection starts and ends", () => {
    for (const text of HOSTILE) {
      const segments = segmentsOf(text, text)!
      for (let from = 0; from < text.length; from++) {
        for (let to = from + 1; to <= text.length; to++) {
          const { start, end } = toReal(text, segments, from, to)!
          const wanted = text.slice(from, to)
          expect(text.slice(start, end)).toContain(wanted)
          // Never half of a pair, and never more than its other half.
          expect(from - start === 0 || (from - start === 1 && /^[\udc00-\udfff]/.test(wanted))).toBe(true)
          expect(end - to === 0 || (end - to === 1 && /[\ud800-\udbff]$/.test(wanted))).toBe(true)
          expect(toMasked(segments, start, end)).toEqual({ from: start, to: end })
        }
      }
    }
  })

  it("and the pieces that are drawn have all of the text, whatever is marked", () => {
    for (const text of HOSTILE) {
      for (const how of [{}, { multiline: true }, { techniques: true }]) {
        const pieces = piecesOf(text, how)
        expect(pieces.map((p) => text.slice(p.from, p.to)).join("")).toBe(text)
        const all = pieces.map((p) => p.text).join("")
        for (let from = 0; from < text.length; from++) {
          const marks: TextMark[] = [{ field: "text", id: "a", color: 0, from, to: Math.min(text.length, from + 5) }, { field: "text", comment: "c", from: Math.floor(from / 2), to: from + 1 }]
          const runs = runsOf(pieces, marks)
          expect(runs.flatMap((r) => r.pieces.map((p) => p.text)).join("")).toBe(all)
          for (const m of marks) {
            const drawn = runs.filter((r) => r.marks.includes(m)).flatMap((r) => r.pieces)
            expect(drawn[0].from).toBeLessThanOrEqual(m.from)
            expect(drawn.at(-1)!.to).toBeGreaterThanOrEqual(m.to)
          }
        }
      }
    }
  })
})
