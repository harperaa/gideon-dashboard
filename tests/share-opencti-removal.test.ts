import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AMBER, id, OTHER, refusal, RIGHTS, SERVER, US, type FakeIndicator } from "./opencti-util"
import { endless, json, pub, until, type Reply } from "./otx-util"
import { NONE, withBoth, type WithBoth } from "./share-opencti-util"
import { DAY, dropped, hash, ran } from "./share-util"

// What comes after a share to OpenCTI: answers that never came, taking things back, and purges.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

let on: WithBoth
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  await on?.close()
  vi.restoreAllMocks()
})

const down: Reply = (req) => void req.socket.destroy()
const MINUTES = 60_000
const patternOf = (ip: string) => `[ipv4-addr:value = '${ip}']`
const states = () => Object.fromEntries(on.record().flatMap((s) => s.items).map((i) => [i.value, i.state]))
/** Two addresses, the first one first. */
const TWO = [ran(pub(1), {}, 3 * DAY), ran(pub(2), {}, 4 * DAY)]
/** The names of the requests from now on, and their text. */
const since = () => {
  const from = on.seen.length
  return { names: () => on.cti.names().slice(from), text: () => on.seen.slice(from).map((r) => `${JSON.stringify({ ...r.headers, host: "" })}${r.body}`).join("\n") }
}
/** Everything in the data directory but the log and the lists. */
const stored = () =>
  fs.readdirSync(on.own.dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !["events.log", "owner-identifiers.json", "own.purge.yaml", "purge-run.json", "opencti.json"].includes(f.name))
    .map((f) => `${f.name}\n${fs.readFileSync(path.join(f.parentPath, f.name), "utf8")}`).join("\n")
/** OpenCTI creates it, and answers like this. */
const createdBut = (reply: Reply, only = pub(1)) => {
  on.cti.on = (name, { variables }) => {
    const input = variables.input as Record<string, unknown>
    if (name !== "Share" || input.name !== only) return null
    on.cti.add(input)
    return reply
  }
}

describe("a request that ends without a clear answer", () => {
  it.each<[string, Reply]>([
    ["a broken connection", down],
    ["an error", json({}, 500)],
    ["another error of GraphQL", refusal("DATABASE_ERROR")],
    ["an error without a code", json({ errors: [null] })],
    ["no JSON", json("<html>")],
    ["no ID", json({ data: { indicatorAdd: { name: "x" } } })],
    ["an ID of another shape", json({ data: { indicatorAdd: { id: "../x", pattern: "x", creators: [], numberOfConnectedElement: 0 } } })],
    ["nothing", json({ data: { indicatorAdd: null } })],
    ...["FUNCTIONAL_ERROR", "FORBIDDEN_ACCESS"].map((code): [string, Reply] => [`no result and ${code} for a part of it`, json({ data: null, errors: [{ path: ["indicatorAdd", "creators"], extensions: { code } }] })]),
    ["an error with a path that isn't one", json({ data: null, errors: [{ path: "indicatorAdd", extensions: { code: "FUNCTIONAL_ERROR" } }] })],
    ["a result and errors", json({ data: { indicatorAdd: { id: id(1) } }, errors: [{ extensions: { code: "FUNCTIONAL_ERROR" } }] })],
  ])("%s: ends the share, isn't made again, and can be looked for", async (_, reply) => {
    on = await withBoth({ events: TWO })
    createdBut(reply)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, unknown: 1, left: 1, stopped: "unsure" } })
    expect(states()).toEqual({ [pub(1)]: "unknown" })
    expect(on.audit()).toMatchObject([{ action: "share_unknown", service: "opencti", stores: { ip: 1, sha256: 0 } }])
    // It counts as shared, so it isn't shared twice.
    expect((await on.preview()).rows.map((r) => [r.value, r.to])).toEqual([[pub(1), ["otx"]], [pub(2), ["otx", "opencti"]]])
    const [{ id: record }] = on.record()
    expect(await on.act("remove", record)).toBe(404)

    on.cti.on = null
    const after = since()
    expect(await on.act("check", record)).toBe("found")
    expect(states()).toEqual({ [pub(1)]: "shared" })
    expect(on.record()[0].items[0].ref).toBe(on.cti.find(pub(1)).id)
    expect(after.names()).toEqual(["Rights", "Created"])
    expect(after.text()).not.toMatch(/203\.0\.113/)
    expect(await on.act("check", record)).toBe(404)
    expect(on.cti.added()).toEqual([pub(1)])
  })

  it.each<[string, object]>([["the whole of it", { path: ["indicatorAdd"] }], ["no part that is named", {}]])("isn't one when OpenCTI refused %s: that one failed, and the next is shared", async (_, where) => {
    on = await withBoth({ events: TWO })
    on.cti.on = (name, { variables }) => (name === "Share" && (variables.input as { name: string }).name === pub(1) ? json({ data: null, errors: [{ ...where, extensions: { code: "FUNCTIONAL_ERROR" } }] }) : null)
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1, failed: 1 } })
    expect(states()).toEqual({ [pub(2)]: "shared" })
  })

  it("wasn't answered when the dashboard stopped: it says so after the start", async () => {
    on = await withBoth({ events: TWO })
    createdBut(endless)
    const shared = on.to("opencti")
    await until(() => on.cti.added().length > 0, "the request")
    expect((await on.shares())[0].items[0].state).toBe("sending")
    const file = on.own.read("shared-opencti.json")
    const { client } = await on.load()
    client.removeServer() // it ends requests in the same way
    expect(await shared).toEqual({ opencti: { ...NONE, unknown: 1, left: 1, stopped: "unsure" } })
    fs.writeFileSync(on.file("shared-opencti.json"), file) // as if it had not even noted that
    on.restart()
    await on.set()
    expect((await on.shares())[0]).toMatchObject({ items: [{ state: "unknown" }] })
    expect(await on.act("check", on.record()[0].id)).toBe("found")
  })

  it("can be shared again once OpenCTI surely doesn't have it, 10 minutes later", async () => {
    on = await withBoth({ events: TWO })
    on.cti.on = (name) => (name === "Share" ? down : null)
    await on.to("opencti")
    const [{ id: record }] = on.record()
    on.cti.on = (name) => (name === "Created" ? down : null)
    expect(await on.act("check", record)).toBe("pending")
    on.cti.on = null
    expect(await on.act("check", record)).toBe("absent")
    expect(states()).toEqual({ [pub(1)]: "unknown" })
    on.ageOpencti(11 * MINUTES)
    // Not everything was listed.
    on.cti.on = (name) => (name === "Created" ? json({ data: { indicators: { edges: [], pageInfo: { hasNextPage: true } } } }) : null)
    expect(await on.act("check", record)).toBe("too_many")
    expect(states()).toEqual({ [pub(1)]: "unknown" })
    on.cti.on = null
    expect(await on.act("check", record)).toBe("absent")
    expect(on.record()).toEqual([])
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 2 } })
  })

  describe("and is found, but not as it was meant to be", () => {
    /** Shares one address without a clear answer, and gives the record's ID. `server`: what OpenCTI did to it. */
    const lose = async (server: (i: FakeIndicator) => void) => {
      on = await withBoth({ events: [ran(pub(1))] })
      createdBut(json({}, 500))
      await on.to("opencti")
      on.cti.on = null
      server(on.cti.find(pub(1)))
      return on.record()[0].id
    }
    const isUnmarked = (i: FakeIndicator) => void (i.objectMarking = [])

    it("without TLP:AMBER: it is removed, and can be shared again", async () => {
      const record = await lose(isUnmarked)
      expect(await on.act("check", record)).toBe("unmarked")
      expect([on.cti.there(), on.cti.trash, on.record()]).toEqual([[], [], []])
      expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1 } })
    })

    it("with another marking only: the same", async () => {
      const record = await lose((i) => void (i.objectMarking = [{ standard_id: `marking-definition--${id(5)}` }]))
      expect(await on.act("check", record)).toBe("unmarked")
      expect(on.cti.there()).toEqual([])
    })

    it("without TLP:AMBER, and it can't be removed: it never counts as shared, and the removal can be tried again", async () => {
      const record = await lose(isUnmarked)
      on.cti.on = (name) => (name === "Remove" ? down : null)
      expect(await on.act("check", record)).toBe("unmarked_left")
      expect(states()).toEqual({ [pub(1)]: "removing" })
      on.cti.on = null
      expect(await on.act("retry", record)).toBe("done")
      expect(on.cti.there()).toEqual([])
    })

    it("without TLP:AMBER, and somebody has used it: it stays there and says so", async () => {
      const record = await lose((i) => {
        isUnmarked(i)
        i.links = 1
      })
      expect(await on.act("check", record)).toBe("unmarked_left")
      expect(states()).toEqual({ [pub(1)]: "kept" })
      expect(on.cti.there()).toEqual([pub(1)])
    })

    it("without TLP:AMBER, and somebody marks it before it is removed: it stays there", async () => {
      const record = await lose(isUnmarked)
      on.cti.on = (name) => (name === "Remove" ? down : null)
      expect(await on.act("check", record)).toBe("unmarked_left")
      on.cti.on = null
      on.cti.find(pub(1)).objectMarking = [{ standard_id: AMBER }]
      expect(await on.act("retry", record)).toBe("kept")
      expect(on.cti.there()).toEqual([pub(1)])
    })

    it.each<[string, (i: FakeIndicator) => void]>([["as it was sent", () => {}], ["without TLP:AMBER", isUnmarked]])("and others created it too, %s: it is noted, and stays as it is", async (_, change) => {
      const record = await lose((i) => {
        change(i)
        i.creators.push({ id: OTHER })
      })
      const theirs = structuredClone(on.cti.find(pub(1)))
      const after = since()
      expect(await on.act("check", record)).toBe("found_kept")
      expect(after.names()).toEqual(["Rights", "Created"])
      expect([...on.cti.all.values()]).toEqual([theirs])
      expect(on.record()[0].items).toMatchObject([{ value: pub(1), ref: theirs.id, state: "kept" }])
      // It is there, so it isn't offered again, however old the record is.
      on.ageOpencti(11 * MINUTES)
      expect(await on.act("check", record)).toBe(404)
      expect((await on.preview()).rows.map((r) => [r.value, r.to])).toEqual([[pub(1), ["otx"]]])
    })

    const OWN_DATE = "2031-01-01T00:00:00.000Z"
    const isDated = (i: FakeIndicator) => void (i.valid_until = OWN_DATE)

    it("with a date of the server's own: it gets the one it was meant to have", async () => {
      const record = await lose(isDated)
      const meant = on.record()[0].items[0].ends!
      expect(Date.parse(meant)).toBeGreaterThan(Date.now() + 28 * DAY)
      const after = since()
      expect(await on.act("check", record)).toBe("found")
      expect(after.names()).toEqual(["Rights", "Created", "One", "Expire", "One"])
      expect(after.text()).not.toMatch(/203\.0\.113/)
      expect([on.cti.find(pub(1)).valid_until, on.record()[0].items[0].until]).toEqual([meant, meant])
    })

    it.each<[string, (name: string) => Reply | null, string | undefined]>([
      ["it stays", (name) => (name === "Expire" ? refusal("FUNCTIONAL_ERROR") : null), OWN_DATE],
      ["it can't be read before", (name) => (name === "One" ? down : null), undefined],
      ["it can't be read back", (name) => (name === "One" && on.cti.names().includes("Expire") ? down : null), undefined],
    ])("with a date of the server's own, and %s: says so", async (_, answer, until) => {
      const record = await lose(isDated)
      on.cti.on = answer
      expect(await on.act("check", record)).toBe("undated")
      expect(on.record()[0].items[0]).toMatchObject({ state: "shared" })
      expect(on.record()[0].items[0].until).toBe(until)
    })

    it.each<[string, (i: FakeIndicator) => void, string, string]>([
      ["linked something with it", (i) => (i.links = 1), "undated", "shared"],
      ["changed its text", (i) => (i.description = "Seen by us too"), "undated", "shared"],
      ["marked it in a second way", (i) => i.objectMarking.push({ standard_id: `marking-definition--${id(5)}` }), "undated", "shared"],
      ["gave it another date", (i) => (i.valid_until = "2032-01-01T00:00:00.000Z"), "undated", "shared"],
      ["took its date away", (i) => (i.valid_until = null), "undated", "shared"],
      ["gave it the date it was meant to have", (i) => (i.valid_until = on.record()[0].items[0].ends!), "found", "shared"],
      ["gave it a date of their own and created it too", (i) => (i.valid_until = "2032-01-01T00:00:00.000Z", i.creators.push({ id: OTHER })), "found_kept", "kept"],
    ])("with a date of the server's own, and somebody else %s after it was listed: the date stays", async (_, change, outcome, state) => {
      const record = await lose(isDated)
      let theirs: FakeIndicator | undefined
      on.cti.on = (name) => {
        if (name !== "One" || theirs) return null
        change(on.cti.find(pub(1)))
        theirs = structuredClone(on.cti.find(pub(1)))
        return null
      }
      const after = since()
      expect(await on.act("check", record)).toBe(outcome)
      expect(after.names()).toEqual(["Rights", "Created", "One"])
      expect(on.cti.find(pub(1))).toEqual(theirs)
      expect(on.record()[0].items).toMatchObject([{ state, ref: theirs!.id }])
      expect(on.record()[0].items[0].until).toBe(theirs!.valid_until ?? undefined)
    })
  })

  it.each<[string, Partial<FakeIndicator>]>([
    ["somebody else's", { creators: [{ id: OTHER }] }], ["one of another value", { creators: [{ id: US }], pattern: patternOf(pub(99)) }],
    ["one with more in its pattern", { creators: [{ id: US }], pattern: `${patternOf(pub(1))} OR ${patternOf(pub(99))}` }], ["one of another time", { creators: [{ id: US }], created_at: new Date(Date.now() - 3 * DAY).toISOString() }],
  ])("isn't mixed up with %s", async (_, more) => {
    on = await withBoth({ events: TWO })
    on.cti.on = (name) => (name === "Share" ? down : null)
    await on.to("opencti")
    on.cti.on = null
    const i = on.cti.put({ name: pub(1), pattern: patternOf(pub(1)), ...more })
    expect(await on.act("check", on.record()[0].id)).toBe("absent")
    expect(states()).toEqual({ [pub(1)]: "unknown" })
    expect(on.cti.all.get(i.id)).toEqual(i)
  })
})

describe("a removal", () => {
  it("takes one item or all, by ID only, and out of the trash too", async () => {
    on = await withBoth()
    await on.to("opencti")
    on.cti.trash.push({ id: id(5), main_entity_id: id(6) }) // of something else
    const [s] = on.record()
    const one = s.items.find((i) => i.value === pub(1))!
    const after = since()
    expect(await on.act("remove", s.id, { n: one.n })).toBe("done")
    expect(on.cti.there()).toEqual([pub(2), hash("a")].sort())
    expect(after.names()).toEqual(["Rights", "One", "Remove", "One", "Trash", "Empty", "Trash"])
    expect(states()).toEqual({ [pub(1)]: "removed", [pub(2)]: "shared", [hash("a")]: "shared" })
    expect(await on.act("remove", s.id, { n: one.n })).toBe(404)
    expect(await on.act("remove", s.id)).toBe("done")
    expect(on.cti.there()).toEqual([])
    expect(on.cti.trash).toEqual([{ id: id(5), main_entity_id: id(6) }])
    expect(after.text()).not.toMatch(/203\.0\.113|aaaaaaaa/)
    expect(on.audit().map((a) => [a.action, a.stores])).toEqual([["share", { ip: 2, sha256: 1 }], ["unshare", { ip: 1, sha256: 0 }], ["unshare", { ip: 1, sha256: 1 }]])
    expect(await on.act("retry", s.id)).toBe("done")
    // What was taken back isn't offered again.
    expect(await on.preview()).toMatchObject({ rows: [], left: { removed: 3 } })
  })

  it.each<[string, (i: FakeIndicator) => void]>([
    ["created it too", (i) => i.creators.push({ id: OTHER })], ["linked something with it", (i) => (i.links = 1)], ["changed its text", (i) => (i.description = "Seen by us too")], ["changed its name", (i) => (i.name = "Bot 7")],
    ["changed its pattern", (i) => (i.pattern += " OR [ipv4-addr:value = '203.0.113.99']")], ["marked in another way", (i) => (i.objectMarking = [{ standard_id: `marking-definition--${id(5)}` }])],
    ["marked in a second way", (i) => i.objectMarking.push({ standard_id: `marking-definition--${id(5)}` })], ["took the marking from", (i) => (i.objectMarking = [])], ["gave a marking without an ID", (i) => (i.objectMarking = [{ standard_id: "x" }])],
  ])("leaves what somebody else %s, and says so", async (_, change) => {
    on = await withBoth({ events: TWO })
    await on.to("opencti")
    const theirs = on.cti.find(pub(1))
    change(theirs)
    const after = since()
    expect(await on.act("remove", on.record()[0].id)).toBe("kept")
    expect([...on.cti.all.values()]).toEqual([theirs])
    expect(states()).toEqual({ [pub(1)]: "kept", [pub(2)]: "removed" })
    expect(after.names().filter((n) => n === "Remove")).toHaveLength(1)
    // There is nothing more to do about it, and it still counts as shared there.
    expect(await on.act("remove", on.record()[0].id)).toBe(404)
    expect((await on.preview()).rows.map((r) => [r.value, r.to])).toEqual([[pub(1), ["otx"]]])
  })

  it("leaves it in the trash when that can't be emptied, and asks for no more rights", async () => {
    for (const [what, reply] of [["no right to see it", (name: string) => (name === "Trash" ? refusal("FORBIDDEN_ACCESS") : null)], ["no right to empty it", (name: string) => (name === "Empty" ? refusal("FORBIDDEN_ACCESS") : null)],
      ["not all is listed", (name: string) => (name === "Trash" ? json({ data: { deleteOperations: { edges: [], pageInfo: { hasNextPage: true } } } }) : null)]] as const) {
      on = await withBoth({ events: [ran(pub(1))] })
      await on.to("opencti")
      on.cti.on = reply
      expect(await on.act("remove", on.record()[0].id), what).toBe("trash")
      expect(states(), what).toEqual({ [pub(1)]: "trash" })
      expect(on.cti.trash, what).toHaveLength(1)
      expect((await on.preview()).left, what).toEqual({ removed: 1 })
      await on.close()
    }
  })

  it("is done without a trash", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    on.cti.hasTrash = false
    await on.to("opencti")
    const after = since()
    expect(await on.act("remove", on.record()[0].id)).toBe("done")
    expect(after.names()).toEqual(["Rights", "One", "Remove", "One"])
  })

  it.each<[string, (name: string) => Reply | null, string]>([
    ["an error", (name) => (name === "Remove" ? refusal("FUNCTIONAL_ERROR") : null), "refused"],
    ["a success that isn't one", (name) => (name === "Remove" ? json({ data: { indicatorDelete: on.record()[0].items[0].ref } }) : null), "refused"],
    ["a right that is missing after all", (name) => (name === "Remove" ? refusal("FORBIDDEN_ACCESS") : null), "no_right"],
    ["no answer", (name) => (name === "Remove" ? down : null), "pending"],
    ["another ID", (name) => (name === "Remove" ? json({ data: { indicatorDelete: id(9) } }) : null), "pending"],
    ["no answer to the first question", (name) => (name === "One" ? down : null), "pending"],
    ["no answer about the rights", (name) => (name === "Rights" ? down : null), "pending"],
    ["no way to see TLP:AMBER, so that nothing would seem to be there", (name) => (name === "Rights" ? json({ data: { about: { version: "7.261224.0" }, me: { id: US, capabilities: RIGHTS, allowed_marking: [], effective_confidence_level: { max_confidence: 1 } } } }) : null), "no_right"],
  ])("doesn't count until OpenCTI doesn't have it any more: %s", async (_, reply, outcome) => {
    on = await withBoth({ events: [ran(pub(1))] })
    await on.to("opencti")
    on.cti.on = reply
    const [{ id: record }] = on.record()
    expect(await on.act("remove", record)).toBe(outcome)
    expect(states()).toEqual({ [pub(1)]: "removing" })
    expect(on.cti.there()).toEqual([pub(1)])
    expect(on.audit().map((a) => a.action)).toEqual(["share"])
    on.cti.on = null
    on.restart()
    expect(await on.act("retry", record)).toBe("done")
    expect([on.cti.there(), on.cti.trash]).toEqual([[], []])
    expect(states()).toEqual({ [pub(1)]: "removed" })
  })

  it.each<[string, (i: FakeIndicator) => void, string]>([
    ["as it was created", () => {}, "done"], ["with one more", (i) => i.objectMarking.push({ standard_id: `marking-definition--${id(6)}` }), "kept"],
    ["without the server's own", (i) => i.objectMarking.pop(), "kept"], ["without TLP:AMBER", (i) => i.objectMarking.shift(), "kept"],
  ])("knows the markings that the server added when it was created: %s", async (_, change, outcome) => {
    on = await withBoth({ events: [ran(pub(1))] })
    on.cti.on = (name, { variables }) => {
      if (name !== "Share") return null
      const i = on.cti.add(variables.input as Record<string, unknown>)
      i.objectMarking.push({ standard_id: `marking-definition--${id(5)}` })
      return json({ data: { indicatorAdd: { ...i, numberOfConnectedElement: 2 } } })
    }
    expect(await on.to("opencti")).toEqual({ opencti: { ...NONE, shared: 1 } })
    change(on.cti.find(pub(1)))
    on.restart()
    expect(await on.act("remove", on.record()[0].id)).toBe(outcome)
    expect(on.cti.there()).toEqual(outcome === "done" ? [] : [pub(1)])
  })

  it("that isn't done yet counts for OTX too: it isn't offered there, and not shared from an older preview", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    await on.to("opencti")
    const before = await on.preview()
    expect(before.rows.map((r) => r.to)).toEqual([["otx"]])
    on.cti.on = (name) => (name === "Remove" ? down : null)
    expect(await on.act("remove", on.record()[0].id)).toBe("pending")
    expect((await on.confirm(before, { to: "otx" })).status).toBe(409)
    expect(await on.preview()).toMatchObject({ rows: [], left: { removed: 1 } })
    expect(on.server.created()).toEqual([])
  })

  describe("of what OpenCTI doesn't show any more", () => {
    const start = async () => {
      on = await withBoth({ events: [ran(pub(1))] })
      await on.to("opencti")
      const [{ id: record, items: [{ ref }] }] = on.record()
      return { record, ref: ref! }
    }
    /** As if it was hidden from this user, or somebody else had deleted it: to this user both look the same. */
    const hide = () => on.cti.all.clear()

    it.each<[string, (name: string) => Reply | null]>([
      ["nothing in our trash", () => null],
      ["no right to see the trash", (name) => (name === "Trash" ? refusal("FORBIDDEN_ACCESS") : null)],
      ["not all of the trash is listed", (name) => (name === "Trash" ? json({ data: { deleteOperations: { edges: [], pageInfo: { hasNextPage: true } } } }) : null)],
    ])("doesn't count as removed, and says so: %s", async (_, reply) => {
      const { record, ref } = await start()
      hide()
      on.cti.on = reply
      const after = since()
      expect(await on.act("remove", record)).toBe("unseen")
      expect(after.names()).toEqual(["Rights", "One", "Trash"])
      expect((await on.shares())[0].items).toMatchObject([{ state: "unseen", ref }])
      expect(on.audit().map((a) => a.action)).toEqual(["share"])
      expect(await on.act("remove", record)).toBe(404)
      expect((await on.preview()).rows.map((r) => [r.value, r.to])).toEqual([[pub(1), ["otx"]]])
    })

    it("doesn't count as removed on a server without a trash either", async () => {
      const { record } = await start()
      on.cti.hasTrash = false
      hide()
      const after = since()
      expect(await on.act("remove", record)).toBe("unseen")
      expect(after.names()).toEqual(["Rights", "One"])
    })

    it("is removed when it lies in our own trash", async () => {
      const { record, ref } = await start()
      hide()
      on.cti.trash.push({ id: id(5), main_entity_id: ref })
      on.cti.on = (name) => (name === "Trash" ? down : null)
      expect(await on.act("remove", record)).toBe("pending")
      expect(states()).toEqual({ [pub(1)]: "removing" })
      on.cti.on = null
      expect(await on.act("retry", record)).toBe("done")
      expect([on.cti.trash, states()]).toEqual([[], { [pub(1)]: "removed" }])
    })

    it.each([false, true])("is removed when we asked for that and the answer was lost (purged since: %s)", async (isPurged) => {
      const { record, ref } = await start()
      on.cti.hasTrash = false
      on.cti.on = (name) => {
        if (name !== "Remove") return null
        expect(on.record()[0].items).toMatchObject([{ ref, asked: true }]) // before it was sent
        hide()
        return down
      }
      expect(await on.act("remove", record)).toBe("pending")
      on.cti.on = null
      on.restart()
      if (isPurged) {
        on.saveLists({ ips: [pub(1)] })
        expect(await on.purge()).toMatchObject({ opencti: "removed" })
        expect(on.record()[0]).toMatchObject({ purged: 1, pending: [], kept: 0 })
      } else {
        expect(await on.act("retry", record)).toBe("done")
        expect(states()).toEqual({ [pub(1)]: "removed" })
      }
    })

    it.each<[string, (ref: string) => void, (name: string) => Reply | null, string]>([
      ["isn't in our trash", () => {}, () => null, "unseen"],
      ["is in our trash", (ref) => on.cti.trash.push({ id: id(5), main_entity_id: ref }), () => null, "done"],
      ["can't be told, for not all of the trash is listed", () => {}, (name) => (name === "Trash" ? json({ data: { deleteOperations: { edges: [], pageInfo: { hasNextPage: true } } } }) : null), "unseen"],
      ["can't be told without a right to see the trash", () => {}, (name) => (name === "Trash" ? refusal("FORBIDDEN_ACCESS") : null), "unseen"],
    ])("with a trash, a lost answer alone is no proof: it %s", async (_, change, reply, outcome) => {
      const { record, ref } = await start()
      on.cti.on = (name) => (name === "Remove" ? down : null)
      expect(await on.act("remove", record)).toBe("pending")
      hide()
      change(ref)
      on.cti.on = reply
      expect(await on.act("retry", record)).toBe(outcome)
      expect(states()).toEqual({ [pub(1)]: outcome === "done" ? "removed" : outcome })
      expect(on.cti.trash).toEqual([])
      expect(on.audit().map((a) => a.action)).toEqual(outcome === "done" ? ["share", "unshare"] : ["share"])
    })

    it("is removed when OpenCTI said so and emptied its trash, and only that last answer was lost", async () => {
      const { record } = await start()
      on.cti.on = (name) => (name === "Empty" ? (on.cti.trash.splice(0), down) : null)
      expect(await on.act("remove", record)).toBe("pending")
      on.cti.on = null
      on.restart()
      const after = since()
      expect(await on.act("retry", record)).toBe("done")
      expect(after.names()).toEqual(["Rights", "Trash"])
      expect(states()).toEqual({ [pub(1)]: "removed" })
    })

    it.each<[string, (name: string) => Reply | null | void, string]>([
      ["OpenCTI refused that", (name) => (name === "Remove" ? refusal("FUNCTIONAL_ERROR") : null), "refused"],
      ["the token wasn't allowed to", (name) => (name === "Remove" ? refusal("FORBIDDEN_ACCESS") : null), "no_right"],
      ["OpenCTI said so, but it was still there", (name) => (name === "Remove" ? json({ data: { indicatorDelete: on.record()[0].items[0].ref } }) : null), "refused"],
      ["there were too many requests", (name) => (name === "Remove" ? json({}, 429) : null), "pending"],
      ["that was never sent", (name) => (name === "One" ? fs.writeFileSync(on.file("owner-identifiers.json"), "{") : null), "pending"],
    ])("doesn't count as removed because we once asked for it: %s", async (_, reply, outcome) => {
      const { record } = await start()
      on.cti.on = reply
      expect(await on.act("remove", record)).toBe(outcome)
      expect(on.record()[0].items[0]).toMatchObject({ state: "removing" })
      expect(on.record()[0].items[0]).not.toHaveProperty("asked")
      on.cti.on = null
      on.saveLists({})
      on.restart()
      hide()
      expect(await on.act("retry", record)).toBe("unseen")
    })
  })

  it("goes on with the trash when the answer to that was lost", async () => {
    on = await withBoth({ events: [ran(pub(1))] })
    await on.to("opencti")
    const [{ id: record }] = on.record()
    on.cti.on = (name) => (name === "Empty" ? down : null)
    expect(await on.act("remove", record)).toBe("pending")
    expect(on.cti.there()).toEqual([])
    on.cti.on = null
    const after = since()
    expect(await on.act("retry", record)).toBe("done")
    expect(after.names()).toEqual(["Rights", "Trash", "Empty", "Trash"])
    expect(on.cti.trash).toEqual([])
  })
})

describe("another server or another user", () => {
  it.each<[string, object]>([["another server", { address: "https://203.0.113.160" }], ["another user", { sharing: { user: id(7), blocks: [], canDelete: true } }], ["a server that wasn't tested", { sharing: null }]])("%s gets nothing that is meant for the first", async (_, more) => {
    on = await withBoth({ events: TWO })
    createdBut(down, pub(2))
    await on.to("opencti")
    on.cti.on = null
    const [{ id: record }] = on.record()
    await on.set(more)
    const after = since()
    for (const action of ["remove", "retry", "check"]) expect(await on.act(action, record), action).toBe("other_server")
    expect(after.names()).toEqual([])
    expect((await on.shares())[0]).toMatchObject({ otherServer: true, stuck: true })
    expect(on.cti.there()).toEqual([pub(1), pub(2)])
    // With the first one again, it goes on.
    await on.set()
    expect((await on.shares())[0]).not.toHaveProperty("otherServer")
    expect(await on.act("retry", record)).toBe("done")
    expect(on.cti.there()).toEqual([pub(2)])
  })

  it("has the record deleted only when the owner says so after the warning, and only then", async () => {
    on = await withBoth({ events: TWO })
    await on.to("opencti")
    const [{ id: record }] = on.record()
    expect(await on.act("forget", record, { anyway: true })).toBe(404) // all is well with it
    const { client } = await on.load()
    client.removeServer()
    expect((await on.shares())[0]).toMatchObject({ otherServer: true, stuck: true, items: [{ value: pub(1) }, { value: pub(2) }] })
    for (const anyway of [undefined, false, "true", 1]) expect(await on.act("forget", record, { anyway })).toBe(404)
    expect(on.record()).toHaveLength(1)
    expect(await on.act("forget", record, { anyway: true })).toBe(200)
    expect(on.record()).toEqual([])
    expect(on.cti.there()).toEqual([pub(1), pub(2)])
  })

  it("isn't told by an address in the record", async () => {
    on = await withBoth({ events: TWO })
    await on.to("opencti")
    for (const secret of [new URL(SERVER).host, US]) expect(on.own.read("shared-opencti.json")).not.toContain(secret)
    await on.to("opencti")
    expect(new Set(on.record().map((s) => s.account)).size).toBe(on.record().length)
  })
})

describe("a purge", () => {
  const listIp = (ip = pub(1)) => on.saveLists({ ips: [ip] })

  it.each<[string, string, () => void]>([
    ["an address", pub(1), () => listIp()],
    ["a hash", hash("a"), () => fs.writeFileSync(on.file("own.purge.yaml"), `strings:\n  - ${hash("A")}\n`)],
  ])("has OpenCTI remove by ID what was shared, and keeps no value: %s", async (_, value, list) => {
    on = await withBoth()
    await on.to("opencti")
    list()
    const after = since()
    const r = await on.purge()
    expect(r).toMatchObject({ opencti: "removed", shared: "none" })
    expect(r.found).toBeGreaterThan(0)
    expect(on.cti.there()).not.toContain(value)
    expect(on.cti.trash).toEqual([])
    expect(stored()).not.toContain(value)
    expect(on.record()[0]).toMatchObject({ purged: r.found, pending: [], lost: [] })
    expect(after.text()).not.toMatch(/203\.0\.113|aaaaaaaaaaaaaaaaa/)
  })

  it("takes the files of an address along, and tells both services", async () => {
    on = await withBoth({ events: [ran(pub(1)), ran(pub(2)), dropped(pub(1), hash("a")), dropped(pub(2), hash("a"))] })
    await on.to("both")
    listIp(pub(2))
    expect(await on.purge()).toMatchObject({ found: 4, opencti: "removed", shared: "removed" })
    expect(on.cti.there()).toEqual([pub(1)])
    expect(stored()).not.toMatch(new RegExp(`${pub(2)}|${hash("a")}`))
  })

  it("is done although OpenCTI is down: only IDs stay, to try again", async () => {
    on = await withBoth()
    await on.to("both")
    listIp()
    on.cti.first = down
    expect(await on.purge()).toMatchObject({ opencti: "pending", shared: "removed" })
    expect(stored()).not.toContain(pub(1))
    const [s] = await on.shares()
    expect(s).toMatchObject({ purged: 2, pending: 2, unclear: 0 })
    on.cti.first = null
    on.restart()
    expect(await on.act("retry", s.id)).toBe("done")
    expect(on.cti.there()).toEqual([pub(2)])
    expect(await on.purge()).toMatchObject({ found: 0, opencti: "none" })
  })

  it("says what stays there: used by others, or in the trash", async () => {
    on = await withBoth({ events: TWO })
    await on.to("opencti")
    on.cti.find(pub(1)).links = 1
    on.cti.on = (name) => (name === "Empty" ? refusal("FORBIDDEN_ACCESS") : null)
    on.saveLists({ ips: [pub(1), pub(2)] })
    expect(await on.purge()).toMatchObject({ found: 2, opencti: "left" })
    expect(on.record()[0]).toMatchObject({ items: [], purged: 2, pending: [], kept: 1, trash: 1 })
    expect(stored()).not.toContain("203.0.113")
  })

  it.each<[string, () => void, string, object]>([
    ["others have used it", () => (on.cti.find(pub(1)).links = 1), "kept", { kept: 1, trash: 0 }],
    ["it is in the trash", () => (on.cti.on = (name) => (name === "Empty" ? refusal("FORBIDDEN_ACCESS") : null)), "trash", { kept: 0, trash: 1 }],
    ["it can't be seen any more", () => void on.cti.all.delete(on.cti.find(pub(1)).id), "unseen", { kept: 1, trash: 0 }],
  ])("says so when something is purged that was known to stay there: %s", async (_, change, state, counts) => {
    on = await withBoth({ events: TWO })
    await on.to("opencti")
    change()
    const [{ id: record, items }] = on.record()
    expect(await on.act("remove", record, { n: items.find((i) => i.value === pub(1))!.n })).toBe(state)
    listIp()
    const after = since()
    expect(await on.purge()).toMatchObject({ found: 1, opencti: "left" })
    expect(after.names()).toEqual([]) // there is nothing to ask for
    expect(on.record()[0]).toMatchObject({ purged: 1, pending: [], ...counts })
    // The next purge is told of its own only.
    on.cti.on = null
    on.saveLists({ ips: [pub(1), pub(2)] })
    expect(await on.purge()).toMatchObject({ found: 1, opencti: "removed" })
  })

  it("needs the server it was shared with", async () => {
    on = await withBoth({ events: TWO })
    await on.to("opencti")
    await on.set({ sharing: { user: id(7), blocks: [], canDelete: true } })
    listIp()
    expect(await on.purge()).toMatchObject({ opencti: "other_server" })
    expect(stored()).not.toContain(pub(1))
    expect(on.cti.there()).toEqual([pub(1), pub(2)])
  })

  it.each([false, true])("covers an address while it is sent (OpenCTI's answer is lost: %s)", async (isLost) => {
    on = await withBoth({ events: TWO })
    let answer = () => {}
    on.cti.on = (name, { variables }) => {
      if (name !== "Share") return null
      const i = on.cti.add(variables.input as Record<string, unknown>)
      return (req, res) => void (answer = () => (isLost ? down : json({ data: { indicatorAdd: { ...i, numberOfConnectedElement: 1 } } }))(req, res))
    }
    const shared = on.to("opencti")
    await until(() => on.cti.all.size > 0, "the indicator")
    listIp()
    const purged = on.purge()
    await until(() => !on.own.read("shared-opencti.json").includes(pub(1)), "the purge of the record")
    expect(on.record()[0]).toMatchObject({ purged: 1, items: [], lost: [{ mark: expect.stringMatching(/^[\w-]{43}$/) }] })
    answer()
    expect(await shared).toMatchObject({ opencti: isLost ? { unknown: 1, stopped: "unsure" } : { shared: 1, stopped: "changed" } })
    expect(await purged).toMatchObject({ found: 1, opencti: isLost ? "pending" : "removed" })
    if (isLost) {
      on.cti.on = null
      on.restart()
      expect(await on.act("check", on.record()[0].id)).toBe("found")
    }
    expect([on.cti.there(), on.cti.trash]).toEqual([[], []])
    expect(on.record()[0]).toMatchObject({ purged: 1, pending: [], lost: [] })
    expect(stored()).not.toContain(pub(1))
  })

  describe("of what has an unclear result", () => {
    const start = async (create: boolean) => {
      on = await withBoth({ events: TWO })
      if (create) createdBut(down)
      else on.cti.on = (name) => (name === "Share" ? down : null)
      await on.to("opencti")
      on.cti.on = null
      listIp()
      expect(await on.purge()).toMatchObject({ found: 1, opencti: "pending" })
      expect(stored()).not.toContain(pub(1))
      const [s] = await on.shares()
      expect(s).toMatchObject({ purged: 1, unclear: 1, items: [] })
      expect(s).not.toHaveProperty("stuck")
      return s.id
    }

    it("removes just that, whatever else this user created", async () => {
      const record = await start(true)
      const mine = on.cti.put({ name: pub(77), pattern: patternOf(pub(77)), description: "Source of hostile activity", creators: [{ id: US }] })
      expect(await on.act("check", record)).toBe("found")
      expect([...on.cti.all.keys()]).toEqual([mine.id])
      expect(on.record()[0]).toMatchObject({ purged: 1, pending: [], lost: [] })
    })

    it("removes it without TLP:AMBER too", async () => {
      const record = await start(true)
      on.cti.find(pub(1)).objectMarking = []
      expect(await on.act("check", record)).toBe("found")
      expect([on.cti.there(), on.cti.trash]).toEqual([[], []])
      expect(on.record()[0]).toMatchObject({ purged: 1, pending: [], lost: [], kept: 0 })
    })

    it.each<[string, (i: FakeIndicator) => void, string]>([
      ["others created it too", (i) => i.creators.push({ id: OTHER }), "found_kept"],
      ["others have used it", (i) => (i.links = 1), "kept"],
    ])("notes that it is there and stays, when %s", async (_, change, outcome) => {
      const record = await start(true)
      change(on.cti.find(pub(1)))
      on.ageOpencti(11 * MINUTES)
      const after = since()
      expect(await on.act("check", record)).toBe(outcome)
      expect(after.names()).not.toContain("Remove")
      expect(on.cti.there()).toEqual([pub(1)])
      expect((await on.shares())[0]).toMatchObject({ purged: 1, pending: 0, unclear: 0, kept: 1 })
      expect(stored()).not.toContain(pub(1))
    })

    it("takes nothing else for it when it isn't there", async () => {
      const record = await start(false)
      // One just like ours, but of another value: before, it was only counted.
      const mine = on.cti.put({ name: pub(77), pattern: patternOf(pub(77)), description: "Source of hostile activity", creators: [{ id: US }] })
      expect(await on.act("check", record)).toBe("absent")
      expect(on.record()[0].lost).toHaveLength(1)
      on.ageOpencti(11 * MINUTES)
      expect(await on.act("check", record)).toBe("absent")
      expect(on.record()[0].lost).toEqual([])
      expect([...on.cti.all.keys()]).toEqual([mine.id])
    })

    it("takes nothing for it without a mark, and lets the owner drop the record after a warning", async () => {
      on = await withBoth({ events: TWO })
      createdBut(down)
      await on.to("opencti")
      on.cti.on = null
      const key = on.own.read("shared.key")
      fs.writeFileSync(on.file("shared.key"), "damaged")
      listIp()
      expect(await on.purge()).toMatchObject({ found: 1, opencti: "other_server" })
      expect(on.record()[0].lost).toEqual([{ n: 0, mark: null }])
      fs.writeFileSync(on.file("shared.key"), key)
      const [{ id: record }] = on.record()
      on.ageOpencti(11 * MINUTES)
      expect(await on.act("check", record)).toBe("unlike")
      expect(on.record()[0].lost).toHaveLength(1)
      expect(on.cti.there()).toEqual([pub(1)])
      expect((await on.shares())[0]).toMatchObject({ stuck: true })
      expect(await on.act("forget", record)).toBe(404)
      expect(await on.act("forget", record, { anyway: true })).toBe(200)
      expect(on.record()).toEqual([])
    })
  })

  describe("and the turns of the two services", () => {
    /** OpenCTI doesn't answer this request until it is told to. Whether it has come, and what lets it go on. */
    const hold = (which: string, reply: (asked: Parameters<NonNullable<typeof on.cti.on>>[1]) => object) => {
      const held = { isHere: false, go: () => {} }
      on.cti.on = (name, asked) => {
        if (name !== which || held.isHere) return null
        held.isHere = true
        return (req, res) => void (held.go = () => json({ data: reply(asked) })(req, res))
      }
      return held
    }
    const holdShare = () => hold("Share", ({ variables }) => ({ indicatorAdd: { ...on.cti.add(variables.input as Record<string, unknown>), numberOfConnectedElement: 1 } }))
    const holdExisting = () => hold("Existing", () => ({ indicators: { edges: [] } }))
    /** What was in the pulses that are there. */
    const atOtx = () => [...on.server.all.values()].flatMap((p) => p.indicators.map((i) => i.indicator)).sort()

    it("OpenCTI being slow doesn't hold up a removal from OTX", async () => {
      on = await withBoth({ events: TWO })
      await on.to("otx")
      const held = holdShare()
      let isDone = false
      const shared = on.to("opencti").finally(() => (isDone = true))
      await until(() => held.isHere, "the request")
      expect((await on.post<{ outcome: string }>({ action: "remove", id: on.ledger()[0].id })).body.outcome).toBe("done")
      expect(atOtx()).toEqual([])
      expect(isDone).toBe(false)
      held.go()
      // What was taken back from OTX meanwhile doesn't go to OpenCTI any more.
      expect(await shared).toEqual({ opencti: { ...NONE, shared: 1, left: 1, stopped: "changed" } })
      expect(on.cti.added()).toEqual([pub(1)])
    })

    it.each([false, true])("what is taken back from OTX while OpenCTI is asked for it isn't created there (OTX is down: %s)", async (isDown) => {
      on = await withBoth({ events: [ran(pub(1))] })
      await on.to("otx")
      const held = holdExisting()
      const shared = on.to("opencti")
      await until(() => held.isHere, "the question")
      if (isDown) on.server.first = () => down
      expect((await on.post<{ outcome: string }>({ action: "remove", id: on.ledger()[0].id })).body.outcome).toBe(isDown ? "pending" : "done")
      held.go()
      expect(await shared).toEqual({ opencti: { ...NONE, left: 1, stopped: "changed" } })
      expect([on.cti.added(), on.record()]).toEqual([[], []])
    })

    it("a removal that finds out during a purge that something stays doesn't hide that from it", async () => {
      on = await withBoth({ events: TWO })
      await on.to("opencti")
      on.cti.find(pub(1)).links = 1
      const [{ id: record, items }] = on.record()
      const { n, ref } = items.find((i) => i.value === pub(1))!
      const held = hold("One", () => ({ indicator: { ...on.cti.find(pub(1)), numberOfConnectedElement: 2 } }))
      const removed = on.act("remove", record, { n })
      await until(() => held.isHere, "the removal")
      const [{ purgeOpencti }, { removePurgedOpencti }, { ownOf }] = await Promise.all([import("@/lib/server/share/opencti-ledger"), import("@/lib/server/share/opencti"), import("@/lib/server/purge-stores")])
      purgeOpencti(ownOf({ ips: [pub(1)], usernames: [], userAgents: [], strings: [] }))
      expect(on.record()[0]).toMatchObject({ purged: 1, pending: [{ ref }], kept: 0 })
      held.go()
      expect(await removed).toBe("kept")
      expect(on.record()[0]).toMatchObject({ pending: [], kept: 1 })
      expect(await removePurgedOpencti()).toBe("left")
      expect(await removePurgedOpencti()).toBe("none")
    })

    it.each([false, true])("a purge doesn't say that something was removed when the owner drops its record meanwhile (another record is removed: %s)", async (isMore) => {
      on = await withBoth({ events: isMore ? TWO : [ran(pub(1))] })
      createdBut(down)
      await on.to("opencti")
      on.cti.on = null
      if (isMore) await on.to("opencti")
      const [{ id: record }] = on.record()
      const [{ purgeOpencti }, { removePurgedOpencti, openctiForget }, { ownOf }] = await Promise.all([import("@/lib/server/share/opencti-ledger"), import("@/lib/server/share/opencti"), import("@/lib/server/purge-stores")])
      // Without a mark of what was purged, the record can be dropped.
      const key = on.own.read("shared.key")
      fs.writeFileSync(on.file("shared.key"), "damaged")
      purgeOpencti(ownOf({ ips: [pub(1), pub(2)], usernames: [], userAgents: [], strings: [] }))
      fs.writeFileSync(on.file("shared.key"), key)
      await openctiForget(record, true)
      expect(on.record()).toHaveLength(isMore ? 1 : 0)
      expect(await removePurgedOpencti()).toBe("left")
      expect(on.record().map((s) => s.pending)).toEqual(isMore ? [[]] : [])
      expect(on.cti.there()).toEqual([pub(1)])
      expect(await removePurgedOpencti()).toBe("none")
    })

    it("a purge says that something stays when the owner drops its record meanwhile", async () => {
      on = await withBoth({ events: [ran(pub(1))] })
      await on.to("opencti")
      on.cti.find(pub(1)).links = 1
      const [{ id: record }] = on.record()
      expect(await on.act("remove", record)).toBe("kept")
      const [{ purgeOpencti }, { removePurgedOpencti, openctiForget }, { ownOf }] = await Promise.all([import("@/lib/server/share/opencti-ledger"), import("@/lib/server/share/opencti"), import("@/lib/server/purge-stores")])
      purgeOpencti(ownOf({ ips: [pub(1)], usernames: [], userAgents: [], strings: [] }))
      expect(on.record()[0]).toMatchObject({ purged: 1, pending: [], lost: [], kept: 1 })
      // Without the server, the record can be dropped.
      ;(await on.load()).client.removeServer()
      await openctiForget(record, true)
      expect(on.record()).toEqual([])
      expect(await removePurgedOpencti()).toBe("left")
      expect(on.cti.there()).toEqual([pub(1)])
      expect(await removePurgedOpencti()).toBe("none")
    })

    it("a share to both waits for each, and a second one doesn't share anything twice", async () => {
      on = await withBoth({ events: TWO })
      const held = holdShare()
      const [a, b] = [await on.preview(), await on.preview()]
      const first = on.confirm(a, { to: "both" })
      await until(() => held.isHere, "the request")
      expect(atOtx()).toEqual([pub(1), pub(2)]) // that part is done
      const second = on.confirm(b, { to: "both" })
      await until(() => on.otx.seen.filter((r) => r.url === "/api/v1/users/me").length > 1, "the second share")
      held.go()
      expect((await first).body).toEqual({ result: "shared", opencti: { ...NONE, shared: 2 } })
      expect((await second).body).toMatchObject({ error: expect.any(String) })
      expect(on.server.created()).toHaveLength(1)
      expect([on.cti.added(), on.cti.there()]).toEqual([[pub(1), pub(2)], [pub(1), pub(2)]])
    })

    it("a purge during a share to both removes it from both, and nothing of it goes out afterwards", async () => {
      on = await withBoth({ events: TWO })
      const held = holdExisting()
      const shared = on.to("both")
      await until(() => held.isHere, "the request")
      on.saveLists({ ips: [pub(1), pub(2)] })
      const purged = on.purge()
      await until(() => !atOtx().length, "the removal from OTX") // it doesn't wait for OpenCTI
      held.go()
      expect(await shared).toEqual({ result: "shared", opencti: { ...NONE, left: 2, stopped: "changed" } })
      expect(await purged).toMatchObject({ shared: "removed", opencti: "none" })
      expect(on.cti.added()).toEqual([])
      expect(stored()).not.toContain("203.0.113")
    })

    it("two purges in a row each say what came of theirs", async () => {
      on = await withBoth({ events: TWO })
      await on.to("both")
      const held = hold("Rights", () => ({}))
      listIp()
      const first = on.purge()
      await until(() => held.isHere, "the first purge")
      await until(() => !atOtx().includes(pub(1)), "the removal from OTX")
      on.saveLists({ ips: [pub(1), pub(2)] })
      const { body: p } = await on.own.post<{ token: string; rows: unknown[] }>("/api/purge", { action: "preview" })
      const second = on.own.post<object>("/api/purge", { action: "confirm", previewToken: p.token, selected: p.rows.map((_, i) => i) })
      held.go() // without the rights in it
      expect(await first).toMatchObject({ shared: "removed", opencti: "pending" })
      expect((await second).body).toMatchObject({ shared: "removed", opencti: "removed" })
      expect([atOtx(), on.cti.there(), on.cti.trash]).toEqual([[], [], []])
    })
  })

  it("goes over the text of a damaged record", async () => {
    on = await withBoth({ events: TWO })
    fs.writeFileSync(on.file("shared-opencti.json"), `{"shares":[{"value":"${pub(1)}"`)
    listIp()
    expect(await on.purge()).toMatchObject({ found: 1 })
    expect(stored()).not.toContain(pub(1))
    expect(on.own.read("shared-opencti.json")).toContain("shares")
    expect(on.seen).toEqual([])
  })
})
