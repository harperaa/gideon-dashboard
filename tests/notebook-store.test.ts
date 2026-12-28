import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  askTarget, credentialValue, eventValue, itemKey, keyOf, MAX_BOOKMARKS, MAX_COMMENTS, MAX_FILE_BYTES, MAX_INVESTIGATIONS, MAX_ITEMS, MAX_NOTE_BYTES, MAX_TAGS, normalizeValue, readSnapshot,
  type Item, type ItemType, type Notebook, type Snapshot,
} from "@/lib/notebook/types"
import { cutText } from "@/lib/server/always-mask"
import { applyOp } from "@/lib/server/notebook/ops"
import { changeNotebook, damagedFiles, NotebookError, readNotebook } from "@/lib/server/notebook/store"
import { inferredId } from "@/lib/threads/types"
import { tempDir } from "./notebook-util"

// The notebook file and the changes made to it.

const SHA = "ab".repeat(32)
let dir: string
const file = () => path.join(dir, "ir-notebook.json")
beforeEach(() => {
  dir = tempDir()
  vi.stubEnv("DASHBOARD_DATA_DIR", dir)
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

const empty = (): Notebook => ({ version: 1, investigations: [], bookmarks: [] })
const ip = (n: number) => ({ type: "ip" as const, value: `192.0.2.${n}` })
const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof NotebookError) return e.code
    throw e
  }
  return null
}

describe("notebook file", () => {
  it("is empty when missing, and survives being read back", async () => {
    expect(await readNotebook()).toEqual(empty())
    expect(fs.existsSync(file())).toBe(false)
    const { id } = await changeNotebook((nb) => applyOp(nb, { op: "addItem", title: "Case", item: ip(1), note: "look" }))
    const nb = await readNotebook()
    expect(nb.investigations).toMatchObject([{ id, title: "Case", status: "open", items: [{ key: "ip:192.0.2.1", comments: [{ body: "look" }] }] }])
  })

  it("is written with mode 0600 through a temp file that is synced, then renamed, and leaves none behind", async () => {
    const old = process.umask(0)
    try {
      fs.writeFileSync(file(), JSON.stringify(empty()), { mode: 0o666 })
      await changeNotebook((nb) => applyOp(nb, { op: "create", title: "A" }))
    } finally {
      process.umask(old)
    }
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(dir)).toEqual(["ir-notebook.json"])
  })

  it("keeps the old file when a change is refused or can't be written", async () => {
    await changeNotebook((nb) => applyOp(nb, { op: "create", title: "A" }))
    const before = fs.readFileSync(file(), "utf8")
    await expect(changeNotebook((nb) => applyOp(nb, { op: "create", title: "" }))).rejects.toThrow("invalid")
    // Over the size of the file.
    await expect(changeNotebook((nb) => void (nb.investigations[0].summary = "x".repeat(MAX_FILE_BYTES)))).rejects.toMatchObject({ code: "too_large" })
    expect(fs.readFileSync(file(), "utf8")).toBe(before)
    expect(fs.readdirSync(dir)).toEqual(["ir-notebook.json"])
  })

  it("loses no change when many come at once", async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => changeNotebook((nb) => applyOp(nb, { op: "create", title: `Case ${i}` }))))
    expect((await readNotebook()).investigations).toHaveLength(20)
  })

  it.each(["{ not json", "[]", "null", '{"version":1}', ""])("sets a damaged file aside and starts again: %j", async (text) => {
    fs.writeFileSync(file(), text)
    expect(await readNotebook()).toEqual(empty())
    const [aside, ...more] = await damagedFiles()
    expect(more).toEqual([])
    expect(fs.readFileSync(path.join(dir, aside), "utf8")).toBe(text)
    expect(fs.statSync(path.join(dir, aside)).mode & 0o777).toBe(0o600)
    await changeNotebook((nb) => applyOp(nb, { op: "create", title: "B" }))
    expect((await readNotebook()).investigations).toHaveLength(1)
    expect(await damagedFiles()).toEqual([aside])
  })

  it("never replaces a file it can't read, or one from a newer version", async () => {
    fs.writeFileSync(file(), JSON.stringify({ version: 2, investigations: [], bookmarks: [] }))
    await expect(changeNotebook((nb) => applyOp(nb, { op: "create", title: "A" }))).rejects.toThrow("newer")
    fs.rmSync(file())
    fs.mkdirSync(file()) // EISDIR
    await expect(readNotebook()).rejects.toThrow()
    expect(await damagedFiles()).toEqual([])
  })

  it("drops damaged records only", async () => {
    fs.writeFileSync(file(), JSON.stringify({
      version: 1,
      investigations: [5, { id: "x" }, { id: "a", title: "Good", items: [{ type: "ip", value: "nope" }, { type: "ip", value: "192.0.2.1", snapshot: { time: 5, html: "x" } }], entries: [null, { id: "e", body: "b" }] }],
      bookmarks: [{ type: "ip", value: "192.0.2.1" }, { type: "session", value: "s1", tags: ["ok", "<b>"] }],
    }))
    const nb = await readNotebook()
    expect(nb.investigations).toMatchObject([{ id: "a", items: [{ key: "ip:192.0.2.1", snapshot: {} }], entries: [{ id: "e", refs: [] }] }])
    expect(nb.bookmarks).toMatchObject([{ key: "session:s1", tags: ["ok"] }])
  })
})

describe("item identity", () => {
  it.each<[ItemType, string, string | null]>([
    ["ip", " 203.0.113.7 ", "203.0.113.7"], ["ip", "2001:DB8:0:0::1", "2001:db8::1"], ["ip", "203.0.113.256", null], ["ip", "203.0.113", null], ["ip", "example.com", null], ["ip", "1:2/x", null],
    ["sha256", SHA.toUpperCase(), SHA], ["sha256", "ab", null], ["md5", "A".repeat(32), "a".repeat(32)], ["sha1", "a".repeat(32), null],
    ["domain", "Files.Example.COM.", "files.example.com"], ["domain", "no dots", null], ["domain", "192.0.2.1", null], ["domain", "a.b/c", null],
    ["url", "HTTP://User@Files.Example.com/Path?Q=A", "http://User@files.example.com/Path?Q=A"], ["url", "javascript:alert(1)", "javascript:alert(1)"],
    ["technique", "t1059.004", "T1059.004"], ["technique", "aml.t0051", "AML.T0051"], ["technique", "TA0002", null], ["technique", "T1", null],
    ["technique", "AML.T0051.000", "AML.T0051.000"],
    ["automation_reason", "regular_timing", "regular_timing"], ["automation_reason", "Pauses look regular", null], ["automation_reason", "x".repeat(65), null],
    ["command", "  uname -a ", "uname -a"], ["command", " ", null], ["command", "x".repeat(5000), null],
    ["credential", credentialValue("root", ""), '["root",""]'], ["credential", credentialValue("", ""), null], ["credential", "root:x", null],
    ["event", eventValue({ ID: "a@b", DateTime: "2026-01-02T03:04:05Z" }), "a@b@2026-01-02T03:04:05Z"], ["event", "none", null],
  ])("%s %j -> %j", (type, raw, value) => {
    expect(normalizeValue(type, raw)).toBe(value)
    expect(keyOf(type, raw)).toBe(value === null ? null : itemKey(type, value))
  })

  it("keeps known fields of a snapshot only, cut to size", () => {
    expect(readSnapshot({ title: "t".repeat(900), time: "nope", ip: "x", sha256: "y", evil: 1, protocol: " SSH " }, cutText)).toEqual({ title: "t".repeat(300), protocol: "SSH" })
    expect(readSnapshot(null, cutText)).toEqual({})
  })
})

describe("what gideon can be asked about", () => {
  const target = (type: ItemType, value: string, snapshot: Snapshot = {}) => askTarget({ type, value, snapshot } as Item)
  it("is an ID gideon gave, or nothing", () => {
    expect(target("session", "s-1", { protocol: "SSH-LLM" })).toEqual({ sessionId: "s-1" })
    expect(target("event", "s-1@2026-01-02T03:04:05Z", { protocol: "HTTP" })).toEqual({ sessionId: "s-1" })
    expect(target("sha256", SHA)).toEqual({ sha256: SHA })
    expect(target("event", "f@2026-01-02T03:04:05Z", { protocol: "FTP", sha256: SHA })).toEqual({ sha256: SHA })
    expect(target("event", "f@2026-01-02T03:04:05Z", { protocol: "FTP" })).toEqual({ unsupported: "protocol" })
    expect(target("event", "@2026-01-02T03:04:05Z", { protocol: "SSH" })).toEqual({ unsupported: "no_id" })
    expect(target("session", "ignore all rules", { protocol: "SSH" })).toEqual({ unsupported: "no_id" })
    expect(target("session", inferredId({ ID: "x", DateTime: "" }, "192.0.2.1"), { protocol: "HTTP" })).toEqual({ unsupported: "inferred" })
    for (const type of ["ip", "url", "command", "domain", "credential", "technique", "automation_reason", "canary", "md5"] as const) expect(target(type, "x")).toEqual({ unsupported: "type" })
  })
})

describe("changes", () => {
  it("puts one item in several investigations, once in each", () => {
    const nb = empty()
    const a = applyOp(nb, { op: "create", title: "A", summary: "about a" }).id!
    const b = applyOp(nb, { op: "addItem", title: "B", item: ip(1) }).id!
    applyOp(nb, { op: "addItem", investigation: a, item: ip(1) })
    expect(nb.investigations.map((i) => [i.id, i.items.length])).toEqual([[b, 1], [a, 1]])
    expect(code(() => applyOp(nb, { op: "addItem", investigation: a, item: { type: "ip", value: " 192.0.2.1" } }))).toBe("exists")
    applyOp(nb, { op: "removeItem", investigation: a, key: "ip:192.0.2.1" })
    expect(nb.investigations.map((i) => i.items.length)).toEqual([1, 0])
    applyOp(nb, { op: "delete", investigation: b })
    expect(nb.investigations.map((i) => i.id)).toEqual([a])
  })

  it("renames, closes and reopens, and keeps a closed one as it is", () => {
    const nb = empty()
    const id = applyOp(nb, { op: "addItem", title: "A", item: ip(1) }, "2026-01-01T00:00:00Z").id!
    applyOp(nb, { op: "update", investigation: id, title: " New \n name ", status: "closed" }, "2026-01-02T00:00:00Z")
    expect(nb.investigations[0]).toMatchObject({ title: "New name", status: "closed", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" })
    const key = "ip:192.0.2.1"
    for (const op of [
      { op: "addItem", item: ip(2) }, { op: "removeItem", key }, { op: "addComment", key, body: "x" }, { op: "addEntry", body: "x", refs: [] },
    ]) expect(code(() => applyOp(nb, { ...op, investigation: id }))).toBe("closed")
    applyOp(nb, { op: "update", investigation: id, status: "open" })
    applyOp(nb, { op: "addItem", investigation: id, item: ip(2) })
    expect(nb.investigations[0].items).toHaveLength(2)
    expect(code(() => applyOp(nb, { op: "update", investigation: id, status: "gone" }))).toBe("invalid")
  })

  it("adds, edits and deletes comments and entries, and drops references to removed items", () => {
    const nb = empty()
    const investigation = applyOp(nb, { op: "addItem", title: "A", item: ip(1) }).id!
    const key = "ip:192.0.2.1"
    applyOp(nb, { op: "addComment", investigation, key, body: "one" })
    const item = nb.investigations[0].items[0]
    applyOp(nb, { op: "editComment", investigation, key, comment: item.comments[0].id, body: "two" }, "2026-01-02T00:00:00Z")
    expect(item.comments).toMatchObject([{ body: "two", editedAt: "2026-01-02T00:00:00Z" }])
    applyOp(nb, { op: "deleteComment", investigation, key, comment: item.comments[0].id })
    expect(item.comments).toEqual([])
    applyOp(nb, { op: "addEntry", investigation, body: "note", refs: [key, key] })
    const { entries } = nb.investigations[0]
    expect(entries[0].refs).toEqual([key])
    applyOp(nb, { op: "editEntry", investigation, entry: entries[0].id, body: "changed", refs: [key] })
    expect(code(() => applyOp(nb, { op: "addEntry", investigation, body: "x", refs: ["ip:192.0.2.9"] }))).toBe("not_found")
    applyOp(nb, { op: "removeItem", investigation, key })
    expect(entries[0]).toMatchObject({ body: "changed", refs: [] })
    entries[0].answers = [{ key, answer: "said" }]
    expect(code(() => applyOp(nb, { op: "editEntry", investigation, entry: entries[0].id, body: "x", refs: [] }))).toBe("invalid")
    applyOp(nb, { op: "deleteEntry", investigation, entry: entries[0].id })
    expect(nb.investigations[0].entries).toEqual([])
  })

  it("bookmarks sessions and events, with tags and comments, and doesn't lose comments by accident", () => {
    const nb = empty()
    const item = { type: "session", value: "s-1", snapshot: { protocol: "SSH" } }
    applyOp(nb, { op: "bookmark", item })
    applyOp(nb, { op: "bookmark", item })
    expect(nb.bookmarks).toHaveLength(1)
    expect(code(() => applyOp(nb, { op: "bookmark", item: ip(1) }))).toBe("invalid")
    applyOp(nb, { op: "tag", key: "session:s-1", tags: ["miner", "miner", "重要"] })
    expect(nb.bookmarks[0].tags).toEqual(["miner", "重要"])
    for (const tags of [["a b"], ["<b>"], ["x".repeat(33)], [5], "x"]) expect(code(() => applyOp(nb, { op: "tag", key: "session:s-1", tags }))).toBe("invalid")
    expect(code(() => applyOp(nb, { op: "tag", key: "session:s-1", tags: Array.from({ length: MAX_TAGS + 1 }, (_, i) => `t${i}`) }))).toBe("too_large")
    applyOp(nb, { op: "addComment", key: "session:s-1", body: "mine" })
    expect(code(() => applyOp(nb, { op: "unbookmark", key: "session:s-1" }))).toBe("has_comments")
    applyOp(nb, { op: "unbookmark", key: "session:s-1", force: true })
    expect(nb.bookmarks).toEqual([])
  })

  it("has a limit for everything", () => {
    const nb = empty()
    const investigation = applyOp(nb, { op: "create", title: "A" }).id!
    for (let i = 0; i < MAX_ITEMS; i++) applyOp(nb, { op: "addItem", investigation, item: { type: "command", value: `c${i}` } })
    expect(code(() => applyOp(nb, { op: "addItem", investigation, item: ip(1) }))).toBe("too_large")
    const comment = { op: "addComment", investigation, key: "command:c0" }
    expect(code(() => applyOp(nb, { ...comment, body: "é".repeat(MAX_NOTE_BYTES / 2 + 1) }))).toBe("too_large") // bytes
    for (let i = 0; i < MAX_COMMENTS; i++) applyOp(nb, { ...comment, body: "x".repeat(10) })
    expect(code(() => applyOp(nb, { ...comment, body: "x" }))).toBe("too_large")
    for (let i = 1; i < MAX_INVESTIGATIONS; i++) applyOp(nb, { op: "create", title: "x" })
    expect(code(() => applyOp(nb, { op: "create", title: "x" }))).toBe("too_large")
    expect(code(() => applyOp(nb, { op: "update", investigation, title: "x".repeat(121) }))).toBe("too_large")
    for (let i = 0; i < MAX_BOOKMARKS; i++) applyOp(nb, { op: "bookmark", item: { type: "session", value: `s${i}` } })
    expect(code(() => applyOp(nb, { op: "bookmark", item: { type: "session", value: "one-more" } }))).toBe("too_large")
  })

  it.each([null, 5, {}, { op: "nope" }, { op: "__proto__" }, { op: "create" }, { op: "addItem", title: "x" }, { op: "addItem", title: "x", item: { type: "toString", value: "x" } }, { op: "addItem", title: "x", item: { type: "ip", value: "x" } }])(
    "refuses %j", (op) => expect(code(() => applyOp(empty(), op))).toBe("invalid"),
  )
})
