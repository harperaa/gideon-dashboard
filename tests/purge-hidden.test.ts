import fs from "node:fs"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { itemKey, type Notebook } from "@/lib/notebook/types"
import { buildMatcher, buildTextMatcher, rewriteLogFile, runCli, scanLogFile, type Identifiers } from "@/lib/purge/core"
import type { PurgeCount, PurgePreview } from "@/lib/purge/kinds"
import { setup, type Own } from "./always-mask-fixture"
import { ALIKE, ALL_CHARS, CHARS, FILLERS, PLACES, readAs, USER, V4, V6 } from "./hidden-values"
import { B, ev, iso } from "./thread-events"

// A purge of one's own data finds a listed value with characters in it that show as nothing,
// and nothing that isn't listed. The preview, the purge and the command line tool agree.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

const TEXT = "my-marker-7"
const AGENT = "example-agent/2"
const ids: Identifiers = { ips: [V4, V6], usernames: [USER, "josé", "al"], userAgents: [AGENT], strings: [TEXT] }
const LISTED = [V4, V6, USER, AGENT, TEXT]
const inside = PLACES.inside
/** Where a character is, within a value of the list and beside it, with and without something behind that. */
const AROUND: ((v: string, c: string) => string)[] = [
  inside, PLACES["in every gap"], (v, c) => c + v, (v, c) => v + c, (v, c) => `x${c}${v}`, (v, c) => `${v}${c}x`, (v, c) => `${v}${c}5`, (v, c) => `x${c}${v}${c}x`, (v, c) => `${c}${inside(v, c)}${c}y`,
]
const FIELDS = [["User", USER], ["UserAgent", AGENT], ["Command", TEXT]] as const

describe("the matcher", () => {
  const events = buildMatcher(ids)
  const text = buildTextMatcher(ids)

  it("selects what it selects in the text that a person reads, for every character there is", () => {
    const wrong: string[] = []
    const known = new Map<string, string>()
    /** What is selected in `put` with a plain character. */
    const expected = (key: string, get: () => unknown) => {
      if (!known.has(key)) known.set(key, JSON.stringify(get()))
      return known.get(key)
    }
    for (const c of ALL_CHARS) {
      const plain = readAs(c)
      const check = (key: string, get: (c: string) => unknown) => {
        if (JSON.stringify(get(c)) !== expected(`${key}/${plain}`, () => get(plain))) wrong.push(`U+${c.codePointAt(0)!.toString(16)} ${key}`)
      }
      for (const [n, put] of AROUND.entries()) {
        for (const v of LISTED) {
          check(`note ${n} ${v}`, (c) => text.identify(`a ${put(v, c)} b`))
          // What is replaced is all of the value and nothing else. A few marks have another form in NFC, and go with the digit they are on.
          if (c.normalize("NFC") === c && text.replace(`a ${put(v, c)} b`).replaceAll(c, plain) !== text.replace(`a ${put(v, plain)} b`)) wrong.push(`U+${c.codePointAt(0)!.toString(16)} replaced ${n} ${v}`)
        }
        for (const [field, v] of FIELDS) check(`event ${n} ${field}`, (c) => events.identify({ [field]: put(v, c) }))
      }
      for (const v of [V4, V6]) check(`source ${v}`, (c) => events.identify({ SourceIp: inside(v, c) }))
    }
    expect(wrong).toEqual([])
    // Not all of it is nothing.
    expect(new Set(known.values()).size).toBeGreaterThan(5)
  }, 60_000)

  it("a character that takes up no width is ignored within a value, and nothing else is", () => {
    for (const [name, c] of Object.entries(CHARS)) {
      const isMatch = [...c].every((x) => readAs(x) === "")
      for (const v of LISTED) expect(text.match(`a ${inside(v, c)} b`), `${name} in ${v}`).toBe(isMatch)
      for (const [field, v] of FIELDS) expect(events.match({ [field]: inside(v, c) }).length, `${name} in ${v}`).toBe(isMatch ? 1 : 0)
      expect(text.match(inside("al", c)), name).toBe(isMatch)
    }
  })

  it("what is more than a value without those is something else", () => {
    for (const other of [`${USER}\u200bx`, `x\u200d${USER}`, `${V4}\u200b5`, `1\u{e0101}${V4}`]) expect(text.match(`a ${other} b`), JSON.stringify(other)).toBe(false)
  })

  it("a listed value with such characters in it is found, and too little of one selects nothing", () => {
    for (const listed of ["my\u200b-marker", "👨\u200d👩\u200d👧"]) {
      const own = { ips: [], usernames: [listed], userAgents: [listed], strings: [listed] }
      expect(buildTextMatcher(own).identify(`a ${listed} b`).map((i) => i.type)).toEqual(["usernames", "userAgents", "strings"])
      expect(buildMatcher(own).match({ User: listed, UserAgent: listed, Command: listed })).toEqual(["usernames", "userAgents", "strings"])
    }
    const short = { ips: [], usernames: ["\u200b\u200b\u200b", "a\u200b\u200b"], userAgents: ["a\u200b\u200b"], strings: ["\u200b\u200b\u200b", "a\u200b\u200b"] }
    expect(buildTextMatcher(short).match("a cat")).toBe(false)
    expect(buildMatcher(short).match({ User: "", UserAgent: "a cat", Command: "a cat" })).toEqual([])
  })

  it("an accent makes something else of it, composed or not", () => {
    for (const form of ["NFC", "NFD"]) {
      expect(text.identify(`by ${"josé".normalize(form)} now`)).toEqual([{ type: "usernames", value: "josé" }])
      expect(events.identify({ User: "josé".normalize(form) })).toEqual([{ type: "usernames", value: "josé" }])
      for (const other of ["jose", "josè", "cáseyops"]) {
        expect(text.match(`by ${other.normalize(form)} now`)).toBe(false)
        expect(events.match({ User: other.normalize(form) })).toEqual([])
      }
    }
  })

  it("what only looks like a listed value is something else", () => {
    for (const [name, put] of Object.entries(ALIKE)) for (const v of LISTED) for (const other of new Set([put(v), inside(put(v), "\u200b"), v.slice(0, 2) + put(v.slice(2))])) {
      if (other.replaceAll("\u200b", "") === v) continue
      expect(text.match(`a ${other} b`), `${name}: ${v}`).toBe(false)
      expect(events.match({ SourceIp: other, User: other, UserAgent: other, Command: other }), `${name}: ${v}`).toEqual([])
    }
  })

  it("selects nothing that isn't listed", () => {
    for (const c of ["", ...Object.values(CHARS)]) {
      for (const other of [`192.0.${c}2.100`, `1${c}92.0.2.1`, `x${USER.slice(0, 4)}${c}${USER.slice(4)}`, `${USER.slice(0, 4)}${c}${USER.slice(4)}x`, `2001:db8:1234:5678:${c}:11`, `my-marker${c}8`, `al${c}ice`]) {
        expect(text.match(`a ${other} b`), JSON.stringify(other)).toBe(false)
        expect(events.match({ User: other, Command: other })).toEqual([])
      }
    }
  })
})

describe("the lines of a log that stay", () => {
  it.each(["events.log", "events.log.1.gz"])("are the same bytes: %s", async (name) => {
    const root = path.join(process.cwd(), ".tmp")
    fs.mkdirSync(root, { recursive: true })
    const dir = fs.mkdtempSync(path.join(root, "log-"))
    try {
      const line = (user: string) => JSON.stringify({ msg: "New Event", event: { User: user, Command: "a\u2028b\u2029c\x85" } })
      const mine = Buffer.from(`${line(USER)}\n`)
      // A line break of Windows, one within a line, bytes that are no UTF-8, and separators that JSON leaves as they are.
      const others = [Buffer.from(`${line("root")}\r\n`), Buffer.from("plain\rtext\n"), Buffer.from([0x61, 0xff, 0xc3, 0x0a]), Buffer.from("\n"), Buffer.from(`${line("case\u3164yops")}\n`)]
      const file = path.join(dir, name)
      const gzip = name.endsWith(".gz")
      const all = Buffer.concat([mine, ...others.flatMap((o) => [o, mine])])
      fs.writeFileSync(file, gzip ? gzipSync(all) : all)
      const f = { path: file, current: !gzip, gzip }
      expect((await scanLogFile(f, buildMatcher(ids))).total).toBe(6)
      expect((await rewriteLogFile(f, buildMatcher(ids))).total).toBe(6)
      const after = fs.readFileSync(file)
      expect((gzip ? gunzipSync(after) : after).equals(Buffer.concat(others))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("the preview, the purge and the command line tool", () => {
  let own: Own
  const T = Date.now() - 60_000
  const z = "\u200b\u{e0101}"
  const mine = [ev({ ID: "s-1", DateTime: iso(T), SourceIp: B, User: PLACES.inside(USER, z) }), ev({ ID: "s-2", DateTime: iso(T), SourceIp: B, Command: `echo ${PLACES.inside(TEXT, z)}` })]
  const others = [ev({ ID: "s-3", DateTime: iso(T), SourceIp: B, User: `case${z}y`, Command: `echo 192.0.2.${z}100` })]
  const at = iso(T)
  const item = (value: string) => ({ key: itemKey("command", value), type: "command" as const, value, snapshot: {}, addedAt: at, comments: [] })
  const notebook: Notebook = {
    version: 1, bookmarks: [],
    investigations: [{ id: "inv-1", title: `At ${PLACES.inside(V4, z)}`, status: "open", summary: "", createdAt: at, updatedAt: at, items: [item(`ping ${PLACES.inside(V6, z)}`), item(`ping 192.0.2.${z}100`)], entries: [] }],
  }
  const history = [{ id: "a", at, ruleId: "r", ruleName: `Of ${PLACES.inside(USER, z)}`, severity: "info", window: "5m", thresholdOp: "gte", threshold: 1, groupBy: "User", groups: [{ key: PLACES.inside(USER, z), count: 1 }, { key: "root", count: 1 }], deliveries: [] }]

  const start = async (events: typeof mine, stores: Record<string, unknown> = {}) => {
    const root = path.join(process.cwd(), ".tmp")
    fs.mkdirSync(root, { recursive: true })
    own = await setup({ events, root, env: { DASHBOARD_OWNER_IDENTIFIERS: "", DASHBOARD_OWNER_DEFAULTS: "false" } })
    fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: [V4, V6], hostnames: [], usernames: [USER] }))
    fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), `userAgents:\n  - ${AGENT}\nstrings:\n  - ${TEXT}\n`)
    fs.writeFileSync(path.join(own.dir, "ir-notebook.json"), JSON.stringify(stores.notebook ?? { version: 1, bookmarks: [], investigations: [] }))
    fs.writeFileSync(path.join(own.dir, "alert-history.json"), JSON.stringify(stores.history ?? []))
  }
  const count = () => own.get<PurgeCount>("/api/purge/count")
  const host = async (args: string[]) => {
    const said: string[] = []
    expect(await runCli(args, process.env, { out: (s) => said.push(s), err: (s) => said.push(s) }), said.join("")).toBe(0)
    return [...said.join("").matchAll(/: (\d+) matching/g)].reduce((n, m) => n + Number(m[1]), 0)
  }
  beforeEach(() => {
    for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  })
  afterEach(() => {
    own.cleanup()
    vi.restoreAllMocks()
  })

  describe("every character there is, in and beside a value of each kind", () => {
    const matcher = buildMatcher(ids)
    const PLACED = [inside, AROUND[3], AROUND[5], AROUND[7]]
    /** The three of the review first: they read as a name with a blank in it. */
    const REVIEW = [{ User: `case\u3164yops` }, { User: `case\uffa0yops` }, { Command: `echo my-m\u3164arker-7`, UserAgent: `example\uffa0-agent/2` }]
    const all = [
      ...REVIEW.map((fields) => ({ fields, listed: false })),
      ...ALL_CHARS.flatMap((c) => [
        ...FIELDS.flatMap(([field, v]) => PLACED.map((put) => ({ fields: { [field]: put(v, c) }, listed: matcher.match({ [field]: put(v, readAs(c)) }).length > 0 }))),
        { fields: { SourceIp: inside(V4, c) }, listed: readAs(c) === "" }, { fields: { SourceIp: inside(V6, c) }, listed: readAs(c) === "" },
      ]),
    ]
    const events = all.map(({ fields }, i) => ev({ ID: `s-${i}`, DateTime: iso(T), SourceIp: B, ...fields }))
    const listed = all.filter((e) => e.listed).length
    const lines = () => own.read("events.log").split("\n")
    /** The log as it was, without the lines of the listed ones. */
    const kept = (before: string[]) => before.filter((_, i) => !all[i]?.listed)

    it("the preview counts them, and the purge of the dashboard deletes them", async () => {
      await start(events)
      const before = lines()
      expect(before).toHaveLength(all.length + 1)
      expect(listed).toBeGreaterThan(1000)
      expect(await count()).toMatchObject({ events: listed })
      const { body: p } = await own.post<PurgePreview>("/api/purge", { action: "preview" })
      const { body } = await own.post("/api/purge", { action: "confirm", previewToken: p.token, selected: [...p.rows.keys()] })
      expect(body).toMatchObject({ purged: { events: listed } })
      expect(await host(["--apply", "--confirmed", "--writer-stopped"])).toBe(listed)
      expect(lines().join("\n") === kept(before).join("\n")).toBe(true)
      expect(await count()).toMatchObject({ total: 0 })
    }, 120_000)

    it("the command line tool counts and deletes the same", async () => {
      await start(events)
      const before = lines()
      expect(await host([])).toBe(listed)
      expect(lines().join("\n") === before.join("\n")).toBe(true)
      expect(await host(["--apply", "--all", "--writer-stopped"])).toBe(listed)
      expect(lines().join("\n") === kept(before).join("\n")).toBe(true)
      for (let i = 0; i < REVIEW.length; i++) expect(lines()[i]).toBe(before[i])
    }, 120_000)
  })

  it("notes and alerts keep what isn't listed", async () => {
    // A blank within each value, in a note, an item, a rule, a group and an error.
    const texts = FILLERS.concat("\x01", "\u0301", "\u00ad").flatMap((c) => LISTED.map((v) => `of ${inside(v, c)} now`))
    const stores = {
      notebook: { ...notebook, investigations: [{ ...notebook.investigations[0], title: texts[0], items: texts.map(item) }] },
      history: texts.map((t, i) => ({ ...history[0], id: String(i), ruleName: t, groups: [{ key: inside(USER, FILLERS[i % 2]), count: 1 }], deliveries: [{ channelId: "c", ok: false, error: t }] })),
    }
    await start(others, stores)
    const files = () => ["events.log", "ir-notebook.json", "alert-history.json"].map(own.read)
    const before = files()
    expect(await count()).toMatchObject({ total: 0 })
    expect((await own.post<PurgePreview>("/api/purge", { action: "preview" })).body.rows).toEqual([])
    await host(["--apply", "--all", "--writer-stopped"])
    expect(files()).toEqual(before)
  })

  it("select the same", async () => {
    await start([...mine, ...others], { notebook, history })
    expect(await count()).toMatchObject({ events: 2, sessions: 2, alerts: 2, notebook: 2 })
    expect(await host([])).toBe(2)
    const { body: p } = await own.post<PurgePreview>("/api/purge", { action: "preview" })
    expect(p.rows).toHaveLength(4)
    const { body } = await own.post("/api/purge", { action: "confirm", previewToken: p.token, selected: [...p.rows.keys()] })
    expect(body).toMatchObject({ purged: { events: 2, sessions: 2, alerts: 2, notebook: 2 } })
    await host(["--apply", "--confirmed", "--writer-stopped"])
    expect(await count()).toMatchObject({ total: 0 })
    expect(own.read("events.log").trim().split("\n").map((l) => JSON.parse(l).event)).toEqual(others)
    const nb = JSON.parse(own.read("ir-notebook.json")) as Notebook
    expect(nb.investigations[0]).toMatchObject({ title: "At [purged]", items: [{ value: `ping 192.0.2.${z}100` }] })
    expect(JSON.parse(own.read("alert-history.json"))).toMatchObject([{ ruleName: "Of [purged]", groups: [{ key: "root" }] }])
  })
})
