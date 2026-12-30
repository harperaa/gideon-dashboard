import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PurgePreview, PurgeResult } from "@/lib/purge/kinds"
import type { ShareOutcome } from "@/lib/share"
import { endless, fakeClock, json, pub, pulses, until, type Reply } from "./otx-util"
import { dropped, hash, ran, withShare, type WithShare } from "./share-util"

// What comes after a share: answers that never came, taking things back, and purges.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

let on: WithShare
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(async () => {
  await on?.close()
  vi.restoreAllMocks()
})

const act = async (action: string, id: string, n?: number) => {
  const r = await on.post<{ outcome?: ShareOutcome }>({ action, id, ...(n !== undefined && { n }) })
  return r.body.outcome ?? r.status
}
/** The first share, with the numbers of its items by value. */
const first = async () => {
  const [s] = (await on.list()).pulses
  return { ...s, n: (value: string) => on.ledger()[0].items.find((i) => i.value === value)!.n }
}
const states = () => Object.fromEntries(on.ledger()[0].items.map((i) => [i.value, i.state]))
const inPulse = () => [...on.server.all.values()].flatMap((p) => p.indicators.map((i) => i.indicator)).sort()
/** Requests after the share itself. */
const since = () => {
  const from = on.otx.seen.length
  return () => on.otx.seen.slice(from)
}
const textOf = (seen: { url: string; body: string; headers: object }[]) => seen.map((r) => `${r.url}\n${JSON.stringify(r.headers)}\n${r.body}`).join("\n")
/** Everything in the data directory but the log and the lists. */
const stored = () =>
  fs.readdirSync(on.own.dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !["events.log", "owner-identifiers.json", "own.purge.yaml", "purge-run.json"].includes(f.name))
    .map((f) => `${f.name}\n${fs.readFileSync(path.join(f.parentPath, f.name), "utf8")}`).join("\n")
const down: Reply = (req) => void req.socket.destroy()

describe("a request that ends without a clear answer", () => {
  it.each<[string, (id: string) => Reply]>([
    ["a broken connection", () => down],
    ["an error", () => json({}, 500)],
    ["a redirect", () => json("", 302, { Location: "https://example.com/" })],
    ["no ID", () => json({ name: "x" }, 201)],
    ["an ID of another shape", () => json({ id: "../../x" }, 201)],
    ["no JSON", () => json("<html>", 200)],
  ])("%s: is noted as unknown, isn't made again, and can be looked for", async (_, answer) => {
    on = await withShare()
    // OTX has created it all the same.
    on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? answer(on.server.create(body).id) : null)
    expect((await on.share()).body).toEqual({ result: "unknown" })
    const s = await first()
    expect(s.state).toBe("unknown")
    expect(s).not.toHaveProperty("page")
    expect(on.audit()).toMatchObject([{ action: "share_unknown", stores: { ip: 2, sha256: 1 } }])
    // It counts as shared, so it can't be shared twice.
    expect(await on.preview()).toMatchObject({ rows: [], left: { shared: 3 } })
    expect(on.server.created()).toHaveLength(1)
    // Nothing can be removed that isn't known.
    expect(await act("remove", s.id)).toBe(409)
    expect(await act("retry", s.id)).toBe(409)

    const after = since()
    expect(await act("check", s.id)).toBe("found")
    const [pulse] = on.server.all.values()
    expect(on.ledger()).toMatchObject([{ state: "shared", pulse: pulse.id, items: pulse.indicators.map((i) => ({ ref: i.id })) }])
    expect(textOf(after())).not.toMatch(/203\.0\.113|Hostile/)
    expect(await act("check", s.id)).toBe(404)
    expect(await act("forget", s.id)).toBe(404) // only for one that isn't clear
    expect(on.server.created()).toHaveLength(1)
  })

  it("is one that takes longer than 30 s, or that a stop of the dashboard ends", async () => {
    for (const end of ["time", "stop"]) {
      on = await withShare()
      const p = await on.preview()
      on.server.first = () => endless
      if (end === "time") fakeClock()
      let result: unknown
      void on.confirm(p).then((r) => (result = r.body))
      await until(() => on.server.created().length > 0, "the request")
      if (end === "time") await vi.advanceTimersByTimeAsync(29_000)
      expect(result).toBeUndefined()
      if (end === "time") await vi.advanceTimersByTimeAsync(1100)
      else on.client.removeKey() // it ends requests in the same way
      await until(() => result !== undefined, "the end of the request")
      expect(result, end).toEqual({ result: "unknown" })
      expect(on.ledger(), end).toMatchObject([{ state: "unknown", pulse: null }])
      vi.useRealTimers()
      await on.close()
    }
  })

  it("can be dropped when OTX doesn't have it, and then be shared", async () => {
    on = await withShare()
    // A pulse with the same name and something else in it is not it.
    on.server.create(JSON.stringify({ name: "Hostile activity indicators", public: false, TLP: "amber", description: "", indicators: [{ indicator: pub(99), type: "IPv4", description: "" }] }))
    on.server.first = (req) => (req.url === "/api/v1/pulses/create" ? json({}, 503) : null)
    await on.share()
    on.server.first = () => down
    const { id } = await first()
    expect(await act("check", id)).toBe("pending")
    on.server.first = null
    expect(await act("check", id)).toBe("absent")
    expect((await first()).state).toBe("unknown") // for the owner to decide
    expect(await act("forget", id)).toBe(200)
    expect(on.ledger()).toEqual([])
    expect((await on.share()).body).toEqual({ result: "shared" })
  })

  it("is one that was on its way when the dashboard stopped", async () => {
    on = await withShare()
    let seen: unknown
    on.server.first = (req) => {
      if (req.url === "/api/v1/pulses/create") seen = on.ledger()
      return null
    }
    await on.share()
    // The record is there before the request is.
    expect(seen).toMatchObject([{ state: "sending", pulse: null }])
    fs.writeFileSync(on.file("shared.json"), JSON.stringify({ version: 1, shares: seen }))
    expect(await first()).toMatchObject({ state: "unknown" })
    expect(await on.preview()).toMatchObject({ rows: [], left: { shared: 3 } })
  })

  it("is none when OTX says no, or was never reached: then nothing is noted", async () => {
    on = await withShare()
    for (const answer of [json({ detail: "bad" }, 400), json({}, 429, { "Retry-After": "60" }), json({}, 403)]) {
      on.server.first = (req) => (req.url === "/api/v1/pulses/create" ? answer : null)
      expect((await on.share()).status).toBe(502)
      expect(on.ledger()).toEqual([])
    }
    // The key was refused, so nothing more is sent.
    expect(await on.preview()).toMatchObject({ key: "refused" })
    expect((await on.share()).status).toBe(409)
    expect(on.server.created()).toHaveLength(3)
    on.client.setKey("another-example-key")
    await on.otx.close()
    on.otx.close = async () => {}
    expect((await on.share()).status).toBe(502)
    expect(on.ledger()).toEqual([])
    expect(on.audit()).toEqual([])
  })
})

describe("removing", () => {
  it("takes out one item by its ID, and the pulse with the last one", async () => {
    on = await withShare()
    await on.share()
    const s = await first()
    const after = since()
    expect(await act("remove", s.id, s.n(pub(1)))).toBe("done")
    expect(inPulse()).toEqual([pub(2), hash("a")].sort())
    const [patch] = after()
    const { ref } = on.ledger()[0].items.find((i) => i.value === pub(1))!
    expect([patch.method, patch.url, JSON.parse(patch.body)]).toEqual(["PATCH", `/api/v1/pulses/${on.ledger()[0].pulse}`, { indicators: { remove: [{ id: ref }] } }])
    expect(states()).toEqual({ [pub(1)]: "removed", [pub(2)]: "shared", [hash("a")]: "shared" })
    expect(await act("remove", s.id, s.n(pub(1)))).toBe(404)
    // It was taken back, so it isn't offered again.
    expect((await on.preview()).left).toEqual({ shared: 2, removed: 1 })

    expect(await act("remove", s.id, s.n(pub(2)))).toBe("done")
    expect(await act("remove", s.id, s.n(hash("a")))).toBe("done")
    expect(on.server.all.size).toBe(0)
    expect(on.otx.seen.at(-1)).toMatchObject({ method: "GET", url: `/api/v1/pulses/${on.ledger()[0].pulse}/delete` })
    expect(on.ledger()[0].state).toBe("removed")
    expect(textOf(after())).not.toMatch(/203\.0\.113|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/)
    expect(on.audit().slice(1)).toMatchObject([{ action: "unshare", stores: { ip: 1, sha256: 0 } }, { action: "unshare", stores: { ip: 1, sha256: 0 } }, { action: "unshare", stores: { ip: 0, sha256: 1 } }])
  })

  it("takes out a whole pulse, also one that OTX doesn't have any more", async () => {
    on = await withShare()
    await on.share()
    const { id } = await first()
    on.server.all.clear()
    expect(await act("remove", id)).toBe("done")
    expect(await first()).toMatchObject({ state: "removed", items: [{ state: "removed" }, { state: "removed" }, { state: "removed" }] })
    expect(await first()).not.toHaveProperty("page")
    expect(await act("remove", id)).toBe(404)
  })

  it("never sends a value, also when it was listed after it was shared", async () => {
    on = await withShare()
    await on.share()
    const s = await first()
    on.saveLists({ ips: [pub(1)] })
    const after = since()
    const { pulses: [shown] } = await on.list()
    expect(shown.items[s.n(pub(1))]).toMatchObject({ listed: true, state: "shared" })
    expect(shown.items[s.n(hash("a"))]).toMatchObject({ listed: true }) // a file that it left
    expect(shown.items[s.n(pub(2))]).not.toHaveProperty("listed")
    expect(JSON.stringify(shown)).not.toContain("from")
    expect(JSON.stringify(shown)).not.toContain(`${pub(1)}"`) // it is masked
    expect(await act("remove", s.id, s.n(pub(1)))).toBe("done")
    expect(inPulse()).toEqual([pub(2), hash("a")].sort())
    expect(textOf(after())).not.toContain("203.0.113")
  })

  it("has a listed value go with its pulse when OTX can't remove it alone, and asks for that otherwise", async () => {
    on = await withShare()
    await on.share()
    const s = await first()
    // It says yes, and does nothing.
    on.server.first = (req) => (req.method === "PATCH" ? json({ revision: 2 }) : null)
    expect(await act("remove", s.id, s.n(pub(2)))).toBe("refused")
    expect(on.server.all.size).toBe(1)
    expect(states()[pub(2)]).toBe("removing")
    on.saveLists({ ips: [pub(2)] })
    const after = since()
    expect(await act("retry", s.id)).toBe("done")
    expect(on.server.all.size).toBe(0)
    expect(textOf(after())).not.toContain("203.0.113")
  })

  it("stays marked while OTX is down, and can be tried again", async () => {
    on = await withShare()
    await on.share()
    const s = await first()
    on.server.first = () => down
    expect(await act("remove", s.id, s.n(pub(1)))).toBe("pending")
    expect(await act("retry", s.id)).toBe("pending")
    expect(states()[pub(1)]).toBe("removing")
    expect(inPulse()).toContain(pub(1))
    expect(on.audit()).toHaveLength(1)
    on.server.first = null
    expect(await act("retry", s.id)).toBe("done")
    expect(inPulse()).not.toContain(pub(1))
    expect(on.audit()).toHaveLength(2)
  })

  it("finds OTX's IDs later when they weren't known", async () => {
    on = await withShare()
    on.server.first = (req) => (req.url!.includes("/indicators") ? json({}, 500) : null)
    expect((await on.share()).body).toEqual({ result: "shared" })
    expect(on.ledger()[0].items.map((i) => i.ref)).toEqual([null, null, null])
    on.server.first = null
    const s = await first()
    expect(await act("remove", s.id, s.n(hash("a")))).toBe("done")
    expect(inPulse()).toEqual([pub(1), pub(2)])
  })

  it("does nothing for what it doesn't know, or while the check isn't in order", async () => {
    on = await withShare()
    await on.share()
    const s = await first()
    const after = since()
    for (const [id, n] of [["x", undefined], ["__proto__", undefined], [s.id, 99], [s.id, -1]] as const) expect(await act("remove", id, n)).toBe(404)
    fs.writeFileSync(on.file("owner-identifiers.json"), "{")
    expect(await act("remove", s.id)).toBe("pending")
    expect(after()).toEqual([])
    on.saveLists({})
    expect(await act("retry", s.id)).toBe("done")
  })
})

it("shows an address as expired after its 30 days, and offers it again", async () => {
  on = await withShare()
  await on.share()
  const [share] = on.ledger()
  for (const i of share.items) if (i.until) i.until = "2026-01-01"
  fs.writeFileSync(on.file("shared.json"), JSON.stringify({ version: 1, shares: [share] }))
  expect((await first()).items.map((i) => [i.type, i.state]).sort()).toEqual([["ip", "expired"], ["ip", "expired"], ["sha256", "shared"]])
  expect(on.values((await on.preview()).rows)).toEqual([pub(1), pub(2)])
})

describe("a purge", () => {
  /** Purges all that the lists have now. */
  const purge = async () => {
    const { body: p } = await on.own.post<PurgePreview>("/api/purge", { action: "preview" })
    const { status, body } = await on.own.post<PurgeResult>("/api/purge", { action: "confirm", previewToken: p.token, selected: p.rows.map((_, i) => i) })
    expect(status).toBe(200)
    fs.writeFileSync(on.file("purge-run.json"), JSON.stringify({ at: new Date().toISOString(), done: true })) // the host's part
    return { found: p.groups.reduce((n, g) => n + (g.n.shared ?? 0), 0), ...body }
  }

  it.each<[string, string, () => void]>([
    ["an address", pub(1), () => on.saveLists({ ips: [pub(1)] })],
    ["a range", pub(1), () => on.saveLists({ ips: ["203.0.113.0/30"] })],
    ["a hash", hash("a"), () => fs.writeFileSync(on.file("own.purge.yaml"), `strings:\n  - ${hash("A")}\n`)],
  ])("says what was shared, and has OTX remove it by ID: %s", async (_, value, list) => {
    on = await withShare()
    await on.share()
    list()
    const after = since()
    const count = await on.own.get<{ shared?: number; total?: number }>("/api/purge/count")
    expect(JSON.stringify(count)).toMatch(/"shared":[123]/)
    expect(after()).toEqual([]) // nothing happens without a confirmation
    expect(inPulse()).toContain(value)

    const r = await purge()
    expect(r).toMatchObject({ shared: "removed" })
    expect(r.found).toBeGreaterThan(0)
    expect(r.purged.shared).toBe(r.found)
    expect(inPulse()).not.toContain(value)
    expect(stored()).not.toContain(value)
    expect(on.ledger()[0]).toMatchObject({ purged: r.found, pending: [] })
    expect(textOf(after())).not.toMatch(/203\.0\.113|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/)
  })

  it("takes the files of an address along, for nothing tells whose they were afterwards", async () => {
    on = await withShare({ events: [ran(pub(1)), ran(pub(2)), dropped(pub(1), hash("a")), dropped(pub(2), hash("a")), dropped(pub(1), hash("b"))] })
    await on.share()
    expect(on.ledger()[0].items.find((i) => i.value === hash("a"))!.from!.toSorted()).toEqual([pub(1), pub(2)])
    on.saveLists({ ips: [pub(2)] })
    expect(await purge()).toMatchObject({ found: 2, shared: "removed" })
    expect(inPulse()).toEqual([pub(1), hash("b")].sort())
    expect(stored()).not.toContain(pub(2))
    expect(stored()).not.toContain(hash("a"))
  })

  it("is done although OTX is down: only IDs stay, to try again", async () => {
    on = await withShare()
    await on.share()
    const refs = on.ledger()[0].items.filter((i) => i.value !== pub(2)).map((i) => i.ref)
    on.saveLists({ ips: [pub(1)] })
    on.server.first = () => down
    expect(await purge()).toMatchObject({ found: 2, shared: "pending" })
    expect(stored()).not.toContain(pub(1))
    expect(on.ledger()[0]).toMatchObject({ purged: 2, pending: refs })
    const s = await first()
    expect(s).toMatchObject({ purged: 2, pending: 2 })
    expect(await act("retry", s.id)).toBe("pending")

    on.server.first = null
    const after = since()
    expect(await act("retry", s.id)).toBe("done")
    expect(inPulse()).toEqual([pub(2)])
    expect(on.ledger()[0].pending).toEqual([])
    expect(textOf(after())).not.toContain("203.0.113")
    expect(await purge()).toMatchObject({ found: 0, shared: "none" })
  })

  it("has the whole pulse go when the IDs aren't known or can't be used", async () => {
    on = await withShare()
    on.server.first = (req) => (req.url!.includes("/indicators") ? json({}, 500) : null)
    await on.share()
    on.saveLists({ ips: [pub(1)] })
    expect(await purge()).toMatchObject({ found: 2, shared: "removed" })
    expect(on.server.all.size).toBe(0)
    expect(on.ledger()[0]).toMatchObject({ state: "removed", purged: 2 })
    await on.close()

    on = await withShare()
    await on.share()
    on.server.first = (req) => (req.method === "PATCH" ? json({ detail: "no" }, 400) : null)
    on.saveLists({ ips: [pub(1)] })
    expect(await purge()).toMatchObject({ found: 2, shared: "removed" })
    expect(on.server.all.size).toBe(0)
  })

  it("covers a share without a clear answer: what is found later is removed", async () => {
    on = await withShare()
    on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? (on.server.create(body), down) : null)
    await on.share()
    on.server.first = null
    on.saveLists({ ips: [pub(1)] })
    expect(await purge()).toMatchObject({ found: 2, shared: "pending" })
    expect(stored()).not.toContain(pub(1))
    const s = await first()
    expect(s).toMatchObject({ state: "unknown", purged: 2, pending: 2 })
    const after = since()
    expect(await act("check", s.id)).toBe("found")
    expect(inPulse()).toEqual([pub(2)])
    expect(on.ledger()[0]).toMatchObject({ state: "shared", pending: [] })
    expect(textOf(after())).not.toContain("203.0.113")
  })

  it("covers a name that is listed later, a leftover of the file, and one that is damaged", async () => {
    on = await withShare()
    const p = await on.preview()
    await on.confirm(p, { choice: { name: "Bots of the night train", tlp: "amber", public: false } })
    fs.writeFileSync(on.file("own.purge.yaml"), "strings:\n  - night train\n")
    fs.writeFileSync(on.file("shared.json.0123456789ab.tmp"), "night train")
    expect(await purge()).toMatchObject({ found: 1, shared: "removed" })
    expect(on.server.all.size).toBe(0)
    expect(stored()).not.toContain("night train")

    fs.writeFileSync(on.file("shared.json"), `{ "shares": [ { "value": "${pub(1)}", "note": "${pub(2)}"`)
    on.saveLists({ ips: [pub(1)] })
    expect(await purge()).toMatchObject({ found: 1 })
    expect(on.own.read("shared.json")).toContain(pub(2))
    expect(stored()).not.toContain(pub(1))
  })
})

it("neither shares nor removes anything while the record is damaged", async () => {
  on = await withShare()
  await on.share()
  const good = on.own.read("shared.json")
  const { id } = await first()
  const p = await on.preview()
  const after = since()
  for (const text of ["", "{", "[]", '{"shares":[{}]}', good.replace('"service":"otx"', '"service":"x"'), good.replace(/"pulse":"\w+"/, '"pulse":"../x"')]) {
    fs.writeFileSync(on.file("shared.json"), text)
    expect(await on.list(), text.slice(0, 20)).toEqual({ pulses: [], damaged: true })
    expect((await on.post({ action: "preview" })).status).toBe(500)
    expect(await act("remove", id)).toBe(500)
    expect(on.own.read("shared.json")).toBe(text) // it isn't started over
  }
  expect((await on.confirm(p, { selected: [0] })).status).not.toBe(200)
  expect(after()).toEqual([])
})

describe("our own pulses", () => {
  const entry = async (body: object, own: Parameters<typeof on.counts.entryOf>[2]) => on.counts.entryOf(body as Record<string, unknown>, 1, own)
  const id = (n: number) => n.toString(16).padStart(24, "0") // as in `pulses`

  it("are left out of the count and the names, by the IDs in the record", async () => {
    on = await withShare()
    const own = (ids: string[], holding = ids, unsure = false) => ({ ids: new Set(ids), holding, unsure })
    expect(await entry(pulses(3), own([id(1)]))).toMatchObject({ count: 2, names: ["Pulse 0", "Pulse 2"] })
    expect(await entry(pulses(3), own([id(1)]))).not.toHaveProperty("atMost")
    expect(await entry(pulses(1), own([id(0)]))).toMatchObject({ count: 0, names: [] })
    expect(await entry(pulses(1), own([id(0), id(7)]))).toMatchObject({ count: 0 })
    // One that isn't in the list may be behind it, but only when there is more than the list has.
    expect(await entry(pulses(60), own([id(99)]))).toMatchObject({ count: 60, atMost: true })
    expect(await entry(pulses(60), own([id(99)], []))).not.toHaveProperty("atMost") // the address isn't in it
    expect(await entry(pulses(3), own([id(99)]))).not.toHaveProperty("atMost")
    // A pulse whose ID isn't known can be any of them.
    expect(await entry(pulses(3), own([], [], true))).toMatchObject({ count: 3, atMost: true })
    expect(await entry(pulses(0), own([], [], true))).not.toHaveProperty("atMost")
    for (const count of [null, "3", -1, 1e12, 2]) expect(await entry({ pulse_info: { ...pulses(3).pulse_info, count } }, own([id(1)]))).toMatchObject({ count: null })
  })

  it("don't count for the address they hold", async () => {
    on = await withShare()
    await on.share()
    const { pulse } = on.ledger()[0]
    const { ownPulses } = await import("@/lib/server/share/ledger")
    expect(ownPulses(pub(1))).toEqual({ ids: new Set([pulse]), holding: [pulse], unsure: false })
    expect(ownPulses(pub(9))).toEqual({ ids: new Set([pulse]), holding: [], unsure: false })
    fs.writeFileSync(on.file("shared.json"), "{")
    expect(ownPulses(pub(9)).unsure).toBe(true)
  })
})
