import fs from "node:fs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SHARE_TEXT, type SharePreview } from "@/lib/share"
import { MARKER } from "./always-mask-fixture"
import { AMBER, id, OTHER, refusal, RIGHTS, SERVER, TOKEN, US, type FakeIndicator } from "./opencti-util"
import { json, pub, type Reply } from "./otx-util"
import { NONE, withBoth, type WithBoth } from "./share-opencti-util"
import { DAY, dropped, H, hash, HOUR, LISTED, LISTED_HASHES, listIt, ran, X, type Listed } from "./share-util"
import { iso } from "./thread-events"

// Sharing to OpenCTI, against a stand-in on this machine. Most tests look at what it received.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

let on: WithBoth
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

const down: Reply = (req) => void req.socket.destroy()
const inDays = (n: number) => `${iso(Date.now() + n * DAY).slice(0, 10)}T00:00:00.000Z`
const CHANGES = ["Share", "Expire", "Remove", "Empty"]
const changes = () => on.cti.names().filter((n) => CHANGES.includes(n))
const states = () => Object.fromEntries(on.record().flatMap((s) => s.items).map((i) => [i.value, i.state]))

describe("a share", () => {
  it("creates one indicator for each, with a marking and a date, and sends nothing else", async () => {
    on = await withBoth()
    const p = await on.preview()
    expect(p).toMatchObject({ problems: [], checkedBy: "otx", opencti: { state: "ready", canDelete: true } })
    expect(p.rows.map((r) => r.to)).toEqual(p.rows.map(() => ["otx", "opencti"]))
    expect(on.seen).toEqual([]) // a preview shares nothing
    expect((await on.confirm(p, { to: "opencti" })).body).toEqual({ opencti: { ...NONE, shared: 3 } })

    // Asked first whether it is there; then created, and for an address the date is set again and read.
    expect(on.cti.names()).toEqual(["Rights", ...p.rows.flatMap((r) => ["Existing", "Share", ...(r.type === "ip" ? ["Expire", "One"] : [])])])
    const inputs = on.cti.asked().flatMap((a) => (a.query.includes("mutation Share") ? [a.variables.input] : []))
    expect(inputs).toEqual(p.rows.map((r) => ({
      pattern_type: "stix", name: r.value, createObservables: false, valid_from: inDays(0), objectMarking: [AMBER],
      ...(r.type === "ip"
        ? { pattern: `[ipv4-addr:value = '${r.value}']`, description: SHARE_TEXT.ip, x_opencti_main_observable_type: "IPv4-Addr", valid_until: inDays(30) }
        : { pattern: `[file:hashes.'SHA-256' = '${r.value}']`, description: SHARE_TEXT.sha256, x_opencti_main_observable_type: "StixFile" }),
    })))
    // Only what creates something has the header that has OpenCTI refuse a marking it doesn't know.
    expect(on.seen.map((r) => r.headers["opencti-retry-number"])).toEqual(on.cti.names().map((n) => (n === "Share" ? "1" : undefined)))
    expect(on.otx.seen).toEqual([])
    // Nothing of the session, the decoy, the file or the pulse, and no exact time.
    expect(on.cti.received()).not.toMatch(/uname|root|"s-|scp_upload|text\/plain|cccc|Hostile activity indicators|T\d\d:(?!00:00\.000Z)/)
    expect(on.cti.received()).not.toMatch(MARKER)

    expect(fs.statSync(on.file("shared-opencti.json")).mode & 0o777).toBe(0o600)
    expect(on.record()).toMatchObject([{ purged: 0, pending: [], lost: [], items: p.rows.map((r) => ({ type: r.type, value: r.value, ref: on.cti.find(r.value).id, state: "shared", ...(r.type === "ip" && { until: inDays(30) }) })) }])
    expect(fs.existsSync(on.file("shared.json"))).toBe(false)
    expect(on.audit()).toEqual([{ at: expect.any(String), source: "ui", action: "share", service: "opencti", stores: { ip: 2, sha256: 1 } }])

    // Now it can go to OTX only, and after that nowhere.
    expect((await on.preview()).rows.map((r) => r.to)).toEqual([["otx"], ["otx"], ["otx"]])
    expect(await on.to("otx")).toEqual({ result: "shared" })
    expect(await on.preview()).toMatchObject({ rows: [], left: { shared: 3 } })
  })

  it("has IPv6 in a pattern and a type of its own", async () => {
    const v6 = "2001:db8::7"
    on = await withBoth({ events: [ran(v6)], clear: [v6] })
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1 } })
    expect(on.cti.find(v6).pattern).toBe(`[ipv6-addr:value = '${v6}']`)
    expect(on.cti.asked().find((a) => a.query.includes("mutation Share"))!.variables.input).toMatchObject({ x_opencti_main_observable_type: "IPv6-Addr" })
  })

  it("keeps the token and the server's address out of answers, logs and other files", async () => {
    on = await withBoth()
    await on.to("both")
    await on.shares()
    on.cti.first = refusal("AUTH_REQUIRED")
    const [s] = on.record()
    await on.act("remove", s.id)
    const files = fs.readdirSync(on.own.dir).filter((f) => !["opencti.key", "opencti.json", "services"].includes(f)).map((f) => on.own.read(f))
    for (const secret of [TOKEN, new URL(SERVER).host, "Text of the other side", US]) expect([...on.own.sent, ...logged, ...files].join("\n"), secret).not.toContain(secret)
    expect(on.own.sent.join("\n")).not.toMatch(MARKER)
  })
})

describe("a value of the operator", () => {
  it.each([["address", X, LISTED], ["hash", H, LISTED_HASHES]] as const)("never leaves: an %s that is listed in any way, before the preview or after it", async (_, value, cases) => {
    on = await withBoth({ events: [ran(pub(1)), ran(X), dropped(pub(1), H), dropped(pub(1), hash("a"))], clear: [pub(1), X] })
    const { sharePreview, shareConfirm } = await import("@/lib/server/share/share")
    const { client } = await on.load()
    const all = (p: SharePreview) => p.rows.map((_, i) => i)
    const own = { id: "x", account: client.accountMark("x")! }
    for (const [what, list] of cases) {
      listIt(on, {})
      on.cache({ [pub(1)]: on.entry(), [X]: on.entry() })
      const before = await sharePreview()
      expect(on.values(before.rows), what).toEqual([pub(1), X, H, hash("a")].sort())
      listIt(on, list)
      await expect(shareConfirm({ token: before.token, selected: all(before), to: "opencti" }), what).rejects.toMatchObject({ problem: "file_changed" })
      const after = await sharePreview()
      expect(after.problems, what).toEqual([])
      expect(on.values(after.rows), what).not.toContain(value)

      // The last check, for the case that all before it fail: in both directions.
      const { stamp } = client.gate()
      expect(await client.findIndicator(own, value, stamp), what).toBe("refused")
      expect(await client.addIndicator(own, { type: value === X ? "ip" : "sha256", value }, stamp), what).toBe("refused")
      expect(await client.lookupValue(value, stamp), what).toEqual({ kind: "refused" })
      expect(on.seen, what).toEqual([])
    }
    // The rest of the last preview can still be shared.
    expect((await on.to("opencti")).opencti?.shared).toBeGreaterThan(0)
    expect(on.cti.received()).not.toContain(value)
  })

  it.each<[string, Listed[1]]>([["an address", { lists: { ips: [pub(2)] } }], ["a purge string", { purge: `strings:\n  - ${pub(2)}\n` }]])("doesn't leave when it is listed while others are shared: %s", async (_, list) => {
    on = await withBoth({ events: [ran(pub(1), {}, 3 * DAY), ran(pub(2), {}, 4 * DAY)] })
    on.cti.on = (name) => (name === "Expire" ? listIt(on, list) : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1, left: 1, stopped: "changed" } })
    expect(on.cti.there()).toEqual([pub(1)])
    expect(on.cti.received()).not.toContain(pub(2))
  })

  it("isn't created when it is listed after OpenCTI was asked for it", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    on.cti.on = (name) => (name === "Existing" ? on.saveLists({ ips: [pub(1)] }) : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, left: 1, stopped: "changed" } })
    expect(changes()).toEqual([])
    expect(on.record()).toEqual([])
  })

  it("never leaves when the browser names it, by a mask or as it is", async () => {
    on = await withBoth({ lists: { ips: [X] }, events: [ran(pub(1)), ran(X)] })
    const { maskOut } = await import("@/lib/server/always-mask")
    const mask = maskOut(X)
    expect(mask).not.toBe(X)
    const p = await on.preview()
    for (const v of [mask, X]) {
      for (const more of [{ selected: [v] }, { selected: [{ type: "ip", value: v }] }]) expect((await on.confirm(p, { to: "opencti", ...more })).status, v).toBe(400)
      expect((await on.confirm(p, { to: "opencti", token: v })).status, v).toBe(409)
      for (const action of ["remove", "retry", "check", "forget"]) expect(await on.act(action, v, { n: v, anyway: true }), v).toBe(404)
      expect(await on.act(v, v), v).toBe(400)
    }
    expect(on.seen).toEqual([])
    // What is there besides has no effect, and neither has the name of a pulse.
    expect((await on.confirm(p, { to: "opencti", value: X, rows: [{ type: "ip", value: X }], choice: { name: X, tlp: "white", public: true } })).body).toEqual({ opencti: { ...NONE, shared: 1 } })
    expect(on.cti.there()).toEqual([pub(1)])
    expect(on.cti.find(pub(1)).objectMarking).toEqual([{ standard_id: AMBER }])
    expect(on.cti.received()).not.toContain(X)
  })

  it.each<[string, () => void]>([
    ["no masking list", () => fs.rmSync(on.file("owner-identifiers.json"))],
    ["a damaged masking list", () => fs.writeFileSync(on.file("owner-identifiers.json"), "{")],
    ["an empty masking list", () => fs.writeFileSync(on.file("owner-identifiers.json"), "")],
    ["no address of the sensor", () => on.saveLists({ maskOnlyIps: [] })],
    ["no purge list", () => fs.rmSync(on.file("own.purge.yaml"))],
    ["a damaged purge list", () => fs.writeFileSync(on.file("own.purge.yaml"), "ips: [\n")],
    ["addresses that aren't confirmed as listed", () => vi.stubEnv("DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED", "yes")],
  ])("can't be told with %s, so nothing is sent", async (_, change) => {
    on = await withBoth()
    const before = await on.preview()
    change()
    expect((await on.confirm(before, { to: "opencti" })).status).toBe(409)
    const p = await on.preview()
    expect(p.problems.length).toBeGreaterThan(0)
    expect(p.rows).toEqual([])
    const { client } = await on.load()
    const own = { id: "x", account: client.accountMark("x")! }
    const { stamp } = client.gate()
    for (const reply of [client.findIndicator(own, pub(1), stamp), client.addIndicator(own, { type: "ip", value: pub(1) }, stamp), client.readIndicator(own, id(1)), client.deleteIndicator(own, id(1))]) expect(await reply).toBe("down")
    expect(on.seen).toEqual([])
  })
})

describe("the token of a preview", () => {
  it("counts once, also for two clicks and for two services", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    const p = await on.preview()
    const codes = (await Promise.all([on.confirm(p, { to: "opencti" }), on.confirm(p, { to: "opencti" }), on.confirm(p, { to: "otx" })])).map((r) => r.status)
    expect(codes).toEqual([200, 409, 409])
    expect(on.cti.added()).toEqual([pub(1)])
    expect(on.server.created()).toEqual([])
  })

  it("is for at most 50 at a time, and only for what isn't there yet", async () => {
    const ips = Array.from({ length: 51 }, (_, i) => pub(i + 1))
    on = await withBoth({ events: ips.map((ip) => ran(ip)), clear: ips })
    const p = await on.preview()
    expect((await on.confirm(p, { to: "opencti" })).status).toBe(400)
    expect((await on.confirm(p, { to: "both" })).status).toBe(400)
    expect(on.seen).toEqual([])
    expect(on.server.created()).toEqual([])
    expect((await on.confirm(p, { to: "opencti", selected: [...Array(50).keys()] })).body).toEqual({ opencti: { ...NONE, shared: 50 } })
    const again = await on.preview()
    const at = again.rows.findIndex((r) => !r.to.includes("opencti"))
    expect((await on.confirm(again, { to: "opencti", selected: [at] })).status).toBe(400)
  })

  it("ends after a minute, and says what is left", async () => {
    on = await withBoth({ events: [ran(pub(1), {}, 3 * DAY), ran(pub(2), {}, 4 * DAY)] })
    const p = await on.preview()
    vi.useFakeTimers({ toFake: ["Date"] })
    on.cti.on = (name) => (name === "Expire" ? void vi.setSystemTime(Date.now() + 61_000) : null)
    expect((await on.confirm(p, { to: "opencti" })).body).toEqual({ opencti: { ...NONE, shared: 1, left: 1, stopped: "time" } })
    expect(on.cti.added()).toEqual([pub(1)])
  })
})

describe("two services", () => {
  it("each have a result of their own, and only what failed is offered again", async () => {
    on = await withBoth()
    on.server.first = (req) => (req.url === "/api/v1/pulses/create" ? json({}, 400) : null)
    const r = await on.to("both")
    expect(r).toEqual({ error: expect.stringMatching(/OTX/), opencti: { ...NONE, shared: 3 } })
    expect((await on.preview()).rows.map((x) => x.to)).toEqual([["otx"], ["otx"], ["otx"]])
    on.server.first = null
    expect(await on.to("otx")).toEqual({ result: "shared" })
    expect(on.cti.added()).toHaveLength(3)
    await on.close()

    on = await withBoth()
    on.cti.first = down
    expect(await on.to("both")).toEqual({ result: "shared", openctiError: expect.stringMatching(/OpenCTI didn't answer/) })
    expect((await on.preview()).rows.map((x) => x.to)).toEqual([["opencti"], ["opencti"], ["opencti"]])
    expect(on.record()).toEqual([])
    on.cti.first = null
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 3 } })
    expect(on.server.created()).toHaveLength(1)
  })

  it("don't stop each other when one record is damaged", async () => {
    on = await withBoth()
    fs.writeFileSync(on.file("shared-opencti.json"), "{")
    const p = await on.preview()
    expect(p.opencti).toMatchObject({ state: "blocked", damaged: true })
    expect(p.rows.map((r) => r.to)).toEqual([["otx"], ["otx"], ["otx"]])
    expect((await on.confirm(p, { to: "opencti" })).status).toBe(409)
    expect(await on.to("otx")).toEqual({ result: "shared" })
    expect((await on.list()).opencti).toMatchObject({ shares: [], damaged: true })
    expect(await on.act("remove", "x")).toBe(500)
    expect(on.own.read("shared-opencti.json")).toBe("{") // never started over
    expect(on.seen).toEqual([])
  })

  it("don't offer in one what was taken back from the other", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    await on.to("opencti")
    expect(await on.act("remove", on.record()[0].id)).toBe("done")
    expect(await on.preview()).toMatchObject({ rows: [], left: { removed: 1 } })
  })

  it("are none when OpenCTI isn't set", async () => {
    on = await withBoth({ server: false })
    const p = await on.preview()
    expect(p.opencti).toEqual({ state: "none" })
    expect(p.rows.map((r) => r.to)).toEqual([["otx"], ["otx"], ["otx"]])
    expect((await on.confirm(p, { to: "opencti" })).status).toBe(409)
    expect(on.seen).toEqual([])
  })
})

describe("without an OTX key", () => {
  it("OpenCTI has to have been asked about each in the last day", async () => {
    on = await withBoth({ otx: false, asked: [pub(1), hash("a")] })
    const p = await on.preview()
    expect(p).toMatchObject({ problems: [], checkedBy: "opencti", key: "none", left: { unasked: 1 } })
    expect(on.values(p.rows)).toEqual([pub(1), hash("a")].sort())
    expect(p.rows.map((r) => r.to)).toEqual([["opencti"], ["opencti"]])
    expect((await on.confirm(p, { to: "otx" })).status).toBe(409)
    expect((await on.confirm(p, { to: "stix" })).status).toBe(409)
    expect((await on.confirm(p, { to: "opencti" })).body).toEqual({ opencti: { ...NONE, shared: 2 } })
    expect(on.otx.seen).toEqual([])

    on.known([pub(2)], Date.now() - 25 * HOUR)
    expect(await on.preview()).toMatchObject({ rows: [], left: { unasked: 1 } })
  })

  it("isn't needed with one: then OTX's answer is required for both, with its false positives", async () => {
    on = await withBoth({ asked: [pub(1), pub(2), pub(3)], events: [ran(pub(1)), ran(pub(2)), ran(pub(3))] })
    on.cache({ [pub(1)]: on.entry(), [pub(2)]: on.entry({ falsePositive: true }) })
    const p = await on.preview()
    expect(on.values(p.rows)).toEqual([pub(1)])
    expect(p.left).toEqual({ flagged: 1, unchecked: 1 })
  })
})

describe("what OpenCTI has already", () => {
  it("is skipped and stays as it is", async () => {
    on = await withBoth({ events: [ran(pub(1)), ran(pub(2))] })
    const old = structuredClone(on.cti.put({ name: "Theirs", pattern: `[ipv4-addr:value = '${pub(1)}']` }))
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1, existed: 1 } })
    expect(on.cti.all.get(old.id)).toEqual(old)
    expect(on.cti.added()).toEqual([pub(2)])
    expect(states()).toEqual({ [pub(2)]: "shared" })
  })

  it.each<[string, Partial<FakeIndicator>, object, string | undefined]>([
    ["somebody else's", { creators: [{ id: OTHER }] }, { existed: 1 }, undefined],
    ["nobody's", { creators: [] }, { unknown: 1, stopped: "unsure" }, "kept"],
  ])("is left alone when this user wasn't shown it, or it was created in between: %s", async (_, more, result, state) => {
    on = await withBoth({ events: [ran(pub(1))] })
    const old = on.cti.put({ name: "Theirs", pattern: `[ipv4-addr:value = '${pub(1)}']`, ...more })
    on.cti.on = (name) => (name === "Existing" ? json({ data: { indicators: { edges: [] } } }) : name === "Share" && !old.creators.length ? json({ data: { indicatorAdd: { ...old, numberOfConnectedElement: 0 } } }) : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, ...result } })
    expect(states()[pub(1)]).toBe(state)
    expect(changes()).toEqual(["Share"]) // no date set, and nothing removed
    expect(on.cti.all.has(old.id)).toBe(true)
    if (state) expect(await on.act("remove", on.record()[0].id)).toBe(404)
  })
})

describe("the marking", () => {
  it("is refused by OpenCTI: that one failed, and nothing is there", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    on.cti.markings = []
    on.cti.on = (name) => (name === "Rights" ? json({ data: { about: { version: "7.261224.0" }, settings: {}, me: { id: US, capabilities: RIGHTS, allowed_marking: [{ standard_id: AMBER }], effective_confidence_level: { max_confidence: 1 } } } }) : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, failed: 1 } })
    expect(on.cti.there()).toEqual([])
    expect(on.record()).toEqual([])
  })

  const unmarked = () => {
    on.cti.on = (name, { variables }) => {
      if (name !== "Share") return null
      const i = on.cti.add(variables.input as Record<string, unknown>)
      i.objectMarking = []
      return json({ data: { indicatorAdd: { ...i, numberOfConnectedElement: 0 } } })
    }
  }
  it("isn't in the answer: it is removed again, also from the trash, and can be shared again", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    unmarked()
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, failed: 1 } })
    expect([on.cti.there(), on.cti.trash, on.record()]).toEqual([[], [], []])
    on.cti.on = null
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1 } })
  })

  it("isn't in the answer, and the removal fails: that ends the share, and it stays marked for removal", async () => {
    on = await withBoth({ events: [ran(pub(1), {}, 3 * DAY), ran(pub(2), {}, 4 * DAY)] })
    unmarked()
    const add = on.cti.on!
    on.cti.on = (name, asked) => (name === "Remove" ? down : add(name, asked))
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, failed: 1, left: 1, stopped: "marking" } })
    expect(states()).toEqual({ [pub(1)]: "removing" })
    on.cti.on = null
    expect(await on.act("retry", on.record()[0].id)).toBe("done")
    expect(on.cti.there()).toEqual([])
  })
})

describe("the date it expires", () => {
  it("is set again when OpenCTI put another one, and is what OpenCTI says afterwards", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    on.cti.decay = "2099-01-01T00:00:00.000Z"
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1 } })
    expect(on.cti.find(pub(1)).valid_until).toBe(inDays(30))
    expect(on.record()[0].items[0].until).toBe(inDays(30))
    await on.close()

    on = await withBoth({ events: [ran(pub(1))] })
    on.cti.decay = "2099-01-01T00:00:00.000Z"
    on.cti.on = (name) => (name === "Expire" ? refusal("FUNCTIONAL_ERROR") : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1, undated: 1 } })
    expect((await on.shares())[0].items[0]).toMatchObject({ state: "shared", until: "2099-01-01T00:00:00.000Z" })
  })

  it("has passed only when the date that was read has, and it isn't shared again until it is removed", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    await on.to("opencti")
    on.ageOpencti(40 * DAY)
    expect((await on.shares())[0].items[0].state).toBe("shared")
    const all = JSON.parse(on.own.read("shared-opencti.json"))
    all.shares[0].items[0].until = iso(Date.now() - 1000)
    fs.writeFileSync(on.file("shared-opencti.json"), JSON.stringify(all))
    expect((await on.shares())[0].items[0].state).toBe("expired")
    expect((await on.preview()).rows[0].to).toEqual(["otx"])
  })

  it("isn't known when it can't be read", async () => {
    on = await withBoth({ events: [ran(pub(1), {}, 3 * DAY), ran(pub(2), {}, 4 * DAY)] })
    on.cti.on = (name) => (name === "One" ? down : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1, undated: 1, left: 1, stopped: "down" } })
    expect((await on.shares())[0].items[0]).not.toHaveProperty("until")
  })
})

describe("what the token may do", () => {
  const rights = (names: string[]) => ({ capabilities: names.map((name) => ({ name })), api_tokens: [] })
  it.each<[string, () => void, string]>([
    ["an older version", () => (on.cti.version = "7.260224.0"), "version"],
    ["no right to create", () => (on.cti.me = rights(["KNOWLEDGE", "KNOWLEDGE_KNPARTICIPATE"])), "create"],
    ["no TLP:AMBER", () => (on.cti.markings = []), "amber"],
    ["no confidence", () => (on.cti.confidence = null), "confidence"],
    ["an answer without it", () => (on.cti.on = (name) => (name === "Rights" ? json({ data: { me: {} } }) : null)), "unknown"],
    ["a refused question", () => (on.cti.on = (name) => (name === "Rights" ? refusal("FORBIDDEN_ACCESS") : null)), "unknown"],
  ])("is told by the test, which writes nothing: %s", async (_, change, block) => {
    on = await withBoth()
    const before = await on.preview()
    change()
    // It was all right before, so it is found out right before the share.
    expect([409, 502]).toContain((await on.confirm(before, { to: "opencti" })).status)
    const { body } = await on.own.post<{ result: string }>("/api/config/opencti", { action: "test" })
    expect(body.result).toBe("ok") // lookups work all the same
    expect((await on.preview()).opencti).toMatchObject({ state: "blocked", blocks: [block] })
    expect(changes()).toEqual([])
    expect(on.record()).toEqual([])
  })

  it("is no sharing with an older version, but what was shared before can still be removed", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1 } })
    on.cti.version = "7.261223.0"
    await on.own.post("/api/config/opencti", { action: "test" })
    expect((await on.preview()).opencti).toMatchObject({ state: "blocked", blocks: ["version"] })
    expect(await on.act("remove", on.record()[0].id)).toBe("done")
    expect(on.cti.there()).toEqual([])
  })

  it("is no removal of what somebody else has used, with an older version either", async () => {
    on = await withBoth({ events: [ran(pub(1), {}, 3 * DAY), ran(pub(2), {}, 4 * DAY)] })
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 2 } })
    on.cti.version = "7.261223.0"
    await on.own.post("/api/config/opencti", { action: "test" })
    const used = on.cti.find(pub(1))
    used.links = 1
    expect(await on.act("remove", on.record()[0].id)).toBe("kept")
    expect([...on.cti.all.values()]).toEqual([used])
    expect(Object.fromEntries(on.record()[0].items.map((i) => [i.value, i.state]))).toEqual({ [pub(1)]: "kept", [pub(2)]: "removed" })
  })

  it("has to be tested again when an earlier version of the dashboard didn't support the server's version", async () => {
    // As that one stored it after its test.
    on = await withBoth({ events: [ran(pub(1))], asked: [pub(1)], sharing: { user: null, blocks: ["version"], canDelete: false } })
    const file = on.own.read("opencti.json")
    expect(JSON.parse(file)).toMatchObject({ version: "7.261224.0", sharing: { blocks: ["version"] } })
    const card = async () => (await on.own.get<{ tested: boolean; sharing: unknown }>("/api/config/opencti"))
    expect(await card()).toMatchObject({ tested: true, sharing: { blocks: ["retest"], canDelete: null } })
    const before = await on.preview()
    expect(before.opencti).toMatchObject({ state: "blocked", blocks: ["retest"] })
    // It stays blocked, and nothing but the old block is in the file, so a rollback works.
    expect((await on.confirm(before, { to: "opencti", selected: [0] })).status).toBe(409)
    expect(on.cti.names()).toEqual([])
    expect(on.own.read("opencti.json")).toBe(file)

    await on.own.post("/api/config/opencti", { action: "test" })
    expect(await card()).toMatchObject({ sharing: { blocks: [], canDelete: true } })
    expect((await on.preview()).opencti).toEqual({ state: "ready", canDelete: true })
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1 } })
  })

  it("isn't to delete: sharing works and says so, and what is to be removed stays marked", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    on.cti.me = rights(["KNOWLEDGE", "KNOWLEDGE_KNUPDATE"])
    await on.own.post("/api/config/opencti", { action: "test" })
    expect((await on.preview()).opencti).toEqual({ state: "ready", canDelete: false })
    await on.to("opencti")
    expect((await on.list()).opencti.canDelete).toBe(false)
    const [{ id: record }] = on.record()
    expect(await on.act("remove", record)).toBe("no_right")
    expect(states()).toEqual({ [pub(1)]: "removing" })
    expect(changes()).toEqual(["Share", "Expire"])
    on.cti.me = rights(RIGHTS.map((r) => r.name))
    expect(await on.act("retry", record)).toBe("done")
    expect(on.cti.there()).toEqual([])
  })

  it("is taken away while it is shared: that ends it, and the lookups go on", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    on.cti.on = (name) => (name === "Share" ? refusal("FORBIDDEN_ACCESS") : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, left: 1, stopped: "forbidden" } })
    expect(on.record()).toEqual([])
    expect((await on.own.get<{ paused: unknown }>("/api/config/opencti")).paused).toBeNull()
    on.cti.on = (name) => (name === "Existing" ? refusal("AUTH_REQUIRED") : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, left: 1, stopped: "down" } })
    expect((await on.own.get<{ paused: unknown }>("/api/config/opencti")).paused).toBe("rejected")
    expect((await on.preview()).opencti).toMatchObject({ state: "blocked", paused: "rejected" })
  })
})
