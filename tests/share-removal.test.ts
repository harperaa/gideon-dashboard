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
    ["another status", (id) => json({ id, name: "Hostile activity indicators", public: false, TLP: "amber" }, 200)],
    ["another name", (id) => json({ id, name: "Other", public: false, TLP: "amber" }, 201)],
    ["a refusal that says nothing about what was done", () => json({}, 408)],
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
      on.server.first = (req) => (req.url === "/api/v1/users/me" ? null : endless)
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

  it.each<[string, string[]]>([
    ["something else", [pub(99)]],
    ["one of ours and something else", [pub(1), pub(98), pub(99)]],
    ["all of ours and more", [pub(1), pub(2), hash("a"), pub(99)]],
    ["only a part of ours", [pub(1), pub(2)]],
  ])("isn't mixed up with another pulse of that name, with %s in it", async (_, values) => {
    on = await withShare()
    on.server.first = (req) => (req.url === "/api/v1/pulses/create" ? json({}, 503) : null)
    await on.share()
    on.server.first = null
    on.server.create(JSON.stringify({ name: "Hostile activity indicators", public: false, TLP: "amber", description: "", indicators: values.map((indicator) => ({ indicator, type: "IPv4", description: "" })) }))
    const { id } = await first()
    expect(await act("check", id)).toBe("unlike")
    expect(on.ledger()).toMatchObject([{ state: "unknown", pulse: null }])
    expect(inPulse()).toEqual(values.toSorted())
    expect(on.server.changes().map((r) => r.url)).toEqual(["/api/v1/pulses/create"])
  })

  it.each<[string, object]>([["another visibility", { public: true }], ["another marking", { TLP: "green" }]])("isn't taken for ours with %s", async (_, more) => {
    on = await withShare()
    on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? (Object.assign(on.server.create(body), more), down) : null)
    await on.share()
    on.server.first = null
    expect(await act("check", (await first()).id)).toBe("unlike")
  })

  it.each<[string, unknown]>([
    ["no number of all", { next: null, results: [] }], ["more than it lists", { count: 2, next: null, results: [] }], ["no word on a next page", { count: 0, results: [] }], ["an entry of another shape", { count: 1, next: null, results: [{ id: "x", name: "y" }] }], ["no list", {}],
  ])("isn't said to be absent when OTX's list has %s", async (_, list) => {
    on = await withShare()
    on.server.first = (req) => (req.url === "/api/v1/pulses/create" ? down : req.url!.startsWith("/api/v1/pulses/my") ? json(list) : null)
    await on.share()
    expect(await act("check", (await first()).id)).toBe("pending")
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
    const [who, patch, look] = after()
    expect([who.url, look.url]).toEqual(["/api/v1/users/me", expect.stringContaining("/indicators?")])
    const { ref } = on.ledger()[0].items.find((i) => i.value === pub(1))!
    expect([patch.method, patch.url, JSON.parse(patch.body)]).toEqual(["PATCH", `/api/v1/pulses/${on.ledger()[0].pulse}`, { indicators: { remove: [{ id: ref }] } }])
    expect(states()).toEqual({ [pub(1)]: "removed", [pub(2)]: "shared", [hash("a")]: "shared" })
    expect(await act("remove", s.id, s.n(pub(1)))).toBe(404)
    // It was taken back, so it isn't offered again.
    expect((await on.preview()).left).toEqual({ shared: 2, removed: 1 })

    expect(await act("remove", s.id, s.n(pub(2)))).toBe("done")
    expect(await act("remove", s.id, s.n(hash("a")))).toBe("done")
    expect(on.server.all.size).toBe(0)
    expect(on.otx.seen.at(-2)).toMatchObject({ method: "GET", url: `/api/v1/pulses/${on.ledger()[0].pulse}/delete` })
    expect(on.otx.seen.at(-1)!.url).toContain("/indicators?") // whether it is really gone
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

  it.each<[string, Reply]>([["says yes and does nothing", json({ revision: 2 })], ["says no", json({ detail: "no" }, 400)], ["fails", json({}, 500)], ["doesn't know it", json({}, 404)]])(
    "leaves it to the owner to have the whole pulse go when OTX, asked for a single one, %s", async (_, answer) => {
      on = await withShare()
      await on.share()
      const s = await first()
      on.server.first = (req) => (req.method === "PATCH" ? answer : null)
      expect(await act("remove", s.id, s.n(pub(2)))).toBe("refused")
      on.saveLists({ ips: [pub(2)] })
      expect(await act("retry", s.id)).toBe("refused")
      expect(on.server.all.size).toBe(1)
      expect(states()[pub(2)]).toBe("removing")
      expect((await first()).state).toBe("shared") // so that this is still offered
      const after = since()
      expect(await act("remove", s.id)).toBe("done")
      expect(on.server.all.size).toBe(0)
      expect(textOf(after())).not.toContain("203.0.113")
    })

  /** The rest of it answers, but what is in a pulse can't be read. */
  const unreadable: [string, Reply][] = [
    ["an error", json({}, 503)], ["an empty list", json({ count: 0, next: null, results: [] })], ["a web page", json("<html>")], ["another shape", json({ results: "x" })],
    ["entries of another shape", json({ results: [{ id: "x" }] })], ["fewer than it counts", json({ count: 3, next: null, results: [{ id: 999, indicator: pub(77) }] })],
  ]
  it.each(unreadable)("isn't taken for done when the list afterwards is %s", async (_, answer) => {
    on = await withShare()
    await on.share()
    const s = await first()
    const refs = Object.fromEntries(on.ledger()[0].items.map((i) => [i.value, i.ref]))
    // It says yes to everything, and does nothing.
    on.server.first = (req) => (req.url!.includes("/indicators") ? answer : req.method === "PATCH" || req.url!.endsWith("/delete") ? json({ status: "success" }) : null)
    expect(await act("remove", s.id, s.n(pub(1)))).toBe("pending")
    expect(on.ledger()[0].items.find((i) => i.value === pub(1))).toMatchObject({ state: "removing", ref: refs[pub(1)] })
    expect(await act("remove", s.id)).toBe("pending")
    expect(await first()).toMatchObject({ state: "removing" })
    expect(on.audit()).toHaveLength(1)
    on.server.first = null
    expect(await act("retry", s.id)).toBe("done")
    expect(on.server.all.size).toBe(0)
  })

  it.each<[string, Reply]>([["success", json({ status: "success" })], ["an error in a good answer", json({ error: "no" })], ["a web page", json("<html>")], ["an error", json({}, 500)]])(
    "isn't done for a whole pulse that is still there after %s", async (_, answer) => {
      on = await withShare()
      await on.share()
      const s = await first()
      on.server.first = (req) => (req.url!.endsWith("/delete") ? answer : null)
      expect(await act("remove", s.id)).toBe("there")
      expect(await first()).toMatchObject({ state: "removing", items: [{ state: "shared" }, { state: "shared" }, { state: "shared" }] })
      on.server.first = null
      expect(await act("retry", s.id)).toBe("done")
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

describe("a key of another account", () => {
  /** OTX, where key "b…" belongs to somebody else, who doesn't see our pulses. `me` answers for that key. */
  const other = (me: Reply = json({ username: "somebody", user_id: 2 })) => (req: import("node:http").IncomingMessage) =>
    !String(req.headers["x-otx-api-key"]).startsWith("b") ? null
      : req.url === "/api/v1/users/me" ? me
        : req.url!.startsWith("/api/v1/pulses/my") ? json({ count: 0, next: null, results: [] })
          : json({ detail: "Not found." }, 404)
  const NEW_KEY = "b-example-key-of-another"

  it.each<[string, Reply | undefined]>([
    ["isn't the same", undefined], ["isn't given", json({ username: "x" })], ["is no number", json({ user_id: "1" })], ["is odd", json({ user_id: -1 })], ["is on a web page", json("<html>")], ["is an error", json({}, 500)],
  ])("removes nothing and takes nothing for removed when its ID %s", async (_, me) => {
    on = await withShare()
    await on.share()
    const s = await first()
    const before = on.ledger()[0].items
    on.client.setKey(NEW_KEY)
    on.server.first = other(me)
    const after = since()
    expect(await act("remove", s.id, s.n(pub(1)))).toBe("other_key")
    expect(states()).toEqual({ [pub(1)]: "removing", [pub(2)]: "shared", [hash("a")]: "shared" })
    expect(await act("remove", s.id)).toBe("other_key")
    expect(await first()).toMatchObject({ state: "removing", otherKey: true })
    expect(on.ledger()[0].items.map((i) => i.ref)).toEqual(before.map((i) => i.ref))
    expect(after().map((r) => r.url)).toEqual(["/api/v1/users/me", "/api/v1/users/me"]) // nothing about the pulse
    expect(on.server.all.size).toBe(1)
    expect(on.audit()).toHaveLength(1)

    // Another key of the same account is as good as the first, also after a restart.
    on.client.setKey("a-new-key-of-the-same-one")
    on.restart()
    expect(await act("retry", s.id)).toBe("done")
    expect(on.server.all.size).toBe(0)
    expect(await first()).not.toHaveProperty("otherKey")
  })

  it("can't say that an unclear one isn't there", async () => {
    on = await withShare()
    on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? (on.server.create(body), down) : null)
    await on.share()
    const s = await first()
    on.client.setKey(NEW_KEY)
    on.server.first = other()
    const after = since()
    expect(await act("check", s.id)).toBe("other_key")
    expect(after()).toHaveLength(1)
    expect(await first()).toMatchObject({ state: "unknown", otherKey: true })
    on.client.setKey("a-new-key-of-the-same-one")
    on.server.first = null
    expect(await act("check", s.id)).toBe("found")
  })

  it("counts for a record that doesn't say whose it is", async () => {
    on = await withShare()
    await on.share()
    const [{ account, ...older }] = on.ledger()
    expect(account).toMatch(/^[\w-]{43}$/)
    fs.writeFileSync(on.file("shared.json"), JSON.stringify({ version: 1, shares: [older] }))
    const s = await first()
    on.server.all.clear()
    expect(await act("remove", s.id)).toBe("other_key")
    expect((await first()).state).toBe("removing")
  })

  it("isn't used for sharing while OTX doesn't say whose it is", async () => {
    on = await withShare()
    for (const me of [json({ username: "x" }), down]) {
      on.server.first = (req) => (req.url === "/api/v1/users/me" ? me : null)
      expect((await on.share()).status).toBe(502)
    }
    expect(on.server.created()).toEqual([])
    expect(fs.existsSync(on.file("shared.json"))).toBe(false)
    on.server.first = null
    expect((await on.share()).body).toEqual({ result: "shared" })
  })

  it("leaves no trace of the key or the account in the record", async () => {
    on = await withShare()
    on.server.first = (req) => (req.url === "/api/v1/users/me" ? json({ username: "example-user", user_id: 987654321 }) : null)
    await on.share()
    expect(on.own.read("shared.json")).not.toMatch(/987654321|example-user|example-key/)
    expect(fs.statSync(on.file("shared.key")).mode & 0o777).toBe(0o600)
    // With that file damaged, nothing can be told either.
    fs.writeFileSync(on.file("shared.key"), "x")
    const s = await first()
    expect(await act("remove", s.id)).toBe("other_key")
    expect(on.own.read("shared.key")).toBe("x")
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

  it("doesn't have the whole pulse go when the IDs aren't known or can't be used: it stays pending", async () => {
    on = await withShare()
    on.server.first = (req) => (req.url!.includes("/indicators") ? json({}, 500) : null)
    await on.share()
    on.saveLists({ ips: [pub(1)] })
    expect(await purge()).toMatchObject({ found: 2, shared: "pending" })
    expect(on.server.all.size).toBe(1)
    const s = await first()
    expect(s).toMatchObject({ state: "shared", purged: 2, pending: 2 })
    expect(await act("retry", s.id)).toBe("pending")
    on.server.first = null
    expect(await act("retry", s.id)).toBe("done")
    expect(inPulse()).toEqual([pub(2)])
    await on.close()

    on = await withShare()
    await on.share()
    on.server.first = (req) => (req.method === "PATCH" ? json({ detail: "no" }, 400) : null)
    on.saveLists({ ips: [pub(1)] })
    expect(await purge()).toMatchObject({ found: 2, shared: "pending" })
    expect(on.server.all.size).toBe(1)
    const { id } = await first()
    expect(await act("retry", id)).toBe("refused")
    expect(await act("remove", id)).toBe("done") // the owner's choice
    expect(on.server.all.size).toBe(0)
  })

  it.each<[string, Reply | null]>([["can be read", null], ["is an error", json({}, 503)], ["is empty", json({ count: 0, next: null, results: [] })]])(
    "during a share, before OTX's answer: when the list of IDs %s", async (_, list) => {
      on = await withShare()
      let answer = () => {}
      const held: Reply = (_req, res) => void (answer = () => json([...on.server.all.values()][0], 201)(_req, res))
      on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? (on.server.create(body), held) : req.url!.includes("/indicators") ? list : null)
      const p = await on.preview()
      const shared = on.confirm(p)
      await until(() => on.server.all.size > 0, "the pulse")
      on.saveLists({ ips: [pub(1)] })
      const purged = purge()
      await until(() => !on.own.read("shared.json").includes(pub(1)), "the purge of the record")
      expect((await first())).toMatchObject({ state: "sending", purged: 2, pending: 2 })
      answer()
      expect((await shared).body).toEqual({ result: "shared" })
      const r = await purged
      if (!list) {
        expect(r).toMatchObject({ found: 2, shared: "removed" })
        expect(inPulse()).toEqual([pub(2)])
        return
      }
      expect(r).toMatchObject({ found: 2, shared: "pending" })
      expect(on.server.all.size).toBe(1)
      on.restart()
      const s = await first()
      expect(s).toMatchObject({ state: "shared", purged: 2, pending: 2 })
      expect(await act("retry", s.id)).toBe("pending")
      expect(await purge().then(() => first())).toMatchObject({ pending: 2 })
      on.server.first = null
      const after = since()
      expect(await act("retry", s.id)).toBe("done")
      expect(inPulse()).toEqual([pub(2)])
      expect((await first()).pending).toBe(0)
      expect(textOf(after())).not.toContain("203.0.113")
    })

  it("waits until OTX lists all of a new pulse, and doesn't touch what somebody added to it", async () => {
    on = await withShare()
    on.server.first = (req) => (req.url!.includes("/indicators") ? json({}, 503) : null)
    await on.share()
    on.saveLists({ ips: [pub(1)] })
    await purge()
    const [pulse] = on.server.all.values()
    // Only a part of it is listed yet.
    on.server.first = (req) => (req.url!.includes("/indicators") ? json({ count: 1, next: null, results: pulse.indicators.filter((i) => i.indicator === pub(2)) }) : null)
    const { id } = await first()
    expect(await act("retry", id)).toBe("pending")
    expect((await first()).pending).toBe(2)
    on.age(11 * 60_000)
    expect(await act("retry", id)).toBe("done") // by now that is all there is
    expect((await first()).pending).toBe(0)
    await on.close()

    on = await withShare()
    on.server.first = (req) => (req.url!.includes("/indicators") ? json({}, 503) : null)
    await on.share()
    on.saveLists({ ips: [pub(1)] })
    await purge()
    on.server.first = null
    const [mixed] = on.server.all.values()
    mixed.indicators.push({ id: 5000, indicator: pub(77), type: "IPv4", description: "" })
    on.age(11 * 60_000)
    const s = await first()
    expect(await act("retry", s.id)).toBe("refused") // which of them it was can't be told
    expect(inPulse()).toHaveLength(4)
    expect((await first()).pending).toBe(2)
  })

  describe("of a name", () => {
    const NAME = "Bots of the night train"
    const list = () => fs.writeFileSync(on.file("own.purge.yaml"), "strings:\n  - night train\n")

    it.each([false, true])("while its share is unclear: the pulse is still found, and goes as a whole (restarts: %s)", async (restarts) => {
      on = await withShare()
      const pause = () => restarts && on.restart()
      const p = await on.preview()
      on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? (on.server.create(body), down) : null)
      await on.confirm(p, { choice: { name: NAME, tlp: "amber", public: false } })
      on.server.first = null
      pause()
      list()
      expect(await purge()).toMatchObject({ found: 1, shared: "pending" })
      expect(stored()).not.toContain("night train")
      pause()
      const s = await first()
      expect(s).toMatchObject({ state: "unknown", name: "Hostile activity indicators", whole: true, held: true })
      expect(await act("forget", s.id)).toBe(409)
      expect(await act("check", s.id)).toBe("found")
      expect(on.server.all.size).toBe(0)
      expect(await first()).toMatchObject({ state: "removed", pending: 0 })
      expect(await first()).not.toHaveProperty("whole")
    })

    it("while its share is on its way: it is deleted once there is an ID", async () => {
      on = await withShare()
      let answer = () => {}
      const held: Reply = (_req, res) => void (answer = () => json([...on.server.all.values()][0], 201)(_req, res))
      on.server.first = (req, body) => (req.url === "/api/v1/pulses/create" ? (on.server.create(body), held) : null)
      const p = await on.preview()
      const shared = on.confirm(p, { choice: { name: NAME, tlp: "amber", public: false } })
      await until(() => on.server.all.size > 0, "the pulse")
      list()
      const purged = purge()
      await until(() => !on.own.read("shared.json").includes(NAME), "the purge of the record")
      answer()
      await shared
      expect(await purged).toMatchObject({ found: 1, shared: "removed" })
      expect(on.server.all.size).toBe(0)
      expect((await first()).state).toBe("removed")
    })
  })

  it("keeps the record of an unclear share until the same account says that there is none", async () => {
    on = await withShare()
    on.server.first = (req) => (req.url === "/api/v1/pulses/create" ? down : null)
    await on.share()
    on.saveLists({ ips: [pub(1)] })
    expect(await purge()).toMatchObject({ shared: "pending" })
    const { id } = await first()
    expect(await act("forget", id)).toBe(409)
    // Right after the share it may just not be listed yet.
    expect(await act("check", id)).toBe("absent")
    expect(await act("forget", id)).toBe(409)
    on.age(11 * 60_000)
    expect(await act("check", id)).toBe("absent")
    expect(await first()).not.toHaveProperty("held")
    expect(await act("forget", id)).toBe(200)
    expect(on.ledger()).toEqual([])
  })

  /** Two shares, each with something of address 1 and something else. `between`: before the second. */
  const shareTwice = async (between = () => {}) => {
    on = await withShare({ clear: [pub(1), pub(2), pub(3)], events: [ran(pub(1)), ran(pub(2)), ran(pub(3)), dropped(pub(1), hash("a"))] })
    for (const values of [[pub(1), pub(2)], [hash("a"), pub(3)]]) {
      const p = await on.preview()
      expect((await on.confirm(p, { selected: p.rows.flatMap((r, i) => (values.includes(r.value) ? [i] : [])) })).body).toEqual({ result: "shared" })
      if (values.includes(pub(1))) between()
    }
    on.saveLists({ ips: [pub(1)] })
    return on.ledger().map((s) => s.pulse!)
  }

  it("says that a key of the account is needed, and goes on with the other pulses", async () => {
    const [a, b] = await shareTwice(() => {
      on.client.setKey("b-example-key-of-another")
      on.server.first = (req) => (req.url === "/api/v1/users/me" ? json({ username: "x", user_id: 2 }) : null)
    })
    expect(await purge()).toMatchObject({ shared: "other_key" })
    expect(on.ledger().map((s) => s.pending.length)).toEqual([1, 0])
    expect(on.server.all.get(b)!.indicators.map((i) => i.indicator)).toEqual([pub(3)])
    expect(on.server.all.get(a)!.indicators).toHaveLength(2)
  })

  it("goes on with the next pulse when OTX keeps one", async () => {
    const [a, b] = await shareTwice()
    on.server.first = (req) => (req.url!.includes(a) && (req.method === "PATCH" || req.url!.endsWith("/delete")) ? json({ detail: "no" }, 400) : null)
    expect(await purge()).toMatchObject({ shared: "pending" })
    expect(on.ledger().map((s) => s.pending.length)).toEqual([1, 0])
    expect(on.server.all.get(b)!.indicators.map((i) => i.indicator)).toEqual([pub(3)])
  })

  it("waits 20 s for OTX and no longer, also when an answer never ends", async () => {
    await shareTwice()
    on.server.first = () => down
    expect(await purge()).toMatchObject({ shared: "pending" })
    on.server.first = (req) => (req.method === "PATCH" ? endless : null)
    const { removePurged } = await import("@/lib/server/share/remove")
    fakeClock()
    let result: unknown
    void removePurged().then((r) => (result = r))
    const seen = on.otx.seen.length
    await until(() => on.otx.seen.slice(seen).some((r) => r.method === "PATCH"), "the request")
    await vi.advanceTimersByTimeAsync(20_100)
    await until(() => result !== undefined, "the end of the purge")
    expect(result).toBe("pending")
    vi.useRealTimers()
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

  describe("of something in an unclear share", () => {
    const NAME = "Hostile activity indicators"
    const isCreate = (req: { url?: string }) => req.url === "/api/v1/pulses/create"
    /** Another pulse of the account, with the same name. */
    const other = (...values: string[]) =>
      on.server.create(JSON.stringify({ name: NAME, public: false, TLP: "amber", description: "", indicators: values.map((indicator) => ({ indicator, type: "IPv4", description: "" })) }))
    /** Shares all there is. OTX creates the pulse, and its answer is lost. */
    const lose = async () => {
      on.server.first = (req, body) => (isCreate(req) ? (on.server.create(body), down) : null)
      expect((await on.share()).body).toEqual({ result: "unknown" })
      on.server.first = null
      return on.ledger()[0].id
    }
    const start = async (...ips: string[]) => {
      on = await withShare({ clear: ips, events: ips.map((ip) => ran(ip)) })
    }
    const list = (...ips: string[]) => on.saveLists({ ips })
    const contents = () => [...on.server.all.values()].map((p) => p.indicators.map((i) => i.indicator).sort())

    it("finds ours, and not another pulse with as many in it", async () => {
      await start(pub(1), pub(2))
      other(pub(2), pub(60))
      const id = await lose()
      list(pub(1))
      expect(await purge()).toMatchObject({ found: 1, shared: "pending" })
      const after = since()
      expect(await act("check", id)).toBe("found")
      expect(contents()).toEqual([[pub(2), pub(60)], [pub(2)]])
      expect(on.ledger()[0]).toMatchObject({ state: "shared", pending: [], items: [{ value: pub(2) }] })
      expect(textOf(after())).not.toContain("203.0.113")
    })

    it("changes nothing while two pulses are the same, and says so", async () => {
      await start(pub(1), pub(2))
      const before = await lose()
      // OTX doesn't list it yet, so the owner deletes the record and shares the same again.
      on.server.first = (req) => (req.url!.startsWith("/api/v1/pulses/my") ? json({ count: 0, next: null, results: [] }) : null)
      expect(await act("check", before)).toBe("absent")
      expect(await act("forget", before)).toBe(200)
      const id = await lose()
      list(pub(1))
      await purge()
      const changes = on.server.changes().length
      expect(await act("check", id)).toBe("several")
      expect(on.server.changes()).toHaveLength(changes)
      expect(contents()).toEqual([[pub(1), pub(2)], [pub(1), pub(2)]])
      expect(await first()).toMatchObject({ state: "unknown", pending: 1, held: true })
      expect(await act("forget", id)).toBe(409)
      // The owner deletes the extra one on OTX's website.
      on.server.all.delete([...on.server.all.keys()][0])
      expect(await act("check", id)).toBe("found")
      expect(contents()).toEqual([[pub(2)]])
      expect(await first()).toMatchObject({ state: "shared", pending: 0 })
    })

    it("changes nothing either when two are the same and nothing was purged", async () => {
      await start(pub(1), pub(2))
      other(pub(2), pub(1))
      const id = await lose()
      const changes = on.server.changes().length
      expect(await act("check", id)).toBe("several")
      expect(on.server.changes()).toHaveLength(changes)
      expect(on.ledger()).toMatchObject([{ state: "unknown", pulse: null }])
    })

    it("finds one that all of it was purged from, and has it deleted", async () => {
      await start(pub(1))
      other(pub(60))
      const id = await lose()
      list(pub(1))
      expect(await purge()).toMatchObject({ found: 1, shared: "pending" })
      expect(on.ledger()[0]).toMatchObject({ items: [], purgedValues: expect.stringMatching(/^[\w-]{43}$/) })
      expect(stored()).not.toContain(pub(1))
      expect(await act("check", id)).toBe("found")
      expect(contents()).toEqual([[pub(60)]])
      expect(await first()).toMatchObject({ state: "removed", pending: 0 })
      expect(on.ledger()[0]).not.toHaveProperty("purgedValues")
    })

    it("knows all that was sent after two purges and a restart, and forgets it once the pulse is found", async () => {
      await start(pub(1), pub(2), pub(3))
      other(pub(3), pub(60), pub(61))
      other(pub(2), pub(3))
      const id = await lose()
      expect(on.ledger()[0]).not.toHaveProperty("purgedValues")
      list(pub(1))
      await purge()
      const { purgedValues } = on.ledger()[0]
      expect(purgedValues).toMatch(/^[\w-]{43}$/)
      on.restart()
      list(pub(1), pub(2))
      expect(await purge()).toMatchObject({ found: 1, shared: "pending" })
      expect(on.ledger()[0]).toMatchObject({ purgedValues, lost: 2 })
      on.restart()
      on.age(11 * 60_000)
      expect(await act("check", id)).toBe("found")
      expect(contents()).toEqual([[pub(3), pub(60), pub(61)].sort(), [pub(2), pub(3)], [pub(3)]])
      expect(await first()).toMatchObject({ state: "shared", pending: 0 })
      expect(on.ledger()[0]).not.toHaveProperty("purgedValues")
    })

    it.each([true, false])("covers a purge while it is sent (OTX's answer is lost: %s)", async (isLost) => {
      await start(pub(1), pub(2))
      other(pub(2), pub(60))
      let answer = () => {}
      on.server.first = (req, body) => {
        if (!isCreate(req)) return null
        const pulse = on.server.create(body)
        return (_req, res) => void (answer = () => (isLost ? down : json(pulse, 201))(_req, res))
      }
      const shared = on.share()
      await until(() => on.server.all.size > 1, "the pulse")
      list(pub(1))
      const purged = purge()
      await until(() => !on.own.read("shared.json").includes(pub(1)), "the purge of the record")
      expect(on.ledger()[0]).toMatchObject({ state: "sending", purgedValues: expect.any(String) })
      answer()
      expect((await shared).body).toEqual({ result: isLost ? "unknown" : "shared" })
      expect(await purged).toMatchObject({ shared: isLost ? "pending" : "removed" })
      if (isLost) expect(await act("check", (await first()).id)).toBe("found")
      expect(contents()).toEqual([[pub(2), pub(60)], [pub(2)]])
      expect(on.ledger()[0]).not.toHaveProperty("purgedValues")
    })

    it.each<[string, Reply, ShareOutcome]>([["is an error", json({}, 503), "pending"], ["is another shape", json({ results: "x" }), "pending"], ["is empty", json({ count: 0, next: null, results: [] }), "incomplete"]])(
      "waits while what is in one of them %s, though another fits", async (_, answer, outcome) => {
        await start(pub(1), pub(2))
        const id = await lose()
        const { id: unread } = other(pub(60))
        list(pub(1))
        await purge()
        on.server.first = (req) => (req.url!.includes(unread) ? answer : null)
        const changes = on.server.changes().length
        expect(await act("check", id)).toBe(outcome)
        expect(on.server.changes()).toHaveLength(changes)
        expect(await first()).toMatchObject({ state: "unknown", pending: 1 })
        on.server.first = null
        expect(await act("check", id)).toBe("found")
        expect(contents()).toEqual([[pub(2)], [pub(60)]])
      })

    it("waits while there are more than can be looked at, or one that may not be listed in full yet", async () => {
      await start(pub(1), pub(2))
      const id = await lose()
      const others = Array.from({ length: 10 }, (_, i) => other(pub(60 + i)))
      list(pub(1))
      await purge()
      const after = since()
      expect(await act("check", id)).toBe("too_many")
      expect(after().map((r) => r.url).filter((url) => url.includes("/indicators"))).toEqual([])
      for (const o of others) on.server.all.delete(o.id)
      other(pub(2))
      expect(await act("check", id)).toBe("incomplete")
      expect(contents()).toEqual([[pub(1), pub(2)], [pub(2)]])
      on.age(11 * 60_000)
      expect(await act("check", id)).toBe("found")
      expect(contents()).toEqual([[pub(2)], [pub(2)]])
    })

    it("knows an IPv6 address that OTX writes in another way", async () => {
      await start("2001:db8::a", pub(1))
      const id = await lose()
      for (const i of [...on.server.all.values()][0].indicators) if (i.indicator === "2001:db8::a") i.indicator = "2001:0DB8:0:0:0:0:0:A"
      list(pub(1))
      await purge()
      expect(await act("check", id)).toBe("found")
      expect(contents()).toEqual([["2001:0DB8:0:0:0:0:0:A"]])
      expect(await first()).toMatchObject({ state: "shared", pending: 0 })
    })

    it("takes none for ours without a mark, also in a record that was purged before there were any", async () => {
      await start(pub(1), pub(2), pub(3))
      const id = await lose()
      list(pub(1))
      const key = on.own.read("shared.key")
      fs.writeFileSync(on.file("shared.key"), "x")
      await purge()
      expect(on.ledger()[0].purgedValues).toBeNull()
      fs.writeFileSync(on.file("shared.key"), key)
      expect(await act("check", id)).toBe("unlike")

      const [older] = on.ledger()
      delete older.purgedValues
      fs.writeFileSync(on.file("shared.json"), JSON.stringify({ version: 1, shares: [older] }))
      expect(await act("check", id)).toBe("unlike")
      list(pub(1), pub(2))
      await purge()
      expect(on.ledger()[0].purgedValues).toBeNull()
      expect(await act("check", id)).toBe("unlike")
      expect(contents()).toEqual([[pub(1), pub(2), pub(3)]])
      expect(await first()).toMatchObject({ pending: 2, held: true, stuck: true })
      // However long ago it was: nothing says that this isn't ours.
      on.age(11 * 60_000)
      expect(await act("check", id)).toBe("unlike")
      // Only after a warning, for OTX still has it.
      expect(await act("forget", id)).toBe(409)
      expect((await on.post({ action: "forget", id, anyway: "yes" })).status).toBe(409)
      expect((await on.post({ action: "forget", id, anyway: true })).status).toBe(200)
      expect(on.ledger()).toEqual([])
    })

    it.each<[string, () => void]>([
      ["is gone", () => fs.rmSync(on.file("shared.key"))], ["is damaged", () => fs.writeFileSync(on.file("shared.key"), "x")], ["is another one", () => fs.writeFileSync(on.file("shared.key"), "0".repeat(64))],
    ])("lets the record go after a warning when the key for the marks %s", async (_, lose_) => {
      await start(pub(1), pub(2))
      const id = await lose()
      list(pub(1))
      await purge()
      expect(await first()).toMatchObject({ held: true })
      expect(await first()).not.toHaveProperty("stuck")
      expect((await on.post({ action: "forget", id, anyway: true })).status).toBe(409) // it can still be found
      lose_()
      const key = fs.existsSync(on.file("shared.key"))
      expect(await first()).toMatchObject({ held: true, stuck: true })
      expect(fs.existsSync(on.file("shared.key"))).toBe(key) // looking makes none
      expect(await act("check", id)).toBe("other_key")
      expect(await first()).toMatchObject({ stuck: true })
      expect(await act("forget", id)).toBe(409)
      expect((await on.post({ action: "forget", id, anyway: true })).status).toBe(200)
      expect(on.ledger()).toEqual([])
      expect(contents()).toEqual([[pub(1), pub(2)]])
    })

    it("isn't held up for ever by another pulse with that name, when all of them were read", async () => {
      await start(pub(1), pub(2))
      const id = await lose()
      on.server.all.clear()
      other(pub(2), pub(60))
      list(pub(1))
      await purge()
      expect(await act("check", id)).toBe("unlike") // too early to be sure
      expect(await act("forget", id)).toBe(409)
      on.age(11 * 60_000)
      on.server.first = (req) => (req.url!.includes("/indicators") ? json({}, 503) : null)
      expect(await act("check", id)).toBe("pending")
      expect(await act("forget", id)).toBe(409)
      on.server.first = null
      for (let i = 0; i < 2; i++) expect(await act("check", id)).toBe("absent")
      expect(contents()).toEqual([[pub(2), pub(60)]])
      expect(await act("forget", id)).toBe(200)
    })

    it("isn't said to be absent when OTX made it with another visibility", async () => {
      await start(pub(1), pub(2))
      const id = await lose()
      ;[...on.server.all.values()][0].public = true
      list(pub(1))
      await purge()
      on.age(11 * 60_000)
      expect(await act("check", id)).toBe("unlike")
      expect(await first()).toMatchObject({ pending: 1, held: true })
    })

    it("keeps the record when there is a pulse after all", async () => {
      await start(pub(1), pub(2))
      const id = await lose()
      list(pub(1))
      await purge()
      on.age(11 * 60_000)
      on.server.first = (req) => (req.url!.startsWith("/api/v1/pulses/my") ? json({ count: 0, next: null, results: [] }) : null)
      expect(await act("check", id)).toBe("absent")
      expect(await first()).not.toHaveProperty("held")
      on.server.first = null
      other(pub(1), pub(2))
      expect(await act("check", id)).toBe("several")
      expect(await first()).toMatchObject({ held: true })
      expect(await act("forget", id)).toBe(409)
    })
  })

  it("leaves no rows of an earlier preview in memory", async () => {
    on = await withShare()
    const p = await on.preview()
    const { previews } = await import("@/lib/server/share/ledger")
    expect([...previews.values()].flatMap((v) => on.values(v.rows))).toContain(pub(1))
    on.saveLists({ ips: [pub(1)] })
    await purge()
    expect(previews.size).toBe(0)
    expect((await on.confirm(p)).status).toBe(409)
    expect(on.server.created()).toEqual([])
  })

  it("leaves none of a preview either that is being made at the time", async () => {
    on = await withShare()
    const { sharePreview } = await import("@/lib/server/share/share")
    const { previews, purgeShared } = await import("@/lib/server/share/ledger")
    const { ownOf } = await import("@/lib/server/purge-stores")
    const made = sharePreview()
    on.saveLists({ ips: [pub(1)] })
    purgeShared(ownOf({ ips: [pub(1)], usernames: [], userAgents: [], strings: [] }))
    const p = await made
    expect(on.values(p.rows)).toEqual([pub(2)])
    expect([...previews.keys()]).toEqual([p.token])
    expect([...previews.values()].flatMap((v) => on.values(v.rows))).toEqual([pub(2)])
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
    expect(await on.list(), text.slice(0, 20)).toEqual({ pulses: [], damaged: true, opencti: { shares: [], damaged: false, canDelete: null } })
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
