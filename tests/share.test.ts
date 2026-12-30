import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SharePreview } from "@/lib/share"
import type { GideonEvent } from "@/lib/types"
import { json, KEY, LISTS, pub, pulses, SENSOR, until, type Reply } from "./otx-util"
import { CHOICE, DAY, dropped, hash, HOUR, ran, withShare, type WithShare } from "./share-util"
import { ev, http, iso } from "./thread-events"

// Sharing to OTX, against a stand-in on this machine. Most tests look at what it received.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

let on: WithShare
const logged: string[] = []
beforeEach(() => {
  logged.length = 0
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(" ")))
})
afterEach(async () => {
  vi.useRealTimers()
  await on?.close()
  vi.restoreAllMocks()
})

const inDays = (n: number) => iso(Date.now() + n * DAY).slice(0, 10)

describe("a share", () => {
  it("sends what the preview shows and nothing else, and is noted", async () => {
    on = await withShare()
    const p = await on.preview()
    expect(p).toMatchObject({ problems: [], key: "set", noLog: false, more: 0, left: {}, lookups: 0 })
    expect([...p.rows].sort((a, b) => a.value.localeCompare(b.value))).toEqual([
      { type: "ip", value: pub(1), until: inDays(30) }, { type: "ip", value: pub(2), until: inDays(30) }, { type: "sha256", value: hash("a") },
    ])
    expect(on.otx.seen).toEqual([]) // a preview shares nothing
    expect((await on.confirm(p)).body).toEqual({ result: "shared" })

    const changes = on.server.changes()
    expect(changes.map((r) => [r.method, r.url])).toEqual([["POST", "/api/v1/pulses/create"]])
    expect(changes[0].headers).toEqual({
      "x-otx-api-key": KEY, accept: "application/json", "user-agent": "node", "content-type": "application/json", "content-length": String(Buffer.byteLength(changes[0].body)), host: expect.any(String), connection: "close",
    })
    const [sent] = on.server.created()
    expect(sent).toEqual({
      name: CHOICE.name, public: false, TLP: "amber",
      description: "IP addresses that ran commands or left files on systems without permission, and SHA-256 hashes of such files.",
      indicators: p.rows.map((r) => (r.type === "ip"
        ? { indicator: r.value, type: "IPv4", description: "Source of hostile activity", expiration: `${inDays(30)}T00:00:00` }
        : { indicator: r.value, type: "FileHash-SHA256", description: "File left by a hostile source" })),
    })

    expect(fs.statSync(on.file("shared.json")).mode & 0o777).toBe(0o600)
    const [pulse] = on.server.all.values()
    expect(on.ledger()).toMatchObject([{ service: "otx", pulse: pulse.id, name: CHOICE.name, public: false, tlp: "amber", state: "shared", purged: 0, pending: [], items: pulse.indicators.map((i) => ({ value: i.indicator, ref: i.id, state: "shared" })) }])
    expect((await on.list()).pulses).toMatchObject([{ state: "shared", page: `https://otx.alienvault.com/pulse/${pulse.id}`, items: [{ state: "shared" }, { state: "shared" }, { state: "shared" }] }])
    expect(on.audit()).toEqual([{ at: expect.any(String), source: "ui", action: "share", stores: { ip: 2, sha256: 1 } }])

    // What is shared isn't offered again.
    expect(await on.preview()).toMatchObject({ rows: [], left: { shared: 3 } })
  })

  it("has only the rows that were chosen, and IPv6 under its own type", async () => {
    const v6 = "2001:db8:5::7"
    on = await withShare({ events: [ran(pub(1)), ran(v6), dropped(v6, hash("b"))], clear: [pub(1), v6] })
    const p = await on.preview()
    await on.confirm(p, { selected: [p.rows.findIndex((r) => r.value === v6)] })
    expect(on.server.created()[0].indicators).toEqual([{ indicator: v6, type: "IPv6", description: expect.any(String), expiration: expect.any(String) }])
    expect(on.values((await on.preview()).rows)).toEqual([pub(1), hash("b")].sort())
  })

  it("can be public with TLP white or green only", async () => {
    on = await withShare()
    const p = await on.preview()
    for (const tlp of ["amber", "red"]) expect((await on.confirm(p, { choice: { ...CHOICE, tlp, public: true } })).status).toBe(400)
    for (const choice of [{ ...CHOICE, tlp: "AMBER" }, { ...CHOICE, tlp: "clear" }, { ...CHOICE, public: "false" }, { name: CHOICE.name, tlp: "green" }, { ...CHOICE, name: 5 }, null]) expect((await on.confirm(p, { choice })).status).toBe(400)
    expect(on.otx.seen).toEqual([])
    expect((await on.confirm(p, { choice: { ...CHOICE, tlp: "green", public: true } })).status).toBe(200)
    expect(on.server.created()).toMatchObject([{ public: true, TLP: "green" }])
    // And not by another way in the server either.
    const items = [{ type: "ip" as const, value: pub(9) }]
    expect(await on.client.createPulse({ name: CHOICE.name, tlp: "red", public: true, items })).toBe("blocked")
    expect(on.server.created()).toHaveLength(1)
  })

  it("is never made without a confirmation", async () => {
    on = await withShare()
    for (const url of ["/api/threads?range=all", "/api/events?range=all&withStats=1", "/api/share", `/api/insights/ip?ip=${pub(1)}`]) await on.own.get(url)
    await on.preview()
    expect(on.server.changes()).toEqual([])
    // In the code, one click leads there.
    const files = (fs.readdirSync("src", { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
    const users = (what: RegExp) => files.filter((f) => what.test(fs.readFileSync(path.join("src", f), "utf8"))).sort()
    expect(users(/\bcreatePulse\b/)).toEqual(["lib/server/otx/client.ts", "lib/server/share/share.ts"])
    expect(users(/\bshareConfirm\b/)).toEqual(["app/api/share/route.ts", "lib/server/share/share.ts"])
  })
})

const SECRET_NAME = "node7.unlisted-lab.example"
type Case = [what: string, change: { env?: string; lists?: Partial<typeof LISTS>; purge?: string }]
const X = pub(50)
const purgeList = (key: string, value: string) => ({ purge: `ips:\n  - 203.0.113.190\n${key}:\n  - "${value}"\n` })
/** Every way in which the address X can be the operator's. */
const LISTED: Case[] = [
  ["in the environment", { env: X }],
  ["a range in the environment", { env: "203.0.113.48/29" }],
  ["an address", { lists: { ips: [X] } }],
  ["a range", { lists: { ips: ["203.0.113.48/29"] } }],
  ["mask-only", { lists: { maskOnlyIps: [SENSOR, X] } }],
  ["a mask-only range", { lists: { maskOnlyIps: [SENSOR, "203.0.113.48/29"] } }],
  ["an address under host names", { lists: { hostnames: [X] } }],
  ["a host name with the address in it", { lists: { hostnames: ["ip-203-0-113-50.example.net"] } }],
  ["a user name with the address in it", { lists: { usernames: ["user-203.0.113.50"] } }],
  ["a purged address", { purge: `ips:\n  - ${X}\n` }],
  ["a purged range", { purge: "ips:\n  - 203.0.113.48/29\n" }],
  ["a purge string", purgeList("strings", `from ${X} at night`)],
  ["a purged user agent", purgeList("userAgents", `probe/1.0 (${X})`)],
  ["a purged user name", purgeList("usernames", X)],
]
const H = hash("d")
const LISTED_HASHES: Case[] = [
  ["a purge string", purgeList("strings", H)],
  ["a purge string in capitals", purgeList("strings", H.toUpperCase())],
  ["a purge string with more", purgeList("strings", `sha256:${H}`)],
  ["the start of it", purgeList("strings", H.slice(0, 20))],
]

describe("a value of the operator", () => {
  const change = ({ env = pub(191), lists = {}, purge = "ips:\n  - 203.0.113.190\n" }: Case[1]) => {
    vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", env)
    on.saveLists(lists)
    fs.writeFileSync(on.file("own.purge.yaml"), purge)
  }

  it.each([["address", X, LISTED], ["hash", H, LISTED_HASHES]] as const)("never leaves: an %s that is listed in any way, before the preview or after it", async (_, value, cases) => {
    on = await withShare({ events: [ran(pub(1)), ran(X), dropped(pub(1), H), dropped(pub(1), hash("a"))], clear: [pub(1), X] })
    const { sharePreview, shareConfirm } = await import("@/lib/server/share/share")
    const { stixBundle } = await import("@/lib/server/share/stix")
    const all = (p: SharePreview) => p.rows.map((_, i) => i)
    for (const [what, list] of cases) {
      change({})
      on.cache({ [pub(1)]: on.entry(), [X]: on.entry() })
      const before = await sharePreview()
      expect(on.values(before.rows), what).toEqual([pub(1), X, H, hash("a")].sort())

      change(list)
      for (const to of ["otx", "stix"]) await expect(shareConfirm({ token: before.token, selected: all(before), choice: CHOICE, to }), what).rejects.toMatchObject({ problem: "file_changed" })
      const after = await sharePreview()
      expect(after.problems, what).toEqual([])
      expect(on.values(after.rows), what).not.toContain(value)
      expect(after.left.listed, what).toBeGreaterThan(0)
      const file = await shareConfirm({ token: after.token, selected: all(after), choice: CHOICE, to: "stix" })
      expect(JSON.stringify(file), what).not.toContain(value)
      expect(JSON.stringify(file), what).toContain(hash("a"))

      // The last check, for the case that all before it fail.
      const type = value === X ? ("ip" as const) : ("sha256" as const)
      expect(await on.client.createPulse({ ...CHOICE, tlp: "amber", items: [{ type, value: value === X ? pub(1) : hash("a") }, { type, value }] }), what).toBe("blocked")
      expect(stixBundle([{ type, value }], "amber", "2026-01-01", on.client.gate().pass), what).toBeNull()
      expect(on.server.changes(), what).toEqual([])
    }
    // The rest of the last preview can still be shared.
    const p = await on.preview()
    expect((await on.confirm(p)).status).toBe(200)
    expect(on.server.created()).toHaveLength(1)
    expect(on.server.received()).not.toContain(value)
  })

  it("never leaves: addresses that are not public, whatever they are written like", async () => {
    const bad = ["10.0.0.5", "172.16.3.4", "192.168.1.9", "100.64.1.1", "127.0.0.1", "169.254.169.254", "192.0.2.9", "198.51.100.9", "198.18.0.1", "224.0.0.1", "255.255.255.255", "0.0.0.0",
      "::1", "fe80::1", "fc00::1", "::ffff:10.0.0.5", "::ffff:a00:5", "2002:a00:5::1", "64:ff9b::a00:5", "2001:0:a00:5::1", "ff02::1", "010.0.0.5", "203.0.113.1/32", "example.com", "", "not an address"]
    on = await withShare({ events: [ran(pub(1)), ...bad.map((ip) => ran(ip)), ...bad.slice(0, 3).map((ip, i) => dropped(ip, hash(String(i))))], clear: [pub(1), ...bad] })
    const p = await on.preview()
    expect(on.values(p.rows)).toEqual([pub(1)])
    for (const value of bad) expect(await on.client.createPulse({ ...CHOICE, tlp: "amber", items: [{ type: "ip", value }] }), value).toBe("blocked")
    await on.confirm(p)
    expect(on.server.created()[0].indicators.map((i) => i.indicator)).toEqual([pub(1)])
    expect(on.otx.asked()).toEqual([])
  })

  it("never leaves with a file: one capture from a listed address is enough", async () => {
    on = await withShare({ events: [dropped(pub(1), hash("a")), dropped(pub(191), hash("a")), dropped(pub(1), hash("b")), dropped(pub(1), hash("b"), { Source: "operator_upload" }), dropped(pub(1), hash("e"))] })
    const p = await on.preview()
    expect(on.values(p.rows)).toEqual([pub(1), hash("e")].sort())
    expect(p.left).toEqual({ listed: 3 })
  })

  it("never leaves when only its other traffic is the operator's", async () => {
    // The purge list has a user name, and this address used it once.
    on = await withShare({ events: [ran(pub(1)), ran(pub(2)), ev({ DateTime: iso(Date.now() - 4 * DAY), SourceIp: pub(2), User: "caseyops", ID: "s-9" })], purge: "usernames:\n  - caseyops\n" })
    const p = await on.preview()
    expect(on.values(p.rows)).toEqual([pub(1)])
    expect(p.left).toEqual({ listed: 1 })
  })

  it("never leaves when the browser names it, by a mask or as it is", async () => {
    on = await withShare({ lists: { ips: [X], hostnames: [SECRET_NAME] }, events: [ran(pub(1)), ran(X)] })
    const { maskOut } = await import("@/lib/server/always-mask")
    const mask = maskOut(X)
    expect(mask).not.toBe(X)
    const p = await on.preview()
    for (const v of [mask, X, maskOut(SECRET_NAME), SECRET_NAME]) {
      expect((await on.confirm(p, { choice: { ...CHOICE, name: `Seen from ${v}` } })).status, v).toBe(400)
      expect((await on.confirm(p, { choice: { ...CHOICE, name: v } })).status, v).toBe(400)
      expect((await on.confirm(p, { selected: [v] })).status, v).toBe(400)
      expect((await on.confirm(p, { selected: [{ type: "ip", value: v }] })).status, v).toBe(400)
      expect((await on.confirm(p, { token: v })).status, v).toBe(409)
      await on.close()
      on = await withShare({ lists: { ips: [X], hostnames: [SECRET_NAME] }, events: [ran(pub(1)), ran(X)] })
      Object.assign(p, await on.preview())
      for (const action of ["remove", "retry", "check", "forget"]) expect((await on.post({ action, id: v, n: v })).status, v).toBe(404)
      expect(on.otx.seen, v).toEqual([])
    }
    // More than was asked for is of no effect.
    expect((await on.confirm(p, { rows: [{ type: "ip", value: X }], items: [mask], value: X })).status).toBe(200)
    expect(on.server.created()[0].indicators.map((i) => i.indicator)).toEqual([pub(1)])
    expect(on.server.received()).not.toContain(X)
  })
})

describe("the name", () => {
  it("is refused when it is more than plain words, and can then be corrected", async () => {
    on = await withShare({ lists: { ips: [X], hostnames: [SECRET_NAME], usernames: ["caseyops", "mar\u3164lab-nine"] }, purge: "ips:\n  - 203.0.113.190\nstrings:\n  - night train\n" })
    const { sharePreview, shareConfirm } = await import("@/lib/server/share/share")
    const p = await sharePreview()
    const bad = [
      "", "four", "x".repeat(65), " padded name", "padded name ", `From ${X}`, "From 203-0-113-50", "From 203[.]0[.]113[.]50", `From ${pub(77)}`, "From ２０３.０.１１３.５０", "Seen by 2001:db8::1", `File ${hash("f")}`, `File ${"f".repeat(32)}`,
      `At ${SECRET_NAME}`, "By caseyops", "By CASEYOPS again", "The night train", "Seen by ***.***.***.50", "Seen by …yops", "Key ••••", "line\nbreak", "bell \u0007 name", "right \u202e left", "zero\u200bwidth", `Key ${KEY}`,
      // With characters that don't show, or marks, in it or in what is listed.
      "x\u3164case\u00adyops", "x\u3164caseyops", "By case\uffa0yops", "By case\u0335yops", "By cas\u0301eyops", "The\u0085night train", "blank\u3164filler", "soft\u00adhyphen", "a stro\u0335ke", "At marlab-nine", "At mar lab-nine",
      // With something else between the letters or numbers, or in another base.
      "From 203 0 113 50", "From 203,0,113,50", "From 203/0/113/50", "From 0313.0.0161.062", "From 0xcb.0x0.0x71.0x32", "From cb 00 71 32", "From 203, 0, 113, 50",
      "At node7-unlisted-lab-example", "At node7 unlisted lab example", "By c a s e y o p s", "By c.a.s.e.y.o.p.s", "By 63617365796f7073", "By 63 61 73 65 79 6f 70 73", "By 0x63 0x61 0x73 0x65 0x79 0x6f 0x70 0x73", "The night-train", "nighttrain bots",
      `Key ${KEY.slice(0, 12)}`, `Key ${KEY.slice(-9)}`, `Key ${KEY.slice(4, 16).toUpperCase()}`, "Key e x a m p l e k e y",
    ]
    for (const name of ["Caf\u00e9 bots", "\u591c\u95f4\u626b\u63cf\u5668", "Hostile activity, week 12 of 2026", "SSH bots and miners 2026-12", "Example lab: brute force"]) expect(on.client.gate().passName(name), name).toBe(true)
    for (const name of bad) await expect(shareConfirm({ token: p.token, selected: [0], choice: { ...CHOICE, name }, to: "otx" }), JSON.stringify(name)).rejects.toMatchObject({ problem: "name" })
    expect(on.otx.seen).toEqual([])
    expect(await shareConfirm({ token: p.token, selected: [0], choice: { ...CHOICE, name: "SSH bots, week 12" }, to: "otx" })).toEqual({ result: "shared" })
    expect(on.server.created()[0].name).toBe("SSH bots, week 12")
    // Nor by the last step alone.
    for (const name of bad) expect(await on.client.createPulse({ name, tlp: "amber", public: false, items: [{ type: "ip", value: pub(9) }] }), JSON.stringify(name)).toBe("blocked")
    expect(on.server.created()).toHaveLength(1)
  })
})

describe("lists that are not in order", () => {
  const file = "owner-identifiers.json"
  it.each<[string, (o: WithShare) => void, string]>([
    ["damaged", (o) => fs.writeFileSync(o.file(file), "{"), "file_bad"],
    ["too large", (o) => fs.writeFileSync(o.file(file), JSON.stringify({ ...LISTS, usernames: ["x".repeat(3 * 1024 * 1024)] })), "file_bad"],
    ["gone", (o) => fs.rmSync(o.file(file)), "file_missing"],
    ["without the sensor's address", (o) => o.saveLists({ maskOnlyIps: [] }), "sensor_unlisted"],
    ["empty", (o) => {
      o.saveLists({ maskOnlyIps: [] })
      vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", "")
      fs.writeFileSync(o.file("own.purge.yaml"), "")
    }, "sensor_unlisted"],
    ["a damaged purge file", (o) => fs.writeFileSync(o.file("own.purge.yaml"), "ips: [oops"), "purge_bad"],
    ["a purge file that is gone", (o) => fs.rmSync(o.file("own.purge.yaml")), "purge_missing"],
    ["the setting that is gone", () => vi.stubEnv("DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED", ""), "sensor_unconfirmed"],
    ["a setting that is nearly right", () => vi.stubEnv("DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED", "TRUE"), "sensor_unconfirmed"],
  ])("%s: nothing is offered, sent or given as a file", async (_, spoil, problem) => {
    on = await withShare()
    const before = await on.preview()
    spoil(on)
    for (const to of ["otx", "stix"]) {
      const r = await on.confirm(before, { to })
      expect(r.status).toBe(409)
      expect(r.body).toEqual({ error: expect.any(String) })
    }
    const p = await on.preview()
    expect(p.problems).toContain(problem)
    expect(p).toMatchObject({ rows: [], token: "", left: {} })
    expect((await on.confirm(p, { selected: [0] })).status).toBe(409)
    expect(await on.client.createPulse({ ...CHOICE, tlp: "amber", items: [{ type: "ip", value: pub(1) }] })).not.toHaveProperty("id")
    expect(on.otx.seen).toEqual([])
    expect(fs.existsSync(on.file("shared.json"))).toBe(false)
  })
})

describe("the token", () => {
  it("counts once, also for two clicks at the same time", async () => {
    on = await withShare()
    const p = await on.preview()
    const both = await Promise.all([on.confirm(p), on.confirm(p)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await on.confirm(p)).body.error).toMatch(/already confirmed/)
    expect(on.server.created()).toHaveLength(1)
    expect(on.ledger()).toHaveLength(1)
  })

  it("does not let two tabs share the same thing twice", async () => {
    on = await withShare()
    const [a, b] = [await on.preview(), await on.preview()]
    expect((await Promise.all([on.confirm(a), on.confirm(b)])).map((r) => r.status)).toEqual([200, 409])
    expect(on.server.created()).toHaveLength(1)
  })

  it("expires after five minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    on = await withShare()
    const p = await on.preview()
    expect(p.expiresAt - Date.now()).toBe(5 * 60_000)
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1)
    const r = await on.confirm(p)
    expect([r.status, r.body.error]).toEqual([409, expect.stringMatching(/expired/)])
    expect(on.otx.seen).toEqual([])
  })

  it("is for its own preview only, and can't be made up", async () => {
    on = await withShare({ clearHashes: [hash("a"), hash("9")] })
    const a = await on.preview()
    fs.appendFileSync(on.file("events.log"), JSON.stringify({ msg: "New Event", event: dropped(pub(2), hash("9")) }) + "\n")
    const b = await on.preview()
    expect(b.rows.length).toBe(a.rows.length + 1)
    expect((await on.confirm(a, { selected: [b.rows.length - 1] })).status).toBe(400) // a row that it didn't have
    const parts = a.token.split(".")
    const { shareConfirm } = await import("@/lib/server/share/share") // the route has a limit
    const refused = (more: object) => expect(shareConfirm({ token: b.token, selected: [0], choice: CHOICE, to: "otx", ...more }), JSON.stringify(more)).rejects
    for (const token of [undefined, "", 5, "x.y.z", `${parts[0]}x.${parts.slice(1).join(".")}`, a.token.slice(0, -3) + "abc", b.token.split(".").map((s, i) => (i ? s : parts[0])).join(".")]) {
      await refused({ token }).toMatchObject({ problem: expect.stringMatching(/^(?:invalid|file_changed)$/) })
    }
    for (const selected of [[], [-1], [0.5], ["0"], [0, 0], "all", null, [99]]) await refused({ selected }).toMatchObject({ problem: "choice" })
    for (const to of ["OTX", undefined, "opencti"]) await refused({ to }).toMatchObject({ problem: "choice" })
    expect(on.otx.seen).toEqual([])
    expect((await on.confirm(b)).status).toBe(200)
  })

  it("is of no use when something speaks against a row by now", async () => {
    on = await withShare()
    const cases: [string, () => void][] = [
      ["flagged", () => on.cache({ [pub(1)]: on.entry({ falsePositive: true }), [pub(2)]: on.entry() })],
      ["no answer that is new enough", () => on.cache({ [pub(1)]: on.entry({ at: Date.now() - 25 * HOUR }), [pub(2)]: on.entry() })],
      ["a scanner", () => fs.appendFileSync(on.file("events.log"), JSON.stringify({ msg: "New Event", event: enriched(pub(1), { ReverseDNS: ["x.shodan.io"] }) }) + "\n")],
    ]
    for (const [what, happens] of cases) {
      on.cache({ [pub(1)]: on.entry(), [pub(2)]: on.entry() })
      const p = await on.preview()
      expect(on.values(p.rows), what).toContain(pub(1))
      happens()
      const r = await on.confirm(p)
      expect([r.status, r.body.error], what).toEqual([409, expect.stringMatching(/can't be shared any more/)])
    }
    expect(on.server.changes()).toEqual([])
  })
})

const enriched = (ip: string, Enrichment: object) => ev({ DateTime: iso(Date.now() - 3 * DAY), SourceIp: ip, Msg: "IP enrichment", Status: "Stateless", Enrichment } as Partial<GideonEvent>)

describe("what is offered", () => {
  const offer = async (events: GideonEvent[], options: Parameters<typeof withShare>[0] = {}) => {
    on = await withShare({ events, clear: Array.from({ length: 60 }, (_, i) => pub(i)), ...options })
    const p = await on.preview()
    return { values: on.values(p.rows), left: p.left, p }
  }

  it("needs a command or a file, and not a visit, a login or an opinion", async () => {
    const at = iso(Date.now() - 3 * DAY)
    const { values, left } = await offer([
      ev({ DateTime: at, SourceIp: pub(10), Status: "Start", Msg: "New SSH Login Attempt", User: "root", Password: "root" }),
      ev({ DateTime: at, SourceIp: pub(11), Protocol: "TCP", Status: "Start", Msg: "New TCP attempt" }),
      http({ DateTime: at, SourceIp: pub(12), RequestURI: "/?cmd=id", Body: "id; uname -a" }),
      dropped(pub(13), hash("1"), { Source: "http_body" }),
      ran(pub(14), { Command: "   " }),
      ran(pub(15), { Msg: "Session analysis", Analysis: { Status: "ok", Risk: "high", IOCs: [pub(16), hash("2")] } } as Partial<GideonEvent>),
      enriched(pub(17), { Reputation: [{ Source: "AbuseIPDB", Score: 100, Categories: ["malicious"] }] }),
      ran(pub(18), { Msg: "Canary triggered" }),
      ran(pub(20)),
      dropped(pub(21), hash("3")),
      dropped(pub(22), hash("4"), { Source: "inline_payload" }),
    ])
    expect(values).toEqual([pub(20), pub(21), pub(22), hash("3"), hash("4")].sort())
    expect(left).toEqual({})
  })

  it("counts from the first evidence, and only what is new enough", async () => {
    const { values, left } = await offer([
      ran(pub(10), {}, 47 * HOUR), dropped(pub(10), hash("1"), {}, 47 * HOUR),
      ran(pub(11), {}, 49 * HOUR), ran(pub(11), {}, HOUR),
      ev({ DateTime: iso(Date.now() - 9 * DAY), SourceIp: pub(12), Status: "Start", User: "root" }), ran(pub(12), {}, HOUR), // the login doesn't count
      ran(pub(13), {}, 31 * DAY),
      ran(pub(14), {}, 90 * DAY), ran(pub(14), {}, 5 * DAY),
    ])
    expect(values).toEqual([pub(11), pub(14)])
    expect(left).toEqual({ recent: 3, old: 1 })
  })

  it("doesn't go by times that can't be right", async () => {
    const at = (ip: string, time: string) => ran(ip, { DateTime: time })
    const { values, left } = await offer([
      ran(pub(10), {}, HOUR), at(pub(10), "1970-01-01T00:00:03Z"), at(pub(10), "2001-01-01T00:00:00Z"),
      dropped(pub(11), hash("1"), {}, HOUR), dropped(pub(11), hash("1"), {}, 20_000 * DAY),
      ran(pub(12), {}, 40 * DAY), ran(pub(12), {}, -5 * DAY), // in five days
      dropped(pub(13), hash("2"), {}, 20_000 * DAY),
      ran(pub(14)), at(pub(14), "1970-01-01T00:00:03Z"),
    ])
    expect(values).toEqual([pub(14)])
    expect(left).toEqual({ recent: 3, old: 2 })
  })

  it("isn't a file from more addresses than the record keeps, and that with all of them", async () => {
    const from = (n: number, sha: string) => Array.from({ length: n }, (_, i) => dropped(pub(i + 1), sha))
    const { p, left } = await offer([...from(101, hash("1")), ...from(100, hash("2"))])
    expect(p.rows.filter((r) => r.type === "sha256")).toEqual([{ type: "sha256", value: hash("2") }])
    expect(left).toMatchObject({ common: 1 })
    await on.confirm(p, { selected: p.rows.flatMap((r, i) => (r.type === "sha256" ? [i] : [])) })
    expect(on.ledger()[0].items[0].from).toHaveLength(100)
  })

  it("isn't an address that only sent a file with a form", async () => {
    const { values } = await offer([dropped(pub(1), hash("1"), { Source: "http_upload" }), dropped(pub(2), hash("2"), { Source: "sftp_upload" })])
    expect(values).toEqual([pub(2), hash("1"), hash("2")].sort())
  })

  it("leaves out known scanners, and what only they left", async () => {
    const greynoise = (Categories: string[], Source = "GreyNoise") => ({ Reputation: [{ Source, Score: 0, Categories }] })
    const { values, left } = await offer([
      ...[10, 11, 12, 13, 14, 15, 16].map((n) => ran(pub(n))),
      enriched(pub(10), { ReverseDNS: ["census12.shodan.io."] }), enriched(pub(11), { ReverseDNS: ["Scan-07.Shadowserver.org"] }),
      enriched(pub(12), greynoise(["benign"])), enriched(pub(13), greynoise(["common-business"])),
      enriched(pub(14), { ReverseDNS: ["shodan.io.example.com", "notshodan.io"] }), enriched(pub(15), greynoise(["malicious"])), enriched(pub(16), greynoise(["benign"], "Other")),
      dropped(pub(10), hash("1")), dropped(pub(10), hash("2")), dropped(pub(14), hash("2")),
    ])
    expect(values).toEqual([pub(14), pub(15), pub(16), hash("2")].sort())
    expect(left).toEqual({ scanner: 5 })
  })

  it("knows the scanners' networks without gideon's help, each with its source", async () => {
    const { isScanner, SCANNERS } = await import("@/lib/server/share/scanners")
    for (const s of SCANNERS) {
      expect(s.source, s.name).toMatch(/^https:\/\//)
      expect((s.domains ?? []).length + (s.ranges ?? []).length, s.name).toBeGreaterThan(0)
      for (const r of s.ranges ?? []) expect(isScanner(r.split("/")[0], null), r).toBe(true)
    }
    for (const ip of [pub(1), "2001:db8::1"]) expect(isScanner(ip, null)).toBe(false)
  })

  it("leaves out files that aren't complete", async () => {
    const { values, left } = await offer([
      dropped(pub(1), hash("1"), { Truncated: true }), dropped(pub(1), hash("2"), { Size: 0 }), dropped(pub(1), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", { Size: undefined }),
      dropped(pub(1), "abc"), dropped(pub(1), hash("A")),
    ])
    expect(values).toEqual([pub(1), hash("a")].sort())
    expect(left).toEqual({ incomplete: 3, listed: 1 })
  })

  it("needs a valid answer of OTX from the last day that has nothing against it", async () => {
    on = await withShare({ events: [1, 2, 3, 4, 5, 6, 7].map((n) => ran(pub(n))) })
    on.cache({
      [pub(1)]: on.entry(), [pub(2)]: on.entry({ falsePositive: true }), [pub(3)]: on.entry({ whitelisted: true }), [pub(4)]: on.entry({ flagsKnown: false }),
      [pub(5)]: on.entry({ count: null, at: Date.now() - HOUR / 2 }), [pub(6)]: on.entry({ at: Date.now() - 25 * HOUR }),
    })
    const p = await on.preview()
    expect(on.values(p.rows)).toEqual([pub(1)])
    expect(p.left).toEqual({ flagged: 2, unchecked: 4 })
    // Those whose answer is too old, and the one without any, are looked up; pages do so as well.
    expect(p.lookups).toBe(2)
    await until(() => on.otx.asked().length > 0, "a lookup")
    expect([pub(6), pub(7)]).toContain(on.otx.asked()[0])
  })

  it("needs that for a hash too, which is looked up only when nothing else is against it", async () => {
    const files = ["1", "2", "3", "4"].map((c) => dropped(pub(1), hash(c)))
    on = await withShare({
      events: [...files, dropped(pub(1), hash("5"), {}, HOUR), dropped(pub(1), hash("6"), { Truncated: true }), dropped(pub(1), hash("b")), dropped(pub(50), hash("7"))], clearHashes: [],
      lists: { ips: [pub(50)] }, purge: `strings:\n  - ${hash("B")}\n`,
    })
    on.cache({ [pub(1)]: on.entry(), [hash("1")]: on.entry(), [hash("2")]: on.entry({ falsePositive: true }), [hash("3")]: on.entry({ whitelisted: true }) })
    const p = await on.preview()
    expect(on.values(p.rows)).toEqual([pub(1), hash("1")].sort())
    expect(p).toMatchObject({ left: { flagged: 2, unchecked: 1, recent: 1, incomplete: 1, listed: 3 }, lookups: 1 })
    await until(() => on.otx.seen.length > 0, "a lookup")
    expect(on.otx.seen.map((r) => r.url)).toEqual([`/api/v1/indicators/file/${hash("4")}/general`])
    await until(async () => (await on.counts.checkedFlags([hash("4")], false)).flags.get(hash("4")) === "clear", "the answer")
    expect(on.values((await on.preview()).rows)).toContain(hash("4"))
  })

  it.each<[string, Reply]>([
    ["no lists of flags", json({ pulse_info: { count: 0, pulses: [] } })], ["no count", json(pulses(0, [], { pulse_info: {} }))], ["no such file", json({}, 404)], ["a web page", json("<html>")], ["another shape", json([])],
  ])("isn't a hash when OTX's answer about it has %s", async (_, answer) => {
    on = await withShare({ events: [dropped(pub(1), hash("4"))], clearHashes: [] })
    on.server.first = (req) => (req.url!.includes("/file/") ? answer : null)
    await on.preview()
    await until(async () => on.otx.seen.length > 0 && (await on.counts.checkedFlags([hash("4")], false)).waiting === 0, "the answer")
    expect(await on.preview()).toMatchObject({ rows: [{ value: pub(1) }], left: { unchecked: 1 } })
  })

  it("is nothing of the demo", async () => {
    on = await withShare({ env: { GIDEON_DEMO: "true", GIDEON_LOG_FILE: "/nonexistent/events.log" } })
    expect(await on.preview()).toMatchObject({ noLog: true, rows: [] })
    expect(on.otx.seen).toEqual([])
  })
})

describe("the STIX file", () => {
  it("has the chosen rows as a bundle, with days for times, and sends nothing", async () => {
    on = await withShare()
    const p = await on.preview()
    const { status, body } = await on.confirm(p, { to: "stix" })
    expect(status).toBe(200)
    const [marking, ...indicators] = body.bundle!.objects
    const id = (type: string) => expect.stringMatching(new RegExp(`^${type}--[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`))
    expect(body.bundle).toMatchObject({ type: "bundle", id: id("bundle") })
    expect(marking).toMatchObject({ type: "marking-definition", spec_version: "2.1", id: "marking-definition--f88d31f6-486f-44da-b317-01333bde0b82", definition_type: "tlp", definition: { tlp: "amber" } })
    const midnight = (d: string) => `${d}T00:00:00.000Z`
    expect(indicators).toEqual(p.rows.map((r) => ({
      type: "indicator", spec_version: "2.1", id: id("indicator"), created: midnight(inDays(0)), modified: midnight(inDays(0)), name: expect.any(String), description: expect.any(String), indicator_types: ["malicious-activity"],
      pattern: r.type === "ip" ? `[ipv4-addr:value = '${r.value}']` : `[file:hashes.'SHA-256' = '${r.value}']`, pattern_type: "stix", valid_from: midnight(inDays(0)), ...(r.type === "ip" && { valid_until: midnight(inDays(30)) }),
      object_marking_refs: [marking.id],
    })))
    expect(new Set(indicators.map((i) => i.id)).size).toBe(indicators.length)
    const text = JSON.stringify(body)
    for (const secret of [KEY, "example-user", "gideon", "SSH", "decoy", "uname", "root"]) expect(text).not.toContain(secret)
    expect(on.otx.seen).toEqual([])
    expect(fs.existsSync(on.file("shared.json"))).toBe(false)
    expect(on.audit()).toMatchObject([{ action: "stix", stores: { ip: 2, sha256: 1 } }])
    // Its token is used up too.
    expect((await on.confirm(p)).status).toBe(409)
  })

  it.each([["a user name that is the marking", { usernames: ["amber"] }], ["a word of the description", { usernames: ["systems"] }], ["a host name that is a type", { hostnames: ["indicator"] }]])(
    "isn't made when masking would change it: %s", async (_, lists) => {
      on = await withShare({ lists })
      const r = await on.confirm(await on.preview(), { to: "stix" })
      expect(r).toEqual({ status: 409, body: { error: expect.stringMatching(/^(没有生成文件|No file was made)/) } })
      expect(on.audit()).toEqual([])
    })

  it("has nothing without a key, for nothing can be checked", async () => {
    on = await withShare({ key: null })
    const p = await on.preview()
    expect(p).toMatchObject({ key: "none", rows: [], left: { unchecked: 3 }, lookups: 0 })
    for (const to of ["otx", "stix"]) expect((await on.confirm(p, { selected: [0], to })).status).toBeGreaterThanOrEqual(400)
    expect(on.otx.seen).toEqual([])
  })
})

describe("a pulse that OTX made with another visibility or marking", () => {
  it.each<[string, object]>([["public", { public: true }], ["without a visibility", { public: undefined }], ["a number for it", { public: 0 }], ["another marking", { TLP: "white" }], ["no marking", { TLP: "" }]])(
    "is removed again at once: %s", async (_, more) => {
      on = await withShare()
      on.server.first = (req, body) => {
        if (req.url !== "/api/v1/pulses/create") return null
        const { id, name, public: open, TLP } = on.server.create(body)
        return json({ id, name, public: open, TLP, ...more }, 201)
      }
      const r = await on.share()
      expect(r).toEqual({ status: 502, body: { error: expect.stringMatching(/removed again/) } })
      expect(on.server.all.size).toBe(0)
      expect(on.ledger()).toEqual([])
      expect(on.audit().map((a) => a.action)).toEqual(["share", "unshare"])
      on.server.first = null
      expect((await on.share()).body).toEqual({ result: "shared" })
    })

  it("stays marked for removal when that fails", async () => {
    on = await withShare()
    on.server.first = (req, body) => {
      if (req.url!.endsWith("/delete")) return json({}, 500)
      return req.url === "/api/v1/pulses/create" ? json({ ...on.server.create(body), public: true }, 201) : null
    }
    expect(await on.share()).toEqual({ status: 502, body: { error: expect.stringMatching(/hasn't removed it yet/) } })
    const [{ id, state }] = (await on.list()).pulses
    expect(state).toBe("removing")
    on.server.first = null
    expect((await on.post({ action: "retry", id })).body).toEqual({ outcome: "done" })
    expect(on.server.all.size).toBe(0)
  })
})

it("keeps the key and OTX's own words out of answers, files and logs", async () => {
  on = await withShare()
  const words = "Words that only OTX says"
  for (const [answer, status] of [[json({ detail: words, key: KEY }, 400), 502], [json(`<b>${words}</b>`, 500), 200], [json({ detail: words }, 429), 502], [json({ detail: words }, 401), 502]] as const) {
    on.server.first = (req) => (req.url === "/api/v1/pulses/create" ? answer : null)
    const r = await on.confirm(await on.preview())
    expect(r.status).toBe(status)
    for (const { id } of (await on.list()).pulses) await on.post({ action: "forget", id })
  }
  await on.list()
  const files = (fs.readdirSync(on.own.dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile() && f.name !== "otx.key").map((f) => fs.readFileSync(path.join(f.parentPath, f.name), "utf8"))
  for (const text of [...on.own.sent, ...files, ...logged]) {
    expect(text).not.toContain(KEY)
    expect(text).not.toContain(words)
  }
  for (const line of logged) expect(line).not.toMatch(/203\.0\.113|aaaa/)
})
