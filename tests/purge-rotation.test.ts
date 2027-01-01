// A rotation while a purge rewrites the log files. Documentation addresses only.
import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { buildMatcher, confirmRun, hasRunFailed, isRunWaiting, noIdentifiers, processLogs, PurgeIncompleteError, RUN_FILE, runCli } from "@/lib/purge/core"
import { scanLogs } from "@/lib/server/purge-log"

const MINE = "203.0.113.7"
const line = (id: string, ip = "192.0.2.10") => JSON.stringify({ event: { DateTime: "2026-12-01T00:00:00Z", ID: id, SourceIp: ip, Protocol: "SSH" }, level: "info", msg: "New Event" }) + "\n"
const mine = (id: string) => line(id, MINE)
const IDS = { ...noIdentifiers(), ips: [MINE] }
const matcher = buildMatcher(IDS)
const FAST = { quietMs: 60, waitMs: 20 }

let dir: string
let log: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "purge-rotation-"))
  log = path.join(dir, "gideon.log")
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

/** One listed and one other event in each file. */
async function seed() {
  await fs.writeFile(log, line("a") + mine("live"))
  await fs.writeFile(`${log}.1`, line("b") + mine("one"))
  await fs.writeFile(`${log}.2.gz`, gzipSync(line("c") + mine("two")))
}
const OTHERS = ["a", "b", "c"]

const later = (ms: number, work: () => Promise<void>) => new Promise((r) => setTimeout(r, ms)).then(work)
const exists = (file: string) => fs.access(file).then(() => true, () => false)
/** `mv` is not the function that the purge uses, which the tests watch. */
const mv = fs.rename.bind(fs)
async function shift() {
  for (let n = 8; n >= 2; n--) if (await exists(`${log}.${n}.gz`)) await mv(`${log}.${n}.gz`, `${log}.${n + 1}.gz`)
  if (await exists(`${log}.1`)) {
    await fs.writeFile(`${log}.2.gz`, gzipSync(await fs.readFile(`${log}.1`)))
    await fs.rm(`${log}.1`)
  }
}
/** The live file is copied, then emptied in place. */
async function copyAndTruncate() {
  await shift()
  await fs.copyFile(log, `${log}.1`)
  await fs.truncate(log, 0)
}
/** The live file gets another name, and a new one takes its place. */
async function renameAndCreate() {
  await shift()
  await mv(log, `${log}.1`)
  await fs.writeFile(log, "")
}
const ROTATIONS = [["copy and truncate", copyAndTruncate], ["rename and create", renameAndCreate]] as const

/**
 * Runs `work` once while a file is purged: before it is opened; when a part of it was read; when
 * the new version is written, but before the purge checks that the old one is still there;
 * between that check and the replacement; or when the replacement is done.
 */
function during(file: string, when: "listed" | "reading" | "written" | "checked" | "replaced", work: () => unknown) {
  const { chmod, open } = { chmod: fs.chmod.bind(fs), open: fs.open.bind(fs) }
  const isTemp = (p: unknown) => path.basename(String(p)).startsWith(`.${path.basename(file)}.purge-`)
  let renamed = false
  let done = false
  const once = async (at: typeof when) => {
    if (done || at !== when) return
    done = true
    await work()
  }
  vi.spyOn(fs, "chmod").mockImplementation(async (p, mode) => {
    await chmod(p, mode)
    if (isTemp(p)) await once("written")
  })
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (isTemp(from)) await once("checked")
    await mv(from, to)
    if (isTemp(from)) renamed = true
  })
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (renamed && args[0] === dir) await once("replaced") // to sync the directory
    if (args[0] !== file || args[1] === "r") return open(...args) // only compared
    await once("listed")
    const handle = await open(...args)
    const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<unknown>
    return Object.assign(handle, {
      read: async (...a: unknown[]) => {
        const result = await read(...a)
        await once("reading")
        return result
      },
    })
  })
  return () => done
}

const textOf = async (name: string) => {
  const bytes = await fs.readFile(path.join(dir, name))
  return (name.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8")
}
/** What all log files together have, and the temporary files that are left. */
async function state() {
  const out = { listed: [] as string[], others: [] as string[], temp: [] as string[] }
  for (const name of (await fs.readdir(dir)).sort()) {
    if (name.endsWith(".tmp")) out.temp.push(name)
    else if (name.startsWith("gideon.log")) {
      for (const l of (await textOf(name)).split("\n").filter(Boolean)) (l.includes(MINE) ? out.listed : out.others).push(JSON.parse(l).event.ID)
    }
  }
  out.others.sort()
  return out
}
const CLEAN = { listed: [], others: OTHERS, temp: [] }
const purge = (deps = {}) => processLogs(log, matcher, "apply", { ...FAST, ...deps })
const FILES = ["", ".1", ".2.gz"]
const STEPS = ["listed", "reading", "written", "replaced"] as const

/** The older ones move up by one, and `.1` is compressed next to itself before it is deleted. */
function compress() {
  let packed: Buffer
  return [
    async () => {
      await mv(`${log}.2.gz`, `${log}.3.gz`)
      packed = gzipSync(await fs.readFile(`${log}.1`))
      await fs.writeFile(`${log}.2.gz`, packed.subarray(0, 30))
    },
    () => fs.appendFile(`${log}.2.gz`, packed.subarray(30)),
    () => fs.rm(`${log}.1`),
  ]
}
/** Then the live file is copied in two pieces, and emptied in place. */
function compressAndCopy() {
  let live: Buffer
  return [
    ...compress(),
    async () => {
      live = await fs.readFile(log)
      await fs.writeFile(`${log}.1`, live.subarray(0, 50))
    },
    () => fs.appendFile(`${log}.1`, live.subarray(50)),
    async () => {
      const { ino } = await fs.stat(log)
      await fs.truncate(log, 0)
      expect((await fs.stat(log)).ino).toBe(ino)
    },
  ]
}

describe.each([["compression of .1", compress], ["compression of .1 and a copy of the live file", compressAndCopy]])("a slow %s", (_, parts) => {
  it.each(FILES.flatMap((file) => STEPS.map((step) => [file, step] as const)))("while gideon.log%s is purged (%s) leaves nothing listed and loses nothing", async (file, step) => {
    await seed()
    let rest: Promise<void> | undefined
    const happened = during(log + file, step, async () => {
      const [first, ...others] = parts()
      await first()
      // The purge goes on meanwhile.
      rest = (async () => {
        for (const part of others) await later(20, async () => void (await part()))
      })()
    })
    const report = await purge({ quietMs: 200 })
    expect(happened()).toBe(true)
    await rest
    expect(await state()).toEqual(CLEAN)
    expect(report.current.total + report.rotated.total).toBe(3)
    expect(await purge()).toMatchObject({ current: { total: 0 }, rotated: { total: 0 } })
  })
})

describe.each(ROTATIONS)("a rotation by %s", (_, rotate) => {
  it.each(FILES.flatMap((file) => STEPS.map((step) => [file, step] as const)))("while gideon.log%s is purged (%s) leaves nothing listed and loses nothing", async (file, when) => {
    await seed()
    const happened = during(log + file, when, rotate)
    const report = await purge()
    expect(happened()).toBe(true)
    expect(await state()).toEqual(CLEAN)
    // Each event once, whichever file it was in when it was removed.
    expect(report.current.total + report.rotated.total).toBe(3)
    expect(await purge()).toMatchObject({ current: { total: 0 }, rotated: { total: 0 } })
  })

  it("twice during a purge leaves nothing listed and loses nothing", async () => {
    await seed()
    during(log, "written", async () => {
      await rotate()
      await fs.appendFile(log, line("d") + mine("new"))
      await rotate()
    })
    const report = await purge()
    expect(await state()).toEqual({ ...CLEAN, others: [...OTHERS, "d"] })
    expect(report.current.total + report.rotated.total).toBe(4)
  })

  it.each(FILES)("at the very moment gideon.log%s is replaced makes the purge fail, and a second one finishes it", async (file) => {
    await seed()
    during(log + file, "checked", rotate)
    await expect(purge()).rejects.toThrow(/very moment/)
    expect((await state()).temp).toEqual([])
    await purge()
    expect((await state()).listed).toEqual([])
  })

  it("while the log is counted counts each event once", async () => {
    for (const file of FILES) {
      await seed()
      const open = fs.open.bind(fs)
      let done = false
      const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
        const handle = await open(...args)
        if (!done && args[0] === log + file && args[1] !== "r") {
          done = true
          await rotate()
        }
        return handle
      })
      const { current, rotated } = await processLogs(log, matcher, "scan", FAST)
      expect([file, done, current.total + rotated.total]).toEqual([file, true, 3])
      spy.mockRestore()
      for (const name of await fs.readdir(dir)) await fs.rm(path.join(dir, name))
    }
  })
})

describe("a copy that is not finished", () => {
  it("is not replaced before all of it is there", async () => {
    await fs.writeFile(log, line("a") + mine("live"))
    await fs.writeFile(`${log}.1`, line("b") + mine("one"))
    // The writer has the file open, so what it writes would be lost with a file that was replaced.
    const writer = await fs.open(`${log}.1`, "a")
    const writing = (async () => {
      for (const id of ["c", "d", "e"]) {
        await new Promise((r) => setTimeout(r, 40))
        await writer.write(line(id) + mine(`mine-${id}`))
      }
      await writer.close()
    })()
    const report = await purge({ quietMs: 400 })
    await writing
    expect(await state()).toEqual({ ...CLEAN, others: ["a", "b", "c", "d", "e"] })
    expect(report).toMatchObject({ current: { total: 1 }, rotated: { total: 4 } })
  })

  it("that never ends makes the purge fail", async () => {
    await seed()
    const timer = setInterval(() => void fs.appendFile(`${log}.1`, line("more")).catch(() => {}), 10)
    try {
      await expect(purge({ tries: 8 })).rejects.toThrow(PurgeIncompleteError)
    } finally {
      clearInterval(timer)
    }
    expect((await state()).temp).toEqual([])
  })

  it("is waited for when it is a compressed one, and fails the purge if it stays cut off", async () => {
    await seed()
    const whole = await fs.readFile(`${log}.2.gz`)
    const cut = whole.subarray(0, -12)
    await fs.writeFile(`${log}.2.gz`, cut)
    await expect(purge({ tries: 8 })).rejects.toThrow(PurgeIncompleteError)
    // The others are done by then, and this one is as it was.
    expect(await fs.readFile(`${log}.2.gz`)).toEqual(cut)
    expect(await fs.readFile(log, "utf8")).toBe(line("a"))
    await expect(processLogs(log, matcher, "scan", { ...FAST, tries: 3 })).rejects.toThrow()

    const finished = new Promise<void>((r) => setTimeout(() => void fs.writeFile(`${log}.2.gz`, whole).then(r), 150))
    await purge()
    await finished
    expect(await state()).toEqual(CLEAN)
  })

  it("counts once an event that is in the live file and in a new copy of it", async () => {
    // The same line twice in one file are two events.
    await fs.writeFile(log, line("a") + mine("live") + mine("live"))
    let emptied: Promise<void> | undefined
    during(log, "written", async () => {
      await fs.copyFile(log, `${log}.1`)
      emptied = later(150, () => fs.truncate(log, 0))
    })
    const { current, rotated, files } = await purge()
    await emptied
    expect([current.total + rotated.total, files]).toEqual([2, 2])
    expect(await state()).toEqual({ ...CLEAN, others: ["a"] })
  })

  it.each(["before", "during"])("is waited for when it stalls, begun %s the purge, and loses nothing", async (when) => {
    const [first, rest] = [line("a") + mine("m1") + line("b"), line("c") + mine("m2") + line("d")]
    await fs.writeFile(log, first + rest)
    let copied: Promise<void> | undefined
    // Quiet for much longer than a file that changes all the time, and in the middle of a line.
    const at = first.length + 20
    const copy = async () => {
      const to = await fs.open(`${log}.1`, "w")
      await to.write((first + rest).slice(0, at))
      await to.utimes(new Date(0), new Date(0))
      copied = later(400, async () => {
        await to.write((first + rest).slice(at))
        await to.close()
        await fs.truncate(log, 0)
      })
    }
    if (when === "before") await copy()
    else during(log, "written", copy)
    const { current, rotated } = await purge()
    await copied
    expect(await state()).toEqual({ ...CLEAN, others: ["a", "b", "c", "d"] })
    expect(current.total + rotated.total).toBe(2)
  })

  it("fails the purge when the live file isn't emptied, and changes nothing", async () => {
    await seed()
    await fs.copyFile(log, `${log}.1`)
    const failed = await purge({ copyMs: 200 }).catch((e) => e)
    expect(failed).toBeInstanceOf(PurgeIncompleteError)
    expect(failed.message).toMatch(/not finished in time/)
    expect(failed.report).toMatchObject({ current: { total: 0 }, rotated: { total: 0 } })
    for (const f of [log, `${log}.1`]) expect(await fs.readFile(f, "utf8")).toBe(line("a") + mine("live"))
    expect((await state()).temp).toEqual([])
    await fs.truncate(log, 0)
    await purge()
    expect((await state()).listed).toEqual([])
  })

  it("doesn't block a purge for good when the rotation was broken off", async () => {
    await fs.writeFile(log, line("a") + mine("live") + line("b"))
    await fs.writeFile(`${log}.1`, line("a") + mine("live"))
    await expect(purge({ copyMs: 0 })).rejects.toThrow(/not finished in time/)
    const now = Date.now()
    vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000)
    await purge({ copyMs: 0 })
    expect(await state()).toEqual({ ...CLEAN, others: ["a", "a", "b"] })
  })

  it("isn't seen in a log that has only what gideon writes when it starts", async () => {
    const banner = "gideon\n" + JSON.stringify({ level: "info", msg: "Listening" }) + "\n"
    await fs.writeFile(log, banner + mine("live") + line("a"))
    await fs.writeFile(`${log}.1`, banner)
    await purge({ copyMs: 0 })
    expect(await fs.readFile(log, "utf8")).toBe(banner + line("a"))
  })

  it("counts what is only in it, though it begins like the live file", async () => {
    const same = Array.from({ length: 800 }, (_, i) => line(`same-${i}`)).join("")
    expect(same.length).toBeGreaterThan(64 * 1024)
    await fs.writeFile(log, same + line("a") + line("b"))
    await fs.writeFile(`${log}.1`, same + mine("m"))
    expect(await processLogs(log, matcher, "scan", FAST)).toMatchObject({ rotated: { total: 1 }, files: 2 })
    await fs.writeFile(`${log}.1`, same + line("a"))
    expect(await processLogs(log, matcher, "scan", FAST)).toMatchObject({ rotated: { total: 0 }, files: 1 })
  })

  it("made as the live file is replaced doesn't count as a success", async () => {
    await fs.writeFile(log, line("a") + mine("live"))
    during(log, "checked", () => fs.copyFile(log, `${log}.1`))
    const failed = await purge().catch((e) => e)
    expect(failed).toBeInstanceOf(PurgeIncompleteError)
    // It was replaced all the same, and what was removed is reported.
    expect(failed.report).toMatchObject({ current: { total: 1 } })
    await purge()
    expect((await state()).listed).toEqual([])
  })
})

it("fails without the directory of the log, for then nothing was looked at", async () => {
  const gone = path.join(dir, "gone", "gideon.log")
  await expect(processLogs(gone, matcher, "apply", FAST)).rejects.toThrow(PurgeIncompleteError)
  // The dashboard, which can have no log yet, only counts.
  expect(await processLogs(gone, matcher, "scan", FAST)).toMatchObject({ files: 0 })
})

it("still refuses to replace the live file when gideon writes to it", async () => {
  await seed()
  during(log, "written", () => fs.appendFile(log, line("late")))
  await expect(purge()).rejects.toThrow(/writer really stopped/)
  expect(await fs.readFile(log, "utf8")).toBe(line("a") + mine("live") + line("late"))
  expect((await state()).temp).toEqual([])
})

it("doesn't take new lines at the end of the live file for a rotation", async () => {
  await seed()
  during(log, "replaced", () => fs.appendFile(log, line("d")))
  await purge({ tries: 12 })
  expect(await state()).toEqual({ ...CLEAN, others: [...OTHERS, "d"] })
})

it("leaves no temporary file when it is stopped, and removes those of one that was killed", async () => {
  await seed()
  const stop = new AbortController()
  during(log, "replaced", () => stop.abort(new Error("stopped")))
  const failed = await purge({ signal: stop.signal }).catch((e) => e)
  expect(failed).toBeInstanceOf(PurgeIncompleteError)
  expect(failed.report).toMatchObject({ current: { total: 1 }, rotated: { total: 0 } })
  expect((await state()).temp).toEqual([])

  const left = [".gideon.log.purge-0123456789ab.tmp", ".gideon.log.2.gz.purge-0123456789ab.tmp"]
  const other = [".gideon.logger.purge-0123456789ab.tmp", ".gideon.log.mine.tmp"]
  for (const name of [...left, ...other]) await fs.writeFile(path.join(dir, name), "x")
  await purge()
  expect(await state()).toEqual({ ...CLEAN, temp: [...other].sort() })
})

describe("the command line tool", () => {
  const ARGS = ["--apply", "--confirmed", "--writer-stopped"]
  async function setup() {
    await seed()
    const list = path.join(dir, "own.purge.yaml")
    await fs.writeFile(list, `ips: [${MINE}]\n`)
    await confirmRun(list, IDS)
    return { list, env: { GIDEON_PURGE_FILE: list, GIDEON_LOG_FILE: log, GIDEON_PURGE_AUDIT: path.join(dir, "audit"), DASHBOARD_DATA_DIR: dir } }
  }
  const audit = async () => (await fs.readFile(path.join(dir, "audit"), "utf8")).trim().split("\n").map((l) => JSON.parse(l))

  it("says that a purge is not complete, and a second run finishes it", async () => {
    const { list, env } = await setup()
    const said: string[] = []
    const io = { out: (s: string) => said.push(s), err: (s: string) => said.push(s), deps: FAST }
    during(`${log}.1`, "checked", copyAndTruncate)
    expect(await runCli(ARGS, env, io)).toBe(1)
    expect(said.join("")).toMatch(/NOT complete.*Run it again/)
    expect(said.join("")).not.toMatch(/Applied/)
    // The dashboard can tell, and doesn't refuse another confirmation.
    expect([await hasRunFailed(list), await isRunWaiting(list)]).toEqual([true, false])
    expect(await audit()).toMatchObject([{ action: "apply", rawLog: { total: 1 }, incomplete: true }])

    said.length = 0
    expect(await runCli(ARGS, env, io)).toBe(0)
    expect(said.join("")).toMatch(/Applied/)
    expect((await state()).listed).toEqual([])
    expect([await hasRunFailed(list), await isRunWaiting(list)]).toEqual([false, false])
    expect(await fs.readFile(path.join(dir, RUN_FILE), "utf8")).not.toContain(MINE)
    expect((await audit())[1].incomplete).toBeUndefined()
  })

  it("fails when the directory of the log is missing, and the dashboard goes on saying so", async () => {
    const { list, env } = await setup()
    const said: string[] = []
    const io = { out: (s: string) => said.push(s), err: (s: string) => said.push(s), deps: FAST }
    expect(await runCli(ARGS, { ...env, GIDEON_LOG_FILE: path.join(dir, "gone", "gideon.log") }, io)).toBe(1)
    expect(said.join("")).toMatch(/NOT complete/)
    expect(await hasRunFailed(list)).toBe(true)
    // Also when it is too old to be tried again.
    const run = path.join(dir, RUN_FILE)
    const old = { ...JSON.parse(await fs.readFile(run, "utf8")), at: new Date(Date.now() - 5 * 3600_000).toISOString() }
    await fs.writeFile(run, JSON.stringify(old))
    expect([await hasRunFailed(list), await isRunWaiting(list)]).toEqual([true, false])
    await fs.writeFile(run, JSON.stringify({ ...old, failed: undefined }))
    expect(await hasRunFailed(list)).toBe(false)
  })

  it("cleans up when it is told to stop", async () => {
    const { list, env } = await setup()
    // Not finished, so that it waits.
    await fs.writeFile(`${log}.2.gz`, gzipSync(line("c")).subarray(0, -12))
    const child = spawn(process.execPath, ["--no-warnings", "--experimental-strip-types", "scripts/purge-own-data.mjs", ...ARGS], { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"] })
    let said = ""
    child.stderr.on("data", (d) => (said += d))
    const ended = new Promise<number | null>((r) => child.on("close", (code) => r(code)))
    await vi.waitFor(async () => expect(await fs.readFile(log, "utf8")).toBe(line("a")), { timeout: 20_000, interval: 50 })
    child.kill("SIGTERM")
    // As `timeout` does in the example unit.
    expect(await ended).toBe(1)
    expect(said).toMatch(/NOT complete/)
    expect(await hasRunFailed(list)).toBe(true)
    expect((await fs.readdir(dir)).filter((n) => n.endsWith(".tmp"))).toEqual([])
  }, 30_000)
})

it("counts the same on the button at every step of a rotation", async () => {
  const total = async () => (await scanLogs(log, matcher)).events.reduce((sum, e) => sum + e.n, 0)
  await seed()
  expect(await total()).toBe(3)
  // The older file is compressed while it is still there, and the new copy grows.
  const packed = gzipSync(await fs.readFile(`${log}.1`))
  await mv(`${log}.2.gz`, `${log}.3.gz`)
  await fs.writeFile(`${log}.2.gz`, packed.subarray(0, -12))
  expect(await total()).toBe(3)
  await fs.writeFile(`${log}.2.gz`, packed)
  await fs.rm(`${log}.1`)
  expect(await total()).toBe(3)
  const live = await fs.readFile(log)
  await fs.writeFile(`${log}.1`, live.subarray(0, line("a").length + 9))
  expect(await total()).toBe(3)
  await fs.writeFile(`${log}.1`, live)
  expect(await total()).toBe(3)
  await fs.truncate(log, 0)
  expect(await total()).toBe(3)
  await fs.appendFile(log, mine("next"))
  expect(await total()).toBe(4)
})
