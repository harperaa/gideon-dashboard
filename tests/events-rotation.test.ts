// The log and its newest rotated file are read as one, whatever a rotation is doing.
// Documentation IPs only.
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { gzipSync } from "node:zlib"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GideonEvent } from "@/lib/types"
import { buildMatcher, processLogs } from "@/lib/purge/core"

let dir: string
let log: string
let old: string

const T0 = Date.now() - 3600_000
let clock = 0
/** Each is a second after the one before. */
const line = (id: string, over: Partial<GideonEvent> = {}) =>
  JSON.stringify({
    event: { DateTime: new Date(T0 + 1000 * ++clock).toISOString().replace(/\.\d+Z$/, "Z"), Protocol: "SSH", Status: "Stateless", Msg: "New SSH Login Attempt", ID: id, SourceIp: "192.0.2.10", User: "root", Password: "example", Command: "", Description: "SSH", Handler: "", ...over },
    level: "info",
    msg: "New Event",
  }) + "\n"
const lines = (...ids: string[]) => ids.map((id) => line(id)).join("")
/** What gideon writes when it starts. */
const BANNER = "gideon\nListening on port 22\n"
const MINE = "203.0.113.7"
const purge = () => processLogs(log, buildMatcher({ ips: [MINE], usernames: [], userAgents: [], strings: [] }), "apply", { quietMs: 40, waitMs: 20 })

async function setup(env: Record<string, string> = {}) {
  const all = { GIDEON_LOG_FILE: log, GIDEON_DEMO: "true", GIDEON_SERVICES_DIR: path.join(dir, "services"), DASHBOARD_DATA_DIR: dir, ...env }
  for (const [k, v] of Object.entries(all)) vi.stubEnv(k, v)
  vi.resetModules()
  const mod = await import("@/lib/server/events")
  mod.invalidateEventsCache()
  const ids = async () => (await mod.loadEvents()).events.map((e) => e.ID).reverse()
  const events = async () => (await mod.loadEvents()).events
  const dataFrom = async () => (await mod.loadEvents()).dataFrom
  let replaced = 0
  mod.whenLogReplaced("test", () => void replaced++)
  return { ...mod, ids, events, dataFrom, replaced: () => replaced }
}
/** The same as a first read gives. */
async function expectFresh(s: Awaited<ReturnType<typeof setup>>, ids: string[]) {
  expect(await s.ids()).toEqual(ids)
  s.invalidateEventsCache()
  expect(await s.ids()).toEqual(ids)
}

beforeEach(async () => {
  clock = 0
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "events-rotation-"))
  log = path.join(dir, "gideon.log")
  old = `${log}.1`
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

describe("copy and truncate", () => {
  // Read at each step, or only at some of them: every rotation is looked at in a different moment.
  const STEPS = ["before", "gone", "mid-copy", "copied", "emptied", "first lines", "more"] as const
  it.each([
    ["at every step", [...STEPS]],
    ["before and long after", ["before", "more"]],
    ["in the middle of the copy", ["before", "mid-copy", "emptied", "more"]],
    ["only once it is copied", ["copied", "first lines"]],
    ["for the first time in the middle of the copy", ["mid-copy", "copied", "emptied"]],
  ] as [string, (typeof STEPS)[number][]][])("has each event once, looked at %s", async (_, looks) => {
    await fs.writeFile(old, BANNER + lines("a", "b"))
    const live = BANNER + lines("c", "d", "e")
    await fs.writeFile(log, live)
    const s = await setup()
    const step = async (name: (typeof STEPS)[number], ids: string[]) => {
      if (looks.includes(name)) expect([name, await s.ids()]).toEqual([name, ids])
    }
    await step("before", ["a", "b", "c", "d", "e"])
    await fs.writeFile(`${log}.2.gz`, gzipSync(await fs.readFile(old)))
    await fs.rm(old)
    await step("gone", ["c", "d", "e"])
    const at = live.indexOf('"ID":"d"')
    await fs.writeFile(old, live.slice(0, at))
    await step("mid-copy", ["c", "d", "e"])
    await fs.appendFile(old, live.slice(at))
    await step("copied", ["c", "d", "e"])
    await fs.truncate(log, 0)
    await step("emptied", ["c", "d", "e"])
    await fs.appendFile(log, lines("f"))
    await step("first lines", ["c", "d", "e", "f"])
    await fs.appendFile(log, lines("g", "h", "i", "j", "k"))
    await step("more", ["c", "d", "e", "f", "g", "h", "i", "j", "k"])
    await expectFresh(s, ["c", "d", "e", "f", "g", "h", "i", "j", "k"])
  })

  it("uses the parsed events again, also those that came after the last look", async () => {
    await fs.writeFile(log, lines("a", "b"))
    const s = await setup()
    const before = await s.events()
    const index = {}
    s.derivedFromEvents.set("test", index)
    await fs.appendFile(log, lines("c"))
    await fs.copyFile(log, old)
    await fs.truncate(log, 0)
    await fs.appendFile(log, lines("d"))
    const after = await s.events()
    expect(after.map((e) => e.ID)).toEqual(["d", "c", "b", "a"])
    expect(after.slice(2)).toEqual(before)
    expect(after[3]).toBe(before[1])
    // Nothing was let go, so what was made from them goes on too.
    expect([s.replaced(), s.derivedFromEvents.get("test")]).toEqual([0, index])
  })

  it("gives the same array when only the file changed that the events are in", async () => {
    await fs.writeFile(log, lines("a", "b"))
    const s = await setup()
    const before = await s.events()
    await fs.copyFile(log, old)
    expect(await s.events()).toBe(before)
    await fs.truncate(log, 0)
    expect(await s.events()).toBe(before)
  })

  it("follows a second rotation, and lets go of what is in neither file any more", async () => {
    await fs.writeFile(log, lines("a"))
    const s = await setup()
    await s.ids()
    for (const [next, ids] of [["b", ["a", "b"]], ["c", ["b", "c"]], ["d", ["c", "d"]]] as const) {
      await fs.copyFile(log, old)
      await fs.truncate(log, 0)
      await fs.appendFile(log, lines(next))
      expect(await s.ids()).toEqual(ids)
    }
    expect(s.replaced()).toBe(2)
    // Two between two looks.
    await fs.writeFile(old, lines("x"))
    await fs.writeFile(log, lines("y"))
    await expectFresh(s, ["x", "y"])
  })

  it("loses what the rotation lost, and nothing else", async () => {
    await fs.writeFile(log, lines("a", "b"))
    const s = await setup()
    await fs.copyFile(log, old)
    await fs.appendFile(log, lines("late"))
    expect(await s.ids()).toEqual(["a", "b", "late"])
    await fs.truncate(log, 0)
    expect(await s.ids()).toEqual(["a", "b"])
  })

  it("reads again when the live file is emptied while it is read", async () => {
    await fs.writeFile(log, lines("a", "b", "c"))
    const s = await setup()
    const open = fs.open.bind(fs)
    let done = false
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args)
      if (!done && args[0] === old) {
        done = true
        await fs.copyFile(log, old)
        await fs.truncate(log, 0)
      }
      return handle
    })
    // There is no rotated file yet, so the first try finds none to open.
    await fs.writeFile(old, "")
    expect(await s.ids()).toEqual(["a", "b", "c"])
    expect(done).toBe(true)
  })
})

describe("rename and create", () => {
  it("goes on with the renamed file, to which gideon still writes for a moment", async () => {
    const first = lines("a")
    const b = line("b")
    await fs.writeFile(log, first + b.slice(0, 40))
    const s = await setup()
    expect(await s.ids()).toEqual(["a"])
    const [a] = await s.events()
    await fs.rename(log, old)
    expect(await s.ids()).toEqual(["a"]) // no demo data, though there is no live file
    await fs.appendFile(old, b.slice(40))
    expect(await s.ids()).toEqual(["a", "b"])
    await fs.writeFile(log, "")
    expect(await s.ids()).toEqual(["a", "b"])
    await fs.appendFile(old, lines("c"))
    await fs.appendFile(log, lines("d"))
    expect(await s.ids()).toEqual(["a", "b", "c", "d"])
    expect((await s.events())[3]).toBe(a)
    expect(s.replaced()).toBe(0)
  })

  it("isn't confused by a rename between opening the two files", async () => {
    await fs.writeFile(old, lines("a"))
    await fs.writeFile(log, lines("b"))
    const s = await setup()
    const open = fs.open.bind(fs)
    let done = false
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      if (!done && args[0] === old) {
        done = true
        await fs.rename(log, old)
        await fs.writeFile(log, lines("c"))
      }
      return open(...args)
    })
    expect(await s.ids()).toEqual(["b", "c"])
  })
})

describe("two files that look alike", () => {
  it("are not taken for a copy because of what gideon writes at each start", async () => {
    await fs.writeFile(old, BANNER + lines("a"))
    await fs.writeFile(log, BANNER)
    const s = await setup()
    expect(await s.ids()).toEqual(["a"])
    await fs.appendFile(log, lines("b"))
    await expectFresh(s, ["a", "b"])
  })

  it("keep an event that was logged twice, also with the rotation in between", async () => {
    const first = lines("a")
    const same = line("b")
    await fs.writeFile(old, first + same + same)
    await fs.writeFile(log, same + lines("c"))
    await expectFresh(await setup(), ["a", "b", "b", "b", "c"])
  })

  it.each([
    ["the live file", true],
    ["the copy", false],
  ])("are still known as a copy when a purge took the first lines out of %s", async (_, isLive) => {
    const [mine, a, b] = [line("mine", { SourceIp: MINE }), line("a"), line("b")]
    await fs.writeFile(log, isLive ? a + b : mine + a + b)
    await fs.writeFile(old, isLive ? mine + a + b : a + b)
    const s = await setup()
    expect((await s.ids()).filter((id) => id !== "mine")).toEqual(["a", "b"])
  })
})

describe("the rotated file", () => {
  it("is read only when it is a regular, uncompressed one with this name", async () => {
    await fs.writeFile(log, lines("a"))
    await fs.writeFile(`${log}.2`, lines("x"))
    await fs.writeFile(`${log}.1.gz`, gzipSync(lines("y")))
    await fs.writeFile(path.join(dir, "other"), lines("z"))
    await fs.symlink(path.join(dir, "other"), old)
    const s = await setup()
    expect(await s.ids()).toEqual(["a"])
    await fs.rm(old)
    await fs.mkdir(old)
    expect(await s.ids()).toEqual(["a"])
    await fs.rmdir(old)
    await fs.link(log, old) // the same file by another name
    expect(await s.ids()).toEqual(["a"])
  })

  it.each(["EACCES", "EPERM", "EIO", "ESTALE"].flatMap((code) => [[code, "open"], [code, "read"]] as const))("that fails with %s on %s leaves the live one, and is tried again after a while", async (code, at) => {
    await fs.writeFile(old, lines("a"))
    await fs.writeFile(log, lines("b"))
    const s = await setup()
    const fail = () => Promise.reject(Object.assign(new Error(code), { code }))
    const open = fs.open.bind(fs)
    let opened = 0
    let isBroken = true
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      if (args[0] !== old) return open(...args)
      opened++
      if (isBroken && at === "open") return fail()
      const handle = await open(...args)
      return isBroken ? Object.assign(handle, { read: fail }) : handle
    })
    const events = await s.events()
    expect(events.map((e) => e.ID)).toEqual(["b"])
    expect(await s.events()).toBe(events)
    expect(opened).toBe(1)
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000)
    expect(await s.events()).toBe(events)
    expect(await s.events()).toBe(events)
    expect(opened).toBe(2)
    isBroken = false
    clock.mockReturnValue(now + 122_000)
    expect(await s.ids()).toEqual(["a", "b"])
  })

  it("that fails after it was read leaves none of its events", async () => {
    await fs.writeFile(old, lines("a"))
    await fs.writeFile(log, lines("b"))
    const s = await setup()
    s.derivedFromEvents.set("test", await s.events())
    await fs.appendFile(old, lines("x"))
    const open = fs.open.bind(fs)
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args)
      if (args[0] !== old) return handle
      const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<never>
      let reads = 0
      // What is compared can be read, and what is new can't.
      return Object.assign(handle, { read: (...a: unknown[]) => (++reads > 2 ? Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" })) : read(...a)) })
    })
    expect(await s.ids()).toEqual(["b"])
    expect([s.replaced(), s.derivedFromEvents.has("test")]).toEqual([1, false])
  })

  it("isn't opened again and again when it is the live one by another name", async () => {
    await fs.writeFile(log, lines("a"))
    await fs.link(log, old)
    const s = await setup()
    expect(await s.ids()).toEqual(["a"])
    const open = vi.spyOn(fs, "open")
    expect(await s.ids()).toEqual(["a"])
    expect(open).not.toHaveBeenCalled()
  })

  it("can be all there is, and without it the demo data is shown again", async () => {
    await fs.writeFile(old, lines("a"))
    const s = await setup()
    expect(await s.loadEvents()).toMatchObject({ source: "log", events: [{ ID: "a" }] })
    await fs.rm(old)
    expect(await s.loadEvents()).toMatchObject({ source: "demo" })
  })
})

describe("the limits", () => {
  it("are for both files together, the live one first", async () => {
    await fs.writeFile(old, lines("a", "b", "c", "d"))
    await fs.writeFile(log, lines("e", "f"))
    const s = await setup({ GIDEON_LOG_MAX_EVENTS: "5" })
    expect(await s.ids()).toEqual(["b", "c", "d", "e", "f"])
    await fs.appendFile(log, lines("g", "h"))
    expect(await s.ids()).toEqual(["d", "e", "f", "g", "h"])
    await fs.appendFile(log, lines("i", "j"))
    await expectFresh(s, ["f", "g", "h", "i", "j"])
  })

  it("in bytes count both files too", async () => {
    const size = line("x").length
    clock = 0
    await fs.writeFile(old, lines("a", "b", "c", "d"))
    await fs.writeFile(log, lines("e", "f"))
    const s = await setup({ GIDEON_LOG_MAX_BYTES: String(Math.floor(size * 4.5)) })
    expect(await s.ids()).toEqual(["c", "d", "e", "f"])
    await fs.appendFile(log, lines("g"))
    expect(await s.ids()).toEqual(["d", "e", "f", "g"])
    await fs.appendFile(log, lines("h", "i"))
    await expectFresh(s, ["f", "g", "h", "i"])
  })

  it("show more of the rotated file again when the live one gets shorter", async () => {
    await fs.writeFile(old, lines("a", "b", "c"))
    await fs.writeFile(log, ["m1", "m2", "m3"].map((id) => line(id, { SourceIp: MINE })).join("") + lines("d"))
    const s = await setup({ GIDEON_LOG_MAX_EVENTS: "5" })
    expect(await s.ids()).toEqual(["c", "m1", "m2", "m3", "d"])
    await purge()
    expect(await s.ids()).toEqual(["a", "b", "c", "d"])
  })

  it("let go of what a new live file leaves no room for, before it is read", async () => {
    const size = line("x").length
    clock = 0
    await fs.writeFile(log, lines("a", "b", "c", "d"))
    const s = await setup({ GIDEON_LOG_MAX_BYTES: String(Math.floor(size * 4.5)) })
    expect(await s.ids()).toEqual(["a", "b", "c", "d"])
    s.derivedFromEvents.set("test", await s.events())
    // Nobody looks before the new one is almost full.
    await fs.copyFile(log, old)
    await fs.truncate(log, 0)
    await fs.appendFile(log, lines("e", "f", "g"))
    const parse = JSON.parse.bind(JSON)
    const atFirst: unknown[] = []
    vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
      if (text.includes('"ID":"e"')) atFirst.push([s.replaced(), s.derivedFromEvents.has("test"), (globalThis as unknown as { __eventsCache: { loaded: unknown } }).__eventsCache.loaded])
      return parse(text, reviver)
    })
    expect(await s.ids()).toEqual(["d", "e", "f", "g"])
    // Once to compare the two files, and once to load it.
    expect(atFirst.at(-1)).toEqual([1, false, null])
    await expectFresh(s, ["d", "e", "f", "g"])
  })

  it("matches a first read after any sequence of lines and rotations", async () => {
    let seed = 11
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    await fs.writeFile(log, "")
    const s = await setup({ GIDEON_LOG_MAX_BYTES: "9000", GIDEON_LOG_MAX_EVENTS: "25" })
    for (let i = 0; i < 160; i++) {
      const kind = rnd(12)
      if (kind === 0) {
        await fs.copyFile(log, old)
        if (rnd(2)) await s.ids()
        await fs.truncate(log, 0)
      } else if (kind === 1) {
        await fs.rename(log, old)
        if (rnd(2)) await s.ids()
        await fs.writeFile(log, "")
      } else await fs.appendFile(log, line(`e${i}`, { Command: "é".repeat(rnd(300)) }))
      if (rnd(3)) {
        const ids = await s.ids()
        if (i % 4 === 0) {
          s.invalidateEventsCache()
          expect(ids).toEqual(await s.ids())
          expect(ids.length).toBeLessThanOrEqual(25)
          expect(new Set(ids).size).toBe(ids.length)
        }
      }
    }
  })
})

describe("a purge", () => {
  const mine = (id: string) => line(id, { SourceIp: MINE })

  it("of the rotated file alone takes its events out of memory, and nothing else", async () => {
    await fs.writeFile(old, lines("a") + mine("m1"))
    await fs.writeFile(log, lines("b"))
    const s = await setup()
    expect(await s.ids()).toEqual(["a", "m1", "b"])
    s.derivedFromEvents.set("test", await s.events())
    await purge()
    expect(await s.ids()).toEqual(["a", "b"])
    expect([s.replaced(), s.derivedFromEvents.has("test")]).toEqual([1, false])
  })

  it.each([
    ["before", async () => { await purge(); await fs.copyFile(log, old); await fs.truncate(log, 0) }],
    ["after", async () => { await fs.copyFile(log, old); await fs.truncate(log, 0); await purge() }],
    // It waits for the second step.
    ["between the two steps of", async () => { await fs.copyFile(log, old); await Promise.all([purge(), new Promise((r) => setTimeout(r, 150)).then(() => fs.truncate(log, 0))]) }],
  ])("%s a rotation leaves none of it in the files or in memory", async (_, work) => {
    // A listed event between two of the same length: what is left moves up by one line.
    await fs.writeFile(log, lines("a") + mine("m") + lines("b", "c"))
    const s = await setup()
    expect(await s.ids()).toEqual(["a", "m", "b", "c"])
    await work()
    await expectFresh(s, ["a", "b", "c"])
    for (const f of [log, old]) expect(await fs.readFile(f, "utf8")).not.toContain(MINE)
  })

  // A purge deletes the file that it replaces, so the next new file can get the number of that one.
  const PAST = new Date(T0)
  /** The file before and after a purge: as long, and with the same end. */
  const beforeAndAfter = () => {
    const [a, m, rest] = [lines("a"), mine("m"), lines("b", "c")]
    return [a + m + rest, a + m.replace(MINE, "192.0.2.101").replace('"m"', '"n"') + rest]
  }

  it.each([["as long as it was", ""], ["longer", "more"]])("that gives the rotated file the number of the live one is noticed, %s", async (_, more) => {
    const [was, is] = beforeAndAfter()
    await fs.writeFile(log, was)
    await fs.utimes(log, PAST, PAST)
    const s = await setup()
    expect(await s.ids()).toEqual(["a", "m", "b", "c"])
    await fs.rename(log, old)
    await fs.writeFile(old, is + (more && lines(more)))
    await fs.utimes(old, PAST, PAST)
    await fs.writeFile(log, lines("d"))
    await expectFresh(s, ["a", "n", "b", "c", ...(more ? [more] : []), "d"])
  })

  it.each(["live", "rotated"])("that gives the new %s file the number of the one before is noticed", async (which) => {
    const [file, other] = which === "live" ? [log, old] : [old, log]
    const [was, is] = beforeAndAfter()
    await fs.writeFile(file, was)
    await fs.writeFile(other, "")
    const fake = (stat: object, ino: number) => Object.assign(stat, { ino, birthtimeMs: 0 }) // no time of creation, as on some file systems
    const inoOf = (p: unknown) => (p === file ? 7 : 8)
    const [open, stat, lstat] = [fs.open.bind(fs), fs.stat.bind(fs), fs.lstat.bind(fs)]
    vi.spyOn(fs, "stat").mockImplementation((async (p: string) => fake(await stat(p), inoOf(p))) as never)
    vi.spyOn(fs, "lstat").mockImplementation((async (p: string) => fake(await lstat(p), inoOf(p))) as never)
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args)
      const of = handle.stat.bind(handle)
      return Object.assign(handle, { stat: async () => fake(await of(), inoOf(args[0])) })
    })
    const s = await setup()
    expect(await s.ids()).toEqual(["a", "m", "b", "c"])
    const [first] = (await s.events()).slice(-1)
    await fs.appendFile(file, lines("d"))
    expect(await s.ids()).toEqual(["a", "m", "b", "c", "d"])
    expect((await s.events()).at(-1)).toBe(first) // only new lines: nothing is read again
    expect(s.replaced()).toBe(0)
    const all = await fs.readFile(file, "utf8")
    await fs.writeFile(file, is + all.slice(was.length) + lines("e"))
    await expectFresh(s, ["a", "n", "b", "c", "d", "e"])
  })

  it("of the copy is noticed when the live file has grown past its old size meanwhile", async () => {
    // The end of each line is the same, for more than a few hundred bytes.
    const long = (id: string, over: Partial<GideonEvent> = {}) => line(id, { Command: "x".repeat(400), ...over })
    const [a, m, c] = [long("a"), long("m", { SourceIp: MINE }), long("c", { SourceIp: "192.0.2.101" })]
    await fs.writeFile(log, a + m + c)
    const s = await setup()
    expect(await s.ids()).toEqual(["a", "m", "c"])
    const { ino } = await fs.stat(log)
    await fs.copyFile(log, old)
    await fs.truncate(log, 0)
    await purge()
    await fs.appendFile(log, long("n") + long("o", { SourceIp: "192.0.2.101" }) + long("p", { SourceIp: "192.0.2.101" }) + long("q"))
    expect((await fs.stat(log)).ino).toBe(ino)
    await expectFresh(s, ["a", "c", "n", "o", "p", "q"])
  })

  it("is noticed when the lines are so long that their ends say nothing", async () => {
    // Of the same second and the same length, and the ID is far from the end.
    const second = { DateTime: new Date(T0).toISOString(), Command: "x".repeat(70_000) }
    const [m, n, o] = ["m", "n", "o"].map((id) => line(id, second))
    await fs.writeFile(log, m + n)
    const s = await setup()
    expect(await s.ids()).toEqual(["m", "n"])
    await fs.truncate(log, 0)
    await fs.appendFile(log, n + o + lines("p"))
    await expectFresh(s, ["n", "o", "p"])
  })
})

describe("what is compared when the log has grown", () => {
  /** Reads of both files, in bytes, where the file system knows no time of creation. */
  function countReads() {
    let bytes = 0
    const [open, stat] = [fs.open.bind(fs), fs.stat.bind(fs)]
    vi.spyOn(fs, "stat").mockImplementation((async (p: string) => Object.assign(await stat(p), { birthtimeMs: 0 })) as never)
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args)
      const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<{ bytesRead: number }>
      const of = handle.stat.bind(handle)
      return Object.assign(handle, {
        stat: async () => Object.assign(await of(), { birthtimeMs: 0 }),
        read: async (...a: unknown[]) => {
          const r = await read(...a)
          bytes += r.bytesRead
          return r
        },
      })
    })
    return () => [bytes, (bytes = 0)][0]
  }
  const KNOWN = 1024 * 1024
  const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => line(`e${from + i}`)).join("")

  it("is the end only, and all of it after a long time", async () => {
    const text = many(0, 4000)
    expect(text.length).toBeGreaterThan(KNOWN)
    await fs.writeFile(old, lines("a"))
    await fs.writeFile(log, text)
    const reads = countReads()
    const s = await setup()
    const count = (await s.ids()).length
    reads()
    for (let i = 0; i < 3; i++) {
      const more = lines(`more-${i}`)
      await fs.appendFile(log, more)
      expect((await s.ids()).length).toBe(count + i + 1)
      expect(reads()).toBe(64 * 1024 + more.length)
    }
    // The time of day stands still, as when it is set back again and again: that hides no pause.
    vi.spyOn(Date, "now").mockReturnValue(Date.now())
    const now = performance.now()
    const clock = vi.spyOn(performance, "now").mockReturnValue(now + 50_000)
    await s.ids() // a look at files that are the same counts too
    clock.mockReturnValue(now + 100_000)
    await fs.appendFile(log, lines("x"))
    await s.ids()
    expect(reads()).toBeLessThan(100_000)
    clock.mockReturnValue(now + 161_000)
    await fs.appendFile(log, lines("y"))
    expect((await s.ids()).length).toBe(count + 5)
    expect(reads()).toBeGreaterThan(KNOWN)
    expect(s.replaced()).toBe(0)
  })

  it("shows a change far from the end after a long time", async () => {
    const text = many(0, 4000)
    await fs.writeFile(log, text)
    const s = await setup()
    expect((await s.ids())[1]).toBe("e1")
    const now = performance.now()
    vi.spyOn(performance, "now").mockReturnValue(now + 61_000)
    await fs.writeFile(log, text.replace('"e1"', '"f1"') + lines("z"))
    const ids = await s.ids()
    expect([ids[1], ids.at(-1), ids.length]).toEqual(["f1", "z", 4001])
  })

  it("is all of it while there is no event to go by", async () => {
    const event = lines("a")
    const rest = "Listening on port 22\n".repeat(4000)
    expect(rest.length).toBeGreaterThan(64 * 1024)
    await fs.writeFile(log, event.replace("New Event", "Old Event") + rest)
    const s = await setup()
    expect(await s.ids()).toEqual([])
    // As long as before and with the same end, but now it begins with an event.
    await fs.writeFile(log, event + rest + lines("b"))
    await expectFresh(s, ["a", "b"])
  })
})

describe("the start of what is loaded", () => {
  const at = (n: number) => Math.floor((T0 + 1000 * n) / 1000) * 1000
  const time = (ms: number) => ({ DateTime: new Date(ms).toISOString() })

  it("goes back to the first event of the rotated file", async () => {
    await fs.writeFile(old, lines("a", "b"))
    await fs.writeFile(log, lines("c"))
    const s = await setup()
    expect(await s.dataFrom()).toBe(at(1))
    await fs.rm(old)
    expect(await s.dataFrom()).toBe(at(3))
  })

  it("isn't moved by an event with an impossible time", async () => {
    await fs.writeFile(log, line("x", time(0)) + line("y", { DateTime: "0001-01-01T00:00:00Z" }) + lines("a"))
    const s = await setup()
    expect(await s.dataFrom()).toBe(at(3))
  })

  it("is not before what a limit left out, whatever a late event says", async () => {
    await fs.writeFile(log, lines("a", "b", "c") + line("late", time(at(-9000))) + lines("d"))
    const s = await setup({ GIDEON_LOG_MAX_EVENTS: "2" })
    expect((await s.ids()).sort()).toEqual(["d", "late"])
    expect(await s.dataFrom()).toBe(at(3))
    // The late one is left out itself, which says nothing about the start.
    await fs.appendFile(log, line("late", time(at(-9000))))
    expect(await s.dataFrom()).toBe(at(3))
    await fs.appendFile(log, line("late", time(at(-9000))))
    expect(await s.dataFrom()).toBe(at(5))
  })

  it("isn't moved by an event from the future, left out or among the first of a cut file", async () => {
    const future = () => line("future", time(Date.now() + 86400_000))
    await fs.writeFile(log, lines("a") + future() + lines("b", "c"))
    const s = await setup({ GIDEON_LOG_MAX_EVENTS: "2" })
    expect(await s.ids()).toEqual(["b", "c"])
    expect(await s.dataFrom()).toBe(at(3))

    clock = 0
    const text = lines("a", "b") + future() + lines("c", "d")
    const cut = await setup({ GIDEON_LOG_MAX_EVENTS: "", GIDEON_LOG_MAX_BYTES: String(text.length - line("a").length - 20) })
    clock = 5
    await fs.writeFile(log, text)
    expect(await cut.ids()).toEqual(["c", "d", "future"])
    expect(await cut.dataFrom()).toBe(at(4))
  })

  it("is that of the live file when there is no room for the rotated one", async () => {
    await fs.writeFile(old, lines("a", "b"))
    await fs.writeFile(log, lines("c", "d"))
    const s = await setup({ GIDEON_LOG_MAX_EVENTS: "2" })
    expect(await s.dataFrom()).toBe(at(3))
  })
})
