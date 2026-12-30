import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { itemKey, type Notebook } from "@/lib/notebook/types"
import { buildMatcher, buildTextMatcher, runCli, type Identifiers } from "@/lib/purge/core"
import type { PurgeCount, PurgePreview } from "@/lib/purge/kinds"
import { setup, type Own } from "./always-mask-fixture"
import { CHARS, PLACES, USER, V4, V6 } from "./hidden-values"
import { B, ev, iso } from "./thread-events"

// A purge of one's own data finds a listed value with characters in it that show as nothing,
// and nothing that isn't listed. The preview, the purge and the command line tool agree.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

const TEXT = "my-marker-text"
const AGENT = "example-agent/2"
const ids: Identifiers = { ips: [V4, V6], usernames: [USER, "josé", "al"], userAgents: [AGENT], strings: [TEXT] }
const MARKS = ["acute accent", "overlay", "keycap", "Khmer vowel"]
const HIDDEN = Object.entries(CHARS).filter(([name]) => !MARKS.includes(name) || name === "Khmer vowel")

describe("the matcher", () => {
  const events = buildMatcher(ids)
  const text = buildTextMatcher(ids)

  it.each(HIDDEN)("%s", (_, c) => {
    for (const [where, put] of Object.entries(PLACES)) {
      expect(events.identify({ User: put(USER, c) }), where).toEqual([{ type: "usernames", value: USER }])
      expect(events.identify({ UserAgent: `x ${put(AGENT, c)}` }), where).toEqual([{ type: "userAgents", value: AGENT }])
      expect(events.identify({ Command: `echo ${put(TEXT, c)}` }), where).toEqual([{ type: "strings", value: TEXT }])
      for (const [type, v] of [["ips", V4], ["ips", V6], ["usernames", USER], ["userAgents", AGENT], ["strings", TEXT]] as const) {
        const note = `from ${put(v, c)} and on`
        expect(text.identify(note), where).toEqual([{ type, value: v }])
        expect(text.replace(note).replaceAll(c, ""), where).toBe("from [purged] and on")
      }
      expect(text.match(put("al", c))).toBe(true)
    }
  })

  it("an accent makes another name, but no other address", () => {
    for (const name of MARKS.slice(0, 2)) expect(text.identify(`at ${PLACES.inside(V4, CHARS[name])} now`)).toEqual([{ type: "ips", value: V4 }])
    for (const form of ["NFC", "NFD"]) {
      expect(text.identify(`by ${"josé".normalize(form)} now`)).toEqual([{ type: "usernames", value: "josé" }])
      expect(events.identify({ User: "josé".normalize(form) })).toEqual([{ type: "usernames", value: "josé" }])
      for (const other of ["jose", "josè", "cáseyops"]) {
        expect(text.match(`by ${other.normalize(form)} now`)).toBe(false)
        expect(events.match({ User: other.normalize(form) })).toEqual([])
      }
    }
  })

  it("selects nothing that isn't listed", () => {
    for (const c of ["", ...Object.values(CHARS)]) {
      for (const other of [`192.0.${c}2.100`, `1${c}92.0.2.1`, `x${USER.slice(0, 4)}${c}${USER.slice(4)}`, `${USER.slice(0, 4)}${c}${USER.slice(4)}x`, `2001:db8:1234:5678:${c}:11`, `my-marker${c}text`, `al${c}ice`]) {
        expect(text.match(`a ${other} b`), JSON.stringify(other)).toBe(false)
        expect(events.match({ User: other, Command: other })).toEqual([])
      }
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

  beforeEach(async () => {
    for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
    const root = path.join(process.cwd(), ".tmp")
    fs.mkdirSync(root, { recursive: true })
    own = await setup({ events: [...mine, ...others], root, env: { DASHBOARD_OWNER_IDENTIFIERS: "", DASHBOARD_OWNER_DEFAULTS: "false" } })
    fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: [V4, V6], hostnames: [], usernames: [USER] }))
    fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), `strings:\n  - ${TEXT}\n`)
    fs.writeFileSync(path.join(own.dir, "ir-notebook.json"), JSON.stringify(notebook))
    fs.writeFileSync(path.join(own.dir, "alert-history.json"), JSON.stringify(history))
  })
  afterEach(() => {
    own.cleanup()
    vi.restoreAllMocks()
  })

  it("select the same", async () => {
    const count = () => own.get<PurgeCount>("/api/purge/count")
    const host = async (args: string[]) => {
      const said: string[] = []
      expect(await runCli(args, process.env, { out: (s) => said.push(s), err: (s) => said.push(s) })).toBe(0)
      return [...said.join("").matchAll(/: (\d+) matching/g)].reduce((n, m) => n + Number(m[1]), 0)
    }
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
