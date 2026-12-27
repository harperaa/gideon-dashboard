import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { credentialValue, itemKey, type Item, type ItemType, type Notebook, type Snapshot } from "@/lib/notebook/types"
import { countNotebook, PURGED, purgeFrom, purgeNotebook, scrubText, type TextMatcher } from "@/lib/server/notebook/purge"
import { readNotebook } from "@/lib/server/notebook/store"
import { inferredId } from "@/lib/threads/types"
import { tempDir } from "./notebook-util"

// Taking the owner's own data out of the notebook. All values are made up.

const OWNER_IP = "198.51.100.7"
const OWNER_USER = 'casey"doe'
const OWNER = [OWNER_IP, OWNER_USER, "casey-laptop"]
const OTHER_IP = "192.0.2.10"
const AT = "2026-01-01T00:00:00.000Z"
const LATER = "2026-01-02T00:00:00.000Z"

const owner: TextMatcher = {
  match: (s) => OWNER.some((o) => s.includes(o)),
  replace: (s) => OWNER.reduce((t, o) => t.replaceAll(o, PURGED), s),
}

const item = <T extends ItemType>(type: T, value: string, snapshot: Snapshot = {}, comments: string[] = []): Item & { type: T } => ({
  key: itemKey(type, value), type, value, snapshot, addedAt: AT, comments: comments.map((body, n) => ({ id: `c-${type}-${n}`, body, at: AT })),
})
const ownerPair = credentialValue(OWNER_USER, "example")
const guessed = inferredId({ ID: "req-1", DateTime: AT }, OWNER_IP)

const seed = (): Notebook => ({
  version: 1,
  investigations: [
    {
      id: "mixed", title: `Login from ${OWNER_IP}`, status: "open", summary: "Was casey-laptop me?", createdAt: AT, updatedAt: AT,
      items: [
        item("ip", OWNER_IP, {}, [`${OWNER_IP} is my own address`]),
        item("ip", OTHER_IP, {}, ["Not mine", "Seen next to casey-laptop"]),
        item("credential", ownerPair),
        item("session", guessed),
        item("session", "s-1", { ip: OWNER_IP, title: `SSH ${OWNER_IP}`, protocol: "SSH" }),
      ],
      entries: [
        { id: "note", at: LATER, body: `Compare ${OWNER_IP} with ${OTHER_IP}`, refs: [`ip:${OWNER_IP}`, `ip:${OTHER_IP}`] },
        {
          id: "ask", at: LATER, body: "Is casey-laptop mine?", refs: [`credential:${ownerPair}`, "session:s-1"],
          answers: [
            { key: "session:s-1", answer: `The client at ${OWNER_IP} logged in.`, provider: "mock", model: "mock" },
            { key: `session:${guessed}`, error: "inferred" },
            { key: `credential:${ownerPair}`, error: "type" },
          ],
        },
      ],
    },
    { id: "shell", title: "Mine", status: "closed", summary: "", createdAt: AT, updatedAt: AT, items: [item("ip", OWNER_IP, {}, ["Keep this thought"])], entries: [] },
    { id: "clean", title: "Someone else", status: "open", summary: "", createdAt: AT, updatedAt: AT, items: [item("ip", OTHER_IP, { ip: OTHER_IP })], entries: [] },
  ],
  bookmarks: [
    { ...item("session", guessed, {}, ["mine"]), tags: [] },
    { ...item("session", "s-2", { ip: OWNER_IP, protocol: "SSH" }, ["from casey-laptop"]), tags: ["casey-laptop", "todo"] },
    { ...item("session", "s-3", { ip: OTHER_IP }), tags: ["todo"] },
    { ...item("session", "s-4", { ip: OTHER_IP }, ["from casey-laptop"]), tags: ["casey-laptop", "todo"] },
  ],
})

let dir: string
const file = (name = "ir-notebook.json") => path.join(dir, name)
const write = (nb: Notebook) => fs.writeFileSync(file(), JSON.stringify(nb))
/** Every file in the data directory, as it is on disk, with the JSON escapes of the pair undone. */
const onDisk = () => fs.readdirSync(dir).map((n) => fs.readFileSync(file(n), "utf8").replaceAll("\\", "")).join("\n")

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

const NONE = { investigations: [], bookmarks: { items: 0, texts: 0 }, damagedFiles: 0 }

describe("notebook purge", () => {
  it("leaves no match behind, in the notebook or on disk", async () => {
    write(seed())
    for (const o of OWNER) expect(onDisk()).toContain(o)
    await purgeNotebook(owner)
    for (const o of OWNER) expect(onDisk()).not.toContain(o)
    expect(await countNotebook(owner)).toEqual(NONE)
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600)
  })

  it("removes matching items and replaces matches in all other text", async () => {
    write(seed())
    await purgeNotebook(owner)
    const [mixed] = (await readNotebook()).investigations
    expect(mixed).toMatchObject({ title: `Login from ${PURGED}`, summary: `Was ${PURGED} me?` })
    // The session goes for the address in what was known about it.
    expect(mixed.items.map((i) => i.key)).toEqual([`ip:${OTHER_IP}`])
    expect(mixed.items[0].comments.map((c) => c.body)).toEqual(["Not mine", `Seen next to ${PURGED}`])
    expect(mixed.entries).toEqual([
      { id: "c-ip-0", at: AT, body: `${PURGED} is my own address`, refs: [] },
      { id: "note", at: LATER, body: `Compare ${PURGED} with ${OTHER_IP}`, refs: [`ip:${OTHER_IP}`] },
      {
        id: "ask", at: LATER, body: `Is ${PURGED} mine?`, refs: [],
        answers: [
          { key: PURGED, answer: `The client at ${PURGED} logged in.`, provider: "mock", model: "mock" },
          { key: PURGED, error: "inferred" },
          { key: PURGED, error: "type" },
        ],
      },
    ])
  })

  it("keeps an emptied investigation with its comments, also a closed one, and leaves others alone", async () => {
    write(seed())
    await purgeNotebook(owner)
    const [, shell, clean] = (await readNotebook()).investigations
    expect(shell).toEqual({ ...seed().investigations[1], items: [], entries: [{ id: "c-ip-0", at: AT, body: "Keep this thought", refs: [] }] })
    expect(clean).toEqual(seed().investigations[2])
  })

  it("removes matching bookmarks and scrubs the others", async () => {
    write(seed())
    await purgeNotebook(owner)
    const { bookmarks } = await readNotebook()
    expect(bookmarks.map((b) => b.key)).toEqual(["session:s-3", "session:s-4"])
    expect(bookmarks[0]).toEqual(seed().bookmarks[2])
    expect(bookmarks[1]).toMatchObject({ snapshot: { ip: OTHER_IP }, tags: ["todo"], comments: [{ body: `from ${PURGED}` }] })
  })

  it("keeps an item that only names a match in what was known about it, and scrubs that", async () => {
    const sha = "a".repeat(64)
    const m: TextMatcher = { match: (s) => owner.match(s) || s === sha, replace: owner.replace }
    const snapshot = { ip: OTHER_IP, title: "ssh casey-laptop", service: "casey-laptop", protocol: "SSH", time: AT, sha256: sha }
    const nb = seed()
    nb.investigations = [{ ...nb.investigations[2], items: [item("session", "s-9", snapshot, ["Not mine"])] }]
    nb.bookmarks = [{ ...item("session", "s-9", snapshot), tags: ["todo"] }]
    write(nb)
    const seen: string[][] = []
    const counts = await countNotebook(m, (texts) => seen.push(texts))
    expect(counts).toEqual({ investigations: [{ id: "clean", items: 0, texts: 1 }], bookmarks: { items: 0, texts: 1 }, damagedFiles: 0 })
    expect(seen.map((texts) => texts.sort())).toEqual(Array(2).fill([sha, "casey-laptop", "ssh casey-laptop"]))
    expect(await purgeNotebook(m)).toEqual(counts)
    const { investigations: [inv], bookmarks: [mark] } = await readNotebook()
    const scrubbed = { ip: OTHER_IP, title: `ssh ${PURGED}`, service: PURGED, protocol: "SSH", time: AT }
    expect(inv.items).toEqual([item("session", "s-9", scrubbed, ["Not mine"])])
    expect(mark).toEqual({ ...item("session", "s-9", scrubbed), tags: ["todo"] })
    expect(await countNotebook(m)).toEqual(NONE)
  })

  it("tells all that matches in an item it removes, as each of it alone would change it", () => {
    const nb = seed()
    nb.investigations = [{ ...nb.investigations[2], items: [item("session", "s-9", { ip: OWNER_IP, title: "casey-laptop" })] }]
    nb.bookmarks = []
    const seen: string[][] = []
    purgeFrom(nb, owner, (texts) => seen.push(texts))
    expect(seen).toHaveLength(1)
    expect(new Set(seen[0])).toEqual(new Set([OWNER_IP, "casey-laptop"]))
  })

  it("counts what a purge then changes, without changing it or returning any text", async () => {
    write(seed())
    const before = fs.readFileSync(file(), "utf8")
    const counts = await countNotebook(owner)
    expect(fs.readFileSync(file(), "utf8")).toBe(before)
    expect(counts).toEqual({
      // Title, summary, 2 comments, 2 bodies and 1 answer. What names a removed item goes with it.
      investigations: [{ id: "mixed", items: 4, texts: 7 }, { id: "shell", items: 1, texts: 0 }],
      bookmarks: { items: 2, texts: 2 },
      damagedFiles: 0,
    })
    expect(await purgeNotebook(owner)).toEqual(counts)
  })

  it("scrubs damaged files that were set aside, and keeps the rest of them", async () => {
    const name = "ir-notebook.damaged-2026-01-01-abc.json"
    fs.writeFileSync(file(name), `{"title":"${OWNER_IP} and ${OTHER_IP}`)
    expect(await countNotebook(owner)).toEqual({ ...NONE, damagedFiles: 1 })
    expect(await purgeNotebook(owner)).toEqual({ ...NONE, damagedFiles: 1 })
    expect(fs.readFileSync(file(name), "utf8")).toBe(`{"title":"${PURGED} and ${OTHER_IP}`)
    expect(await countNotebook(owner)).toEqual(NONE)
  })

  it("does not change the notebook it is given", () => {
    const nb = seed()
    purgeFrom(nb, owner)
    expect(nb).toEqual(seed())
  })

  it("replaces a text as a whole when a match is left in it", () => {
    expect(scrubText(`from ${OWNER_IP}`, { ...owner, replace: (s) => s })).toBe(PURGED)
    expect(scrubText("nothing here", { ...owner, replace: () => "never called" })).toBe("nothing here")
  })
})
