// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { credentialValue, itemKey, type Item, type ItemType, type Notebook, type Snapshot } from "@/lib/notebook/types"
import { textCheck } from "@/lib/notebook/marks"
import { runCli } from "@/lib/purge/core"
import { totalOf, type KindCounts, type PurgeCount, type PurgePreview, type PurgeResult } from "@/lib/purge/kinds"
import type { GideonEvent } from "@/lib/types"
import { HOST, IN_RANGE, IP, IP6, MARKER, PRIVATE, PURGED as LISTED, setup, SHARED, USER, type Own } from "./always-mask-fixture"
import { B, C, ev, http, iso, SHA } from "./thread-events"

// Every store is seeded with the operator's own data, which is then counted, purged through
// the button, the route and the command line tool, and looked for everywhere.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const SLOW = { timeout: 20_000 }

const T0 = Date.now() - 30 * 60_000
const line = (e: object) => JSON.stringify({ msg: "New Event", event: e }) + "\n"

/** Someone else's: the first names a listed host, which selects nothing. */
const SCANNER = http({ DateTime: iso(T0), ID: "req-scan", SourceIp: C, RemoteAddr: `${C}:1`, HostHTTPRequest: HOST, TLSServerName: HOST, Headers: `[Key: Host, values: ${HOST}],`, HeadersMap: { Host: [HOST] } })
const ATTACKER = ev({ DateTime: iso(T0 + 1000), ID: "s-other", SourceIp: B, User: "root", Command: "id" })
const LIVE: GideonEvent[] = [
  SCANNER,
  ATTACKER,
  ev({ DateTime: iso(T0 + 2000), ID: "s-own", SourceIp: IP, RemoteAddr: `${IP}:1`, User: USER, Status: "Start" }),
  ev({ DateTime: iso(T0 + 3000), ID: "s-own", SourceIp: IP, Msg: "Artifact captured", Artifact: { SHA256: SHA, SHA1: "b".repeat(40), MD5: "c".repeat(32), Size: 12, MIME: "text/plain", Source: "http://example.com/a", Filename: "a" } }),
  ev({ DateTime: iso(T0 + 4000), ID: "s-user", SourceIp: B, User: USER }),
  http({ DateTime: iso(T0 + 5000), ID: "req-own", SourceIp: IP6, RemoteAddr: `[${IP6}]:1` }),
]
const ROTATED = [ev({ DateTime: iso(T0 - 9000), ID: "s-shared", SourceIp: SHARED }), ATTACKER]
const OLDER = [ev({ DateTime: iso(T0 - 99_000), ID: "s-listed", SourceIp: LISTED }), ev({ DateTime: iso(T0 - 98_000), ID: "s-range", SourceIp: IN_RANGE })]

const AT = iso(T0)
const item = <T extends ItemType>(type: T, value: string, snapshot: Snapshot = {}, comments: string[] = []): Item & { type: T } => ({
  key: itemKey(type, value), type, value, snapshot, addedAt: AT, comments: comments.map((body, n) => ({ id: `c-${type}-${n}`, body, at: AT })),
})
const NOTEBOOK: Notebook = {
  version: 1,
  investigations: [
    {
      id: "inv-1", title: `Visit from ${IP}`, status: "open", summary: "", createdAt: AT, updatedAt: AT,
      items: [item("session", "s-own", { ip: IP, protocol: "SSH" }, [`${USER} was here`]), item("credential", credentialValue(USER, "example")), item("ip", B, { ip: B }, ["Look again"])],
      entries: [{ id: "e1", at: AT, body: "Who?", refs: [`ip:${B}`], answers: [{ key: `ip:${B}`, answer: `Same as ${IP6}.`, provider: "mock", model: "mock" }] }],
    },
    { id: "inv-2", title: "Mine", status: "closed", summary: "", createdAt: AT, updatedAt: AT, items: [item("ip", SHARED, {}, ["Keep this thought"])], entries: [] },
  ],
  bookmarks: [{ ...item("session", "s-range", { ip: IN_RANGE }), tags: [] }, { ...item("session", "s-other", { ip: B }), tags: ["todo"] }],
}
const alert = (id: string, groupBy: string | null, groups: { key: string; count: number }[], more = {}) => ({
  id, at: AT, ruleId: "r1", ruleName: "Rule", severity: "warning", window: "5m", thresholdOp: "gte", threshold: 1, groupBy, groups, deliveries: [], ...more,
})
const HISTORY = [
  alert("a1", "SourceIp", [{ key: IP, count: 3 }]),
  alert("a2", "SourceIp", [{ key: IP, count: 1 }, { key: B, count: 1 }]),
  alert("a3", "User", [{ key: USER, count: 1 }]),
  alert("a4", null, [{ key: "", count: 2 }], { ruleName: `Traffic of ${USER}`, deliveries: [{ channelId: "c", ok: false, error: `no route to ${IP}` }] }),
]
/** Sessions: s-own, s-user, req-own, s-shared, s-listed, s-range. Notebook: 4 items and bookmarks, title, comment, answer. */
const ALL: PurgeCount = { total: 7 + 5 + 7, events: 7, sessions: 6, files: 1, alerts: 5, notebook: 7, shared: 0 }
const NONE: PurgeCount = { total: 0, events: 0, sessions: 0, files: 0, alerts: 0, notebook: 0, shared: 0 }

let own: Own
const file = (name: string) => path.join(own.dir, name)
const count = () => own.get<PurgeCount>("/api/purge/count")
const preview = async () => (await own.post<PurgePreview>("/api/purge", { action: "preview" })).body
const confirm = (p: PurgePreview, selected: unknown) => own.post<PurgeResult>("/api/purge", { action: "confirm", previewToken: p.token, selected })
/** What the host does when it sees the trigger file. */
const host = async (args = ["--apply", "--confirmed", "--writer-stopped"]) => {
  const said: string[] = []
  const code = await runCli(args, process.env, { out: (s) => said.push(s), err: (s) => said.push(s) })
  for (const v of SECRET) expect(said.join("")).not.toContain(v)
  return { code, said: said.join("") }
}
const HOSTS = ["unlisted-lab", "node7"]
const SECRET = PRIVATE.filter((v) => !HOSTS.includes(v))
/** All that is stored but the lists themselves. */
function onDisk() {
  const lists = ["owner-identifiers.json", "own.purge.yaml"]
  return fs.readdirSync(own.dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !lists.includes(f.name))
    .map((f) => {
      const data = fs.readFileSync(path.join(f.parentPath, f.name))
      return `${f.name}: ${f.name.endsWith(".gz") ? gunzipSync(data) : data}`
    })
    .join("\n")
}
/** But for the key of the masks, which the first answer with one creates. */
const stored = () => Object.fromEntries(fs.readdirSync(own.dir, { withFileTypes: true }).filter((f) => f.isFile() && f.name !== "mask.key").map((f) => [f.name, fs.readFileSync(file(f.name), "base64")]))

beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  const root = path.join(process.cwd(), ".tmp")
  fs.mkdirSync(root, { recursive: true })
  own = await setup({ events: LIVE, root })
  vi.stubEnv("GIDEON_PURGE_TRIGGER", file("trigger"))
  vi.stubEnv("GIDEON_PURGE_TRIGGER_ENABLED", "true")
  fs.writeFileSync(file("events.log.1"), ROTATED.map(line).join(""))
  fs.writeFileSync(file("events.log.2.gz"), gzipSync(OLDER.map(line).join("")))
  fs.writeFileSync(file("ir-notebook.json"), JSON.stringify(NOTEBOOK))
  fs.writeFileSync(file("alert-history.json"), JSON.stringify(HISTORY))
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})

describe("count and purge", () => {
  it("counts every store, purges all of it, and then finds nothing anywhere", async () => {
    expect(await count()).toEqual(ALL)
    const statsBefore = await own.get<{ totals: { events: number } }>("/api/stats?range=all")
    const p = await preview()
    expect(p.rows.map((r) => r.type).sort()).toEqual(["ips", "ips", "ips", "ips", "ips", "usernames"])
    const { status, body } = await confirm(p, [...p.rows.keys()])
    expect(status).toBe(200)
    expect({ log: body.log, purged: { total: totalOf(body.purged), ...body.purged } }).toEqual({ log: "requested", purged: ALL })

    // The log is left to the host, which was told what to purge before it was started.
    expect(await count()).toEqual({ ...NONE, total: 7, events: 7, sessions: 6, files: 1 })
    expect(own.read("trigger")).toBe("purge-requested\n")
    expect(await host()).toMatchObject({ code: 0 })
    expect(await count()).toEqual(NONE)
    expect((await preview()).rows).toEqual([])

    const disk = onDisk()
    for (const v of SECRET) expect(disk).not.toContain(v)
    // Others' records are all there, that of a scanner with a listed host name in its Host header too.
    expect(own.read("events.log")).toBe([SCANNER, ATTACKER].map(line).join(""))
    expect(own.read("events.log.1")).toBe(line(ATTACKER))
    expect(JSON.parse(own.read("alert-history.json"))).toMatchObject([
      { id: "a2", groups: [{ key: B, count: 1 }] },
      { id: "a4", ruleName: "Traffic of [purged]", deliveries: [{ error: "no route to [purged]" }] },
    ])
    const nb = JSON.parse(own.read("ir-notebook.json")) as Notebook
    expect(nb.investigations[0]).toMatchObject({ title: "Visit from [purged]", items: [{ value: B }] })
    expect(nb.investigations[0].entries.map((e) => e.body).sort()).toEqual(["Who?", "[purged] was here"])
    expect(JSON.stringify(nb.investigations[0].entries)).toContain("Same as [purged].")
    expect(nb.investigations[1]).toMatchObject({ title: "Mine", items: [], entries: [{ body: "Keep this thought" }] })
    expect(nb.bookmarks.map((b) => b.value)).toEqual(["s-other"])

    // Neither do the routes know any of it, masked or not.
    own.sent.length = 0
    const stats = await own.get<{ totals: { events: number } }>("/api/stats?range=all")
    expect(stats.totals.events).toBeLessThan(statsBefore.totals.events)
    for (const url of ["/api/events?range=all&limit=100", "/api/threads?range=all", "/api/artifacts?range=all", "/api/alerts/history", "/api/notebook"]) expect((await own.call(url)).status, url).toBe(200)
    const sent = own.sent.join("\n")
    for (const v of [...PRIVATE, "***.91", "9c3e", "yops", "s-own", SHA]) expect(sent).not.toContain(v)
  })

  it("deletes exactly what was checked", async () => {
    const p = await preview()
    // Only the username: found where it is the user, whatever the address.
    const i = p.rows.findIndex((r) => r.type === "usernames")
    const { body } = await confirm(p, [i])
    await host()
    expect(body.purged).toMatchObject({ events: 2, alerts: 2 })
    expect(await count()).toMatchObject({ events: 5, alerts: 3 })
    const left = onDisk()
    expect(left).not.toContain(USER)
    for (const v of [IP, IP6, SHARED, LISTED, IN_RANGE]) expect(left).toContain(v)

    // One address of a listed range or the default one, and not the others in it.
    const q = await preview()
    const before = await count()
    const events = q.groups.filter((g) => g.of.length === 1).find((g) => g.n.events && g.n.notebook === undefined && !g.n.alerts)!
    const second = await confirm(q, events.of)
    await host()
    expect(totalOf(before) - totalOf(await count())).toBe(totalOf(second.body.purged))
  })

  it("tells when the host did not finish, and can be confirmed again at once", async () => {
    const p = await preview()
    expect(p.failed).toBe(false)
    await confirm(p, [...p.rows.keys()])
    expect(await preview()).toMatchObject({ waiting: true, failed: false })
    // A compressed file that is damaged: the host can't tell what is in it.
    const whole = fs.readFileSync(file("events.log.2.gz"))
    fs.writeFileSync(file("events.log.2.gz"), whole.subarray(0, -12))
    fs.utimesSync(file("events.log.2.gz"), new Date(T0), new Date(T0))
    expect(await host()).toMatchObject({ code: 1, said: expect.stringContaining("NOT complete") })
    fs.writeFileSync(file("events.log.2.gz"), whole)

    const again = await preview()
    expect(again).toMatchObject({ waiting: false, failed: true })
    const { PurgeSelection } = await import("@/components/purge-button")
    render(<PurgeSelection preview={again} chosen={new Set(again.rows.keys())} onChange={() => {}} />)
    expect(screen.getByRole("alert").textContent).toMatch(/未完成|not completed/)
    expect((await confirm(again, [...again.rows.keys()])).status).toBe(200)
    expect(await host()).toMatchObject({ code: 0 })
    expect(await count()).toEqual(NONE)
    // Not by another preview, which would be the sixth request of this minute.
    expect(await notice()).toBe(false)
  })

  /** Whether the popup says that the last purge was not completed. */
  const notice = async () => {
    const { countAll, purgeFailed } = await import("@/lib/server/purge-stores")
    return purgeFailed((await countAll()).tally)
  }
  /** Confirmed, tried by the host, and not finished, all of it too long ago for another try. */
  async function failedLongAgo() {
    const p = await preview()
    await confirm(p, [...p.rows.keys()])
    const run = JSON.parse(own.read("purge-run.json"))
    fs.writeFileSync(file("purge-run.json"), JSON.stringify({ ...run, at: iso(Date.now() - 5 * 3600_000), failed: true }))
    expect(await host()).toMatchObject({ code: 1, said: expect.stringContaining("Confirm again") })
  }

  it("no longer tells of a failed purge once the log was read and has nothing left", async () => {
    await failedLongAgo()
    expect(await notice()).toBe(true)

    // As when the host failed after it had replaced the last file. There is nothing to confirm.
    const files = ["events.log", "events.log.1", "events.log.2.gz"]
    const before = files.map((f) => fs.readFileSync(file(f)))
    for (const f of files.slice(0, 2)) fs.writeFileSync(file(f), line(ATTACKER))
    fs.writeFileSync(file(files[2]), gzipSync(line(ATTACKER)))
    expect(await preview()).toMatchObject({ rows: [], failed: false })

    // Not when a file isn't finished, or there is none, or the log can't be read: nobody knows then.
    fs.writeFileSync(file(files[2]), before[2].subarray(0, -12))
    expect(await count()).toEqual(NONE)
    expect(await notice()).toBe(true)
    fs.utimesSync(file(files[2]), new Date(T0), new Date(T0))
    expect((await preview()).log.error).not.toBeNull()
    expect(await notice()).toBe(true)
    for (const f of files) fs.rmSync(file(f))
    expect(await notice()).toBe(true)

    // Only what is in the log counts: the rest was deleted by the dashboard itself.
    fs.writeFileSync(file(files[0]), line(ATTACKER))
    fs.writeFileSync(file("alert-history.json"), JSON.stringify(HISTORY))
    expect((await count()).alerts).toBeGreaterThan(0)
    expect(await notice()).toBe(false)
    fs.writeFileSync(file(files[0]), before[0])
    expect(await notice()).toBe(true)
  })

  it("no longer tells of a failed purge once the host has purged the whole list", async () => {
    await failedLongAgo()
    const all = ["--apply", "--all", "--writer-stopped"]
    // Not by a run that fails as well, or that only counts.
    const packed = fs.readFileSync(file("events.log.2.gz"))
    fs.writeFileSync(file("events.log.2.gz"), packed.subarray(0, -12))
    fs.utimesSync(file("events.log.2.gz"), new Date(T0), new Date(T0))
    expect(await host(all)).toMatchObject({ code: 1 })
    fs.writeFileSync(file("events.log.2.gz"), packed)
    expect(await host(["--all"])).toMatchObject({ code: 0 })
    expect(JSON.parse(own.read("purge-run.json"))).toMatchObject({ failed: true })

    expect(await host(all)).toMatchObject({ code: 0 })
    expect(JSON.parse(own.read("purge-run.json"))).toEqual({ at: expect.any(String), done: true })
    // Also when something listed comes in later.
    fs.appendFileSync(file("events.log"), line(LIVE[2]))
    expect((await count()).events).toBe(1)
    expect(await notice()).toBe(false)
  })

  it("keeps a confirmation that still waits when the host purges the whole list", async () => {
    const p = await preview()
    await confirm(p, [0])
    const before = own.read("purge-run.json")
    expect(await host(["--apply", "--all", "--writer-stopped"])).toMatchObject({ code: 0 })
    expect(own.read("purge-run.json")).toBe(before)
    // Nor does a damaged file make a purge fail that is done.
    fs.writeFileSync(file("purge-run.json"), "{")
    expect(await host(["--apply", "--all", "--writer-stopped"])).toMatchObject({ code: 0 })
    expect(own.read("purge-run.json")).toBe("{")
  })

  it("asks nothing of the host, and tells of no failure, where there is no local log", async () => {
    // As with Loki only: not even the directory is there.
    vi.stubEnv("GIDEON_LOG_FILE", file("gone/gideon.log"))
    const p = await preview()
    expect(p).toMatchObject({ failed: false, log: { read: 0, error: null } })
    const { status, body } = await confirm(p, [...p.rows.keys()])
    expect([status, body.log]).toEqual([200, "none"])
    expect(await count()).toEqual(NONE)
    expect(["trigger", "purge-run.json"].filter((f) => fs.existsSync(file(f)))).toEqual([])
    expect(await notice()).toBe(false)
    // The command fails there, for it can't tell this from a wrong path, and says what it can mean.
    const { code, said } = await host(["--apply", "--writer-stopped"])
    expect(code).toBe(1)
    expect(said).toMatch(/directory of the log doesn't exist/)
    expect(said).toMatch(/only in Loki.*expected/)
    expect(said).not.toMatch(/Applied/)
  })

  it("never deletes on its own: not by starting, counting, looking, or without a confirmation", async () => {
    const before = stored()
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout"] })
    try {
      await import("@/lib/server/purge-stores")
      await count()
      const p = await preview()
      await own.post("/api/purge", { action: "status" })
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
      expect((await confirm(p, undefined)).status).toBe(400)
      expect((await own.post("/api/purge", { action: "confirm", selected: [0] })).status).toBe(409)
      await count()
    } finally {
      vi.useRealTimers()
    }
    expect(stored()).toEqual(before)
  })

  it("only deletes from the route that confirms", () => {
    const users = (name: string) =>
      fs.readdirSync("src", { recursive: true, encoding: "utf8" })
        .filter((f) => /\.tsx?$/.test(f) && new RegExp(`\\b${name}\\(`).test(fs.readFileSync(path.join("src", f), "utf8")))
        .sort()
    expect(users("purgeConfirm")).toEqual(["app/api/purge/route.ts", "lib/server/purge.ts"])
    expect(users("purgeAll")).toEqual(["lib/server/purge-stores.ts", "lib/server/purge.ts"])
    expect(users("purgeNotebook")).toEqual(["lib/server/notebook/purge.ts", "lib/server/purge-stores.ts"])
    expect(users("confirmRun")).toEqual(["lib/purge/core.ts", "lib/server/purge-stores.ts"])
  })

  it("sends numbers only for the badge, and masked values for the popup", async () => {
    await count()
    await preview()
    const sent = own.sent.join("\n")
    for (const v of PRIVATE) expect(sent).not.toContain(v)
    expect(sent).not.toMatch(MARKER)
    expect(Object.values(await count()).every((n) => typeof n === "number")).toBe(true)
  })

  it("limits how often one client can count", async () => {
    const codes: number[] = []
    for (let i = 0; i < 31; i++) codes.push((await own.call("/api/purge/count")).status)
    expect(codes.slice(0, 30).every((c) => c === 200)).toBe(true)
    expect(codes[30]).toBe(429)
  })

  it("gives 0 when a list is damaged, for then nothing is purged either", async () => {
    fs.writeFileSync(file("owner-identifiers.json"), "{")
    expect(await count()).toEqual(NONE)
    expect((await own.post("/api/purge", { action: "preview" })).status).toBe(400)
  })
})

describe("addresses that are only masked", () => {
  const V4 = "192.0.2.10"
  /** Records of it in every store. */
  function seed(lists: object, purgeFile = `ips:\n  - ${LISTED}\n`) {
    fs.writeFileSync(file("owner-identifiers.json"), JSON.stringify({ version: 1, ...lists }))
    fs.writeFileSync(file("own.purge.yaml"), purgeFile)
    fs.writeFileSync(file("events.log"), [ATTACKER, ev({ DateTime: iso(T0), ID: "s-masked", SourceIp: V4, RemoteAddr: `${V4}:1`, Command: `\\x0a${V4} word_${V4}_80 10.2.0.192.in-addr.arpa` })].map(line).join(""))
    fs.writeFileSync(file("ir-notebook.json"), JSON.stringify({ ...NOTEBOOK, investigations: [], bookmarks: [{ ...item("session", "s-masked", { ip: V4 }), tags: [] }] }))
    fs.writeFileSync(file("alert-history.json"), JSON.stringify([alert("m1", "SourceIp", [{ key: V4, count: 1 }], { ruleName: `Traffic of ${V4}` })]))
  }

  it.each([
    ["on their own list", { maskOnlyIps: [V4, "192.0.2.0/24"] }],
    ["among the host names", { hostnames: [V4] }],
  ])("%s are never counted, shown or purged", async (_, lists) => {
    seed(lists)
    // LISTED and SHARED have records in the rotated logs.
    expect(await count()).toEqual({ ...NONE, total: 2, events: 2, sessions: 2 })
    const p = await preview()
    expect(p.rows).toHaveLength(2)
    expect(JSON.stringify(p)).not.toContain("***.***.***.10\"")
    expect(p.hostnames).toBe(false)
    const { said } = await host([])
    expect([...said.matchAll(/: (\d+) matching/g)].map((m) => Number(m[1]))).toEqual([0, 2])
    await confirm(p, [...p.rows.keys()])
    await host()
    await host(["--apply", "--all", "--writer-stopped"])
    expect(await count()).toEqual(NONE)
    expect(own.read("events.log")).toContain(V4)
    expect(own.read("ir-notebook.json")).toContain(V4)
    expect(own.read("alert-history.json")).toContain(`Traffic of ${V4}`)
  })

  it("alone make no purge available", async () => {
    vi.stubEnv("DASHBOARD_OWNER_DEFAULTS", "false")
    vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", "")
    seed({ maskOnlyIps: [V4], hostnames: [V4] })
    fs.rmSync(file("own.purge.yaml"))
    expect(await count()).toEqual(NONE)
    expect((await own.post<{ available: boolean }>("/api/purge", { action: "status" })).body.available).toBe(false)
  })

  it.each([
    ["the addresses", { ips: [V4], maskOnlyIps: [V4], hostnames: [V4] }, undefined],
    ["the purge file", { maskOnlyIps: [V4], hostnames: [V4] }, `ips:\n  - ${V4}\n`],
  ])("are still purged when they are on %s too", async (_, lists, purgeFile) => {
    seed(lists, purgeFile)
    // Its event, the alert group with the rule's name, and the bookmark.
    expect((await count())).toMatchObject({ alerts: 2, notebook: 1 })
    const p = await preview()
    await confirm(p, [...p.rows.keys()])
    await host()
    for (const f of ["events.log", "ir-notebook.json", "alert-history.json"]) expect(own.read(f)).not.toContain(V4)
  })
})

describe("the data directory", () => {
  // A new file in it can hold the operator's own data, so it has to be registered: with a store
  // that purges it, or with the reason why it stays.
  const registered = async () => {
    const { KEPT_FILES, purgedFiles } = await import("@/lib/server/purge-stores")
    return { kept: Object.keys(KEPT_FILES), purged: (await purgedFiles()).map((f) => path.basename(f)) }
  }

  it("has no file that the code names and the registry doesn't", async () => {
    const { kept, purged } = await registered()
    const users = fs.readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && /DASHBOARD_DATA_DIR|\b(?:d|inD)ataDir\(/.test(fs.readFileSync(path.join("src", f), "utf8")))
      .sort()
    // A new module that writes there is looked at by whoever adds it here.
    expect(users.filter((f) => !/^lib\/(?:docs|i18n)\//.test(f))).toEqual([
      "lib/purge/core.ts", "lib/server/alerts/store.ts", "lib/server/always-mask.ts", "lib/server/llm.ts", "lib/server/notebook/store.ts", "lib/server/opencti/store.ts", "lib/server/otx/store.ts",
      "lib/server/owner-check.ts", "lib/server/private-file.ts", "lib/server/purge-stores.ts", "lib/server/share/ledger.ts", "lib/server/share/opencti-ledger.ts",
    ])
    const named = users.flatMap((f) => [...fs.readFileSync(path.join("src", f), "utf8").matchAll(/"([\w-][\w.-]*\.(?:json|jsonl|ndjson|log|key|db|sqlite|txt|csv|ya?ml))"/g)].map((m) => m[1]))
    const config = ["gideon.yaml"] // gideon's, not in this directory
    expect([...new Set(named)].filter((n) => ![...kept, ...purged, ...config].includes(n))).toEqual([])
    expect(kept.filter((n) => purged.includes(n))).toEqual([])
    for (const n of kept) expect(named, n).toContain(n)
  })

  it("has no other file after everything that writes to it was used", async () => {
    // A directory of its own, without the log and the configuration.
    const data = file("data")
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, "ir-notebook.json"), `{"title":"${IP}`)
    vi.stubEnv("DASHBOARD_DATA_DIR", data)
    vi.stubEnv("GIDEON_PURGE_AUDIT", "")
    fs.writeFileSync(path.join(data, "own.purge.yaml"), `ips:\n  - ${IP}\n`)
    vi.stubEnv("GIDEON_PURGE_FILE", path.join(data, "own.purge.yaml"))
    vi.resetModules()
    const [alerts, llm, masks, notebook] = await Promise.all([import("@/lib/server/alerts/store"), import("@/lib/server/llm"), import("@/lib/server/always-mask"), import("@/lib/server/notebook/store")])
    await notebook.readNotebook() // sets the damaged one aside
    await notebook.changeNotebook((nb) => void nb.bookmarks.push({ ...item("session", "s-own", { ip: IP }), tags: [] }))
    const { changeWith } = await import("@/lib/server/notebook/ops")
    await changeWith({ op: "highlight", key: "session:s-own", field: "text", from: 0, to: 2, check: textCheck("s-own"), color: 0 })
    await alerts.writeAlertsConfig({ rules: [], channels: [] })
    await alerts.appendHistory(HISTORY[0] as never)
    await llm.saveLlm({ global: {} })
    masks.saveLists({ ips: [IP6], hostnames: [], usernames: [] })
    const [otx, counts] = await Promise.all([import("@/lib/server/otx/client"), import("@/lib/server/otx/counts")])
    otx.setKey("example-key")
    const entry = { at: Date.now(), count: 1, falsePositive: false, whitelisted: false, flagsKnown: true }
    fs.writeFileSync(path.join(data, "otx-counts.json"), JSON.stringify({ version: 1, ips: { [IP]: { ...entry, names: [] }, [B]: { ...entry, names: [`Seen with ${IP}`] } } }))
    counts.queueStatus() // reads it
    const share = { id: "s", service: "otx", pulse: null, name: `Seen with ${IP}`, public: false, tlp: "amber", at: 1, state: "unknown", items: [{ n: 0, type: "ip", value: IP, ref: null, state: "shared" }], purged: 0, pending: [] }
    fs.writeFileSync(path.join(data, "shared.json"), JSON.stringify({ version: 1, shares: [share] }))
    const [opencti, known] = await Promise.all([import("@/lib/server/opencti/client"), import("@/lib/server/opencti/known")])
    opencti.setServer("example-token", "https://opencti.example.com")
    fs.writeFileSync(path.join(data, "opencti-known.json"), JSON.stringify({ version: 1, values: { [IP]: { at: Date.now(), known: false, reports: null, indicators: null, score: null, id: null } } }))
    known.queueStatus()
    const p = await preview()
    expect((await confirm(p, [...p.rows.keys()])).status).toBe(200)

    const { kept, purged } = await registered()
    const there = fs.readdirSync(data)
    expect(there.filter((n) => ![...kept, ...purged, "own.purge.yaml"].includes(n))).toEqual([])
    expect(there.filter((n) => kept.includes(n)).sort()).toEqual([...kept].sort())
    expect(there.some((n) => n.startsWith("ir-notebook.damaged-"))).toBe(true)
    await host()
    for (const n of fs.readdirSync(data)) {
      if (n !== "own.purge.yaml") expect(fs.readFileSync(path.join(data, n), "utf8"), n).not.toContain(IP)
    }
  })
})

describe("the log as it grows", () => {
  const events = async () => (await count()).events

  it("counts what is appended, also a last line without its end", async () => {
    const mine = line(ev({ ID: "s-new", SourceIp: IP }))
    expect(await events()).toBe(7)
    fs.appendFileSync(file("events.log"), mine)
    expect(await events()).toBe(8)
    fs.appendFileSync(file("events.log"), mine.slice(0, 40))
    expect(await events()).toBe(8)
    fs.appendFileSync(file("events.log"), mine.slice(40, -1))
    expect(await events()).toBe(9)
    fs.appendFileSync(file("events.log"), "\n" + line(ATTACKER))
    expect(await events()).toBe(9)
  })

  it("counts right after a rotation and after a rewrite", async () => {
    expect(await events()).toBe(7)
    fs.renameSync(file("events.log"), file("events.log.3"))
    fs.writeFileSync(file("events.log"), line(ev({ ID: "s-new", SourceIp: IP })))
    expect(await events()).toBe(8)
    // In place, and longer than before.
    fs.writeFileSync(file("events.log"), Array.from({ length: 20 }, () => line(ATTACKER)).join(""))
    expect(await events()).toBe(7)
  })

  it("agrees with the command line tool", async () => {
    const { said } = await host([])
    const found = [...said.matchAll(/: (\d+) matching/g)].reduce((n, m) => n + Number(m[1]), 0)
    expect(found).toBe(await events())
  })
})

describe("the button", () => {
  async function show(load: () => Promise<ComponentType>) {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => own.call(String(url), init))
    const { SidebarProvider } = await import("@/components/ui/sidebar")
    const { TooltipProvider } = await import("@/components/ui/tooltip")
    const View = await load()
    return render(<TooltipProvider><SidebarProvider><View /></SidebarProvider></TooltipProvider>)
  }
  const badge = () => document.querySelector("[data-slot=sidebar-menu-badge]")
  const showButton = () => show(async () => (await import("@/components/purge-button")).PurgeButton)
  function expectClean() {
    const links = [...document.querySelectorAll("[href]")].map((a) => decodeURIComponent(a.getAttribute("href")!)).join("\n")
    const all = `${document.documentElement.outerHTML}\n${links}`
    for (const v of PRIVATE) expect(all).not.toContain(v)
    expect(all).not.toMatch(MARKER)
  }

  it("shows the total, and what it is made of in the tooltip", async () => {
    await showButton()
    await waitFor(() => expect(badge()?.textContent).toBe(String(ALL.total)), SLOW)
    const button = await screen.findByRole("button", { name: `Purge own test data (${ALL.total})` })
    await waitFor(() => expect(button).toHaveProperty("disabled", false), SLOW)
    fireEvent.focus(button)
    fireEvent.mouseEnter(button)
    fireEvent.mouseMove(button)
    await waitFor(() => expect(document.body.textContent).toContain("7 event(s) in 6 session(s)"), SLOW)
    expect(document.body.textContent).toContain("Not deleted: 1 captured file(s), which stay in gideon's quarantine")
    expect(document.body.textContent).toContain("5 alert record(s)")
    expect(document.body.textContent).toContain("7 IR Notebook record(s)")
    expectClean()
  })

  it("is without a number at 0, and when the purge is unavailable", async () => {
    const { PurgeMenuItem } = await import("@/components/purge-button")
    const item = (n: KindCounts & { total: number }, disabled: boolean) => show(async () => function Item() {
      return <PurgeMenuItem count={n} disabled={disabled} reason={null} onOpen={() => {}} />
    })
    await item(NONE, false)
    expect(screen.getByRole("button", { name: "Purge own test data" })).toBeTruthy()
    expect(badge()).toBeNull()
    cleanup()
    await item(ALL, true)
    expect(badge()).toBeNull()
    cleanup()
    await item(ALL, false)
    expect(badge()?.textContent).toBe(String(ALL.total))
  })

  it("lists what was found, follows the checkboxes, and purges the checked rows", async () => {
    await showButton()
    const button = await screen.findByRole("button", { name: `Purge own test data (${ALL.total})` }, SLOW)
    await waitFor(() => expect(button).toHaveProperty("disabled", false), SLOW)
    fireEvent.click(button)
    const dialog = await screen.findByRole("dialog")
    const boxes = await within(dialog).findAllByRole<HTMLInputElement>("checkbox", {}, SLOW)
    expect(within(dialog).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["", "Identifier", "Category", "Events", "Alert history", "IR Notebook", "Total (distinct)"])
    expect(boxes).toHaveLength(6)
    expect(boxes.every((b) => b.checked)).toBe(true)
    expect(dialog.textContent).toContain(`${ALL.total} record(s) will be deleted (6 of 6 identifiers selected)`)
    expect(dialog.textContent).toContain("Listed host names are masked but don't select records: attackers send them too.")
    const links = within(dialog).getAllByRole("link")
    expect(links).toHaveLength(6)
    for (const a of links) {
      const isIp = a.closest("tr")!.textContent!.includes("IP addresses")
      expect(a.getAttribute("href")).toMatch(isIp ? /^\/sessions\?ip=m%3A[\w-]{19,}&range=all$/ : /^\/events\?range=all&q=m%3A[\w-]{19,}$/)
      expect(a.getAttribute("target")).toBe("_blank")
      expect(a.getAttribute("rel")).toContain("noopener")
    }
    // The links find what the row is about: two addresses in the live log and one in the newest rotated one. No page reads older ones.
    const ips = links.map((a) => new URL(a.getAttribute("href")!, "http://localhost").searchParams.get("ip")).filter((ip) => ip !== null)
    const totals = await Promise.all(ips.map(async (ip) => (await own.get<{ total: number }>(`/api/threads?${new URLSearchParams({ range: "all", ip })}`)).total))
    expect(totals.sort()).toEqual([0, 0, 1, 1, 1])
    expectClean()

    fireEvent.click(within(dialog).getByRole("button", { name: "Select none" }))
    expect(dialog.textContent).toContain("0 record(s) will be deleted (0 of 6 identifiers selected)")
    expect(within(dialog).getByRole("button", { name: "Confirm delete" })).toHaveProperty("disabled", true)
    fireEvent.click(within(dialog).getByRole("button", { name: "Select all" }))
    expect(boxes.every((b) => b.checked)).toBe(true)
    const user = boxes.findIndex((b) => b.closest("tr")!.textContent!.includes("Username"))
    fireEvent.click(boxes[user])
    const n = Number(/^(\d+) record\(s\) will be deleted \(5 of 6/.exec(dialog.querySelector("[aria-live]")!.textContent!)![1])
    expect(n).toBeLessThan(ALL.total)

    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm delete" }))
    await waitFor(() => expect(dialog.textContent).toContain("Raw-log purge requested"), SLOW)
    expect(dialog.textContent).toContain("Not deleted: 1 captured file(s)")

    // Opened again before the host is done.
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Close" })[0])
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SLOW)
    fireEvent.click(screen.getByRole("button", { name: /^Purge own test data/ }))
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("still waiting for the host"), SLOW)
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm delete" })).toHaveProperty("disabled", true)

    await host()
    expect((await count()).total).toBe(ALL.total - n)
    expect(own.read("events.log")).toContain(USER)
    for (const v of [IP, IP6]) expect(onDisk()).not.toContain(v)
  })

  it("shows nothing of it on the pages after a purge", async () => {
    const p = await preview()
    await confirm(p, [...p.rows.keys()])
    await host()
    const { DrillProvider } = await import("@/components/drill/drill")
    const { default: Events } = await import("@/app/events/page")
    window.history.replaceState(null, "", "/events?range=all")
    await show(async () => function Page() {
      return <DrillProvider><Events /></DrillProvider>
    })
    await waitFor(() => expect(document.body.textContent).toContain(B), SLOW)
    expectClean()
    for (const v of ["***.91", "9c3e", "yops"]) expect(document.body.textContent).not.toContain(v)
  })
})
