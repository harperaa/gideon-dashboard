import { spawnSync } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  auditLine,
  buildMatcher,
  confirmRun,
  filterHistory,
  LIST_FILE,
  listLogFiles,
  parseIdentifiers,
  processLogs,
  PurgeFileError,
  RUN_FILE,
  RUN_TTL_MS,
  runCli,
  RunWaitingError,
  type Identifiers,
} from "@/lib/purge/core"

let dir: string

beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "purge-core-"))
})

afterAll(() => fs.rm(dir, { recursive: true, force: true }))

const ids = (p: Partial<Identifiers>): Identifiers => ({ ips: [], usernames: [], userAgents: [], strings: [], ...p })

const ev = (p: Record<string, unknown>) => ({
  DateTime: "2026-01-01T00:00:00Z",
  Protocol: "SSH",
  SourceIp: "192.0.2.50",
  RemoteAddr: "192.0.2.50:40000",
  User: "root",
  UserAgent: "",
  Command: "uname -a",
  RequestURI: "",
  ...p,
})

const line = (event: Record<string, unknown>, msg = "New Event") => JSON.stringify({ level: "info", msg, event })

describe("matcher", () => {
  it("matches exact IPv4 and IPv6 addresses", () => {
    const m = buildMatcher(ids({ ips: ["198.51.100.7", "2001:db8::1"] }))
    expect(m.match(ev({ SourceIp: "198.51.100.7" }))).toEqual(["ips"])
    expect(m.match(ev({ SourceIp: "198.51.100.70", RemoteAddr: "198.51.100.70:1" }))).toEqual([])
    expect(m.match(ev({ SourceIp: "2001:db8:0:0::1" }))).toEqual(["ips"])
    expect(m.match(ev({ SourceIp: "2001:db8::2", RemoteAddr: "[2001:db8::2]:22" }))).toEqual([])
  })

  it("matches IPv4 and IPv6 CIDR ranges and unwraps mapped / bracketed forms", () => {
    const m = buildMatcher(ids({ ips: ["203.0.113.0/24", "2001:db8::/32"] }))
    expect(m.match(ev({ SourceIp: "203.0.113.200" }))).toEqual(["ips"])
    expect(m.match(ev({ SourceIp: "198.51.100.1", RemoteAddr: "198.51.100.1:2" }))).toEqual([])
    expect(m.match(ev({ SourceIp: "::ffff:203.0.113.9" }))).toEqual(["ips"])
    expect(m.match(ev({ SourceIp: "", RemoteAddr: "203.0.113.5:5555" }))).toEqual(["ips"])
    expect(m.match(ev({ SourceIp: "2001:db8:ffff::9" }))).toEqual(["ips"])
    expect(m.match(ev({ SourceIp: "", RemoteAddr: "[2001:db8:1::1]:443" }))).toEqual(["ips"])
    expect(m.match(ev({ SourceIp: "2001:db9::1", RemoteAddr: "" }))).toEqual([])
  })

  it("matches usernames exactly", () => {
    const m = buildMatcher(ids({ usernames: ["example-user"] }))
    expect(m.match(ev({ User: "example-user" }))).toEqual(["usernames"])
    expect(m.match(ev({ User: "example-user2" }))).toEqual([])
    expect(m.match(ev({ User: "Example-User" }))).toEqual([])
  })

  it("matches user agents and strings as literal substrings", () => {
    const m = buildMatcher(ids({ userAgents: ["ExampleAgent/1.0"], strings: ["example-marker"] }))
    expect(m.match(ev({ UserAgent: "Mozilla ExampleAgent/1.0 (x)" }))).toEqual(["userAgents"])
    expect(m.match(ev({ HeadersMap: { "user-agent": ["ExampleAgent/1.0"] } }))).toEqual(["userAgents"])
    expect(m.match(ev({ RequestURI: "/a?q=example-marker" }))).toEqual(["strings"])
    expect(m.match(ev({ Command: "echo example-marker" }))).toEqual(["strings"])
    expect(m.match(ev({ Metadata: { note: "example-marker" } }))).toEqual(["strings"])
    expect(m.match(ev({ Command: "EXAMPLE-MARKER" }))).toEqual([])
  })

  it("treats regex metacharacters literally (no regex injection)", () => {
    const m = buildMatcher(ids({ strings: [".*.", "(((", "[a-z]+", "a|b|c"], userAgents: ["^.*$"] }))
    expect(m.match(ev({ Command: "anything at all", UserAgent: "curl/8" }))).toEqual([])
    expect(m.match(ev({ Command: "x .*. y" }))).toEqual(["strings"])
    expect(m.match(ev({ Command: "f(((" }))).toEqual(["strings"])
    expect(m.match(ev({ UserAgent: "say ^.*$" }))).toEqual(["userAgents"])
  })

  it("reports every category an event matches", () => {
    const m = buildMatcher(ids({ ips: ["198.51.100.7"], usernames: ["example-user"] }))
    expect(m.match(ev({ SourceIp: "198.51.100.7", User: "example-user" }))).toEqual(["ips", "usernames"])
  })
})

describe("identifiers file validation", () => {
  const code = (text: string) => {
    try {
      parseIdentifiers(text)
      return null
    } catch (e) {
      expect(e).toBeInstanceOf(PurgeFileError)
      return (e as PurgeFileError).code
    }
  }

  it("accepts the committed example", async () => {
    const parsed = parseIdentifiers(await fs.readFile(path.join(process.cwd(), "purge.example.yaml"), "utf8"))
    expect(parsed.ips).toEqual(["203.0.113.0/24", "198.51.100.7", "2001:db8::/32"])
    expect(parsed.usernames).toEqual(["example-user"])
    expect(parsed.userAgents).toEqual(["ExampleAgent/1.0"])
  })

  it("rejects malformed files", () => {
    expect(code("")).toBe("no_identifiers")
    expect(code("ips: []\n")).toBe("no_identifiers")
    expect(code("- 198.51.100.7\n")).toBe("not_mapping")
    expect(code("ips: [198.51.100.7\n")).toBe("yaml")
    expect(code("ips: [198.51.100.7]\nips: [198.51.100.8]\n")).toBe("yaml")
    expect(code("hosts: [example.com]\n")).toBe("unknown_key")
    expect(code("ips: 198.51.100.7\n")).toBe("not_list")
    expect(code("usernames: [1234]\n")).toBe("not_string")
    expect(code("usernames: ['']\n")).toBe("empty_entry")
    expect(code('strings: ["a\\tb"]\n')).toBe("control_char")
    expect(code("strings: [ab]\n")).toBe("too_short")
    expect(code("ips: [198.51.100.300]\n")).toBe("bad_ip")
    expect(code("ips: [example.com]\n")).toBe("bad_ip")
    expect(code("ips: [203.0.113.0/33]\n")).toBe("bad_cidr")
    expect(code("ips: [203.0.113.0/2x]\n")).toBe("bad_cidr")
    expect(code("ips: ['2001:db8::/129']\n")).toBe("bad_cidr")
    expect(code("ips: [0.0.0.0/0]\n")).toBe("too_broad")
    expect(code("ips: ['::/0']\n")).toBe("too_broad")
    expect(code("a: &x [1]\nusernames: *x\n")).not.toBeNull()
  })

  it("names the offending entry by position, never by value", () => {
    try {
      parseIdentifiers("ips: [198.51.100.7, not-an-ip-secret]\n")
      expect.unreachable()
    } catch (e) {
      expect((e as PurgeFileError).where).toBe("ips[1]")
      expect((e as Error).message).not.toContain("not-an-ip-secret")
    }
  })
})

describe("log filtering", () => {
  const M = () => buildMatcher(ids({ ips: ["203.0.113.0/24"], usernames: ["example-user"] }))
  const mine = ev({ SourceIp: "203.0.113.4", RemoteAddr: "203.0.113.4:1" })
  const mine2 = ev({ User: "example-user" })
  const other = ev({ SourceIp: "192.0.2.9" })
  // Two logs that begin with the same event are a log and its copy.
  const older = ev({ SourceIp: "192.0.2.9", ID: "older" })

  async function setup(name: string) {
    const d = await fs.mkdtemp(path.join(dir, `${name}-`))
    const log = path.join(d, "gideon.log")
    const live = [line(other), line(mine), "not json", line(mine, "Event published"), line(mine2), line(other)].join("\n") + "\n"
    await fs.writeFile(log, live, { mode: 0o640 })
    await fs.writeFile(log + ".1", [line(mine), line(older)].join("\n") + "\n")
    await fs.writeFile(log + ".2.gz", gzipSync([line(other), line(mine2), line(mine)].join("\n") + "\n"))
    await fs.writeFile(log + ".3.bz2", "unsupported")
    await fs.writeFile(path.join(d, "unrelated.log"), line(mine) + "\n")
    return { d, log }
  }

  it("lists the live log and rotated siblings only", async () => {
    const { log } = await setup("list")
    const files = await listLogFiles(log)
    expect(files.map((f) => path.basename(f.path))).toEqual(["gideon.log", "gideon.log.1", "gideon.log.2.gz", "gideon.log.3.bz2"])
    expect(files[0].current).toBe(true)
    expect(files[2].gzip).toBe(true)
    expect(files[3].skip).toBe("unsupported_compression")
  })

  it("scans without changing anything", async () => {
    const { log } = await setup("scan")
    const before = await fs.readFile(log, "utf8")
    const r = await processLogs(log, M(), "scan")
    expect(r.current.total).toBe(3)
    expect(r.current.byCategory).toEqual({ ips: 2, usernames: 1, userAgents: 0, strings: 0 })
    expect(r.rotated.total).toBe(3)
    expect(r.files).toBe(3)
    expect(r.skipped).toBe(1)
    expect(await fs.readFile(log, "utf8")).toBe(before)
  })

  it("rewrites plain and .gz files, keeps mode, and is idempotent", async () => {
    const { d, log } = await setup("apply")
    const r = await processLogs(log, M(), "apply")
    expect(r.current.total).toBe(3)
    expect(r.rotated.total).toBe(3)

    const live = (await fs.readFile(log, "utf8")).split("\n")
    expect(live).toEqual([line(other), "not json", line(other), ""])
    expect((await fs.stat(log)).mode & 0o777).toBe(0o640)
    expect(await fs.readFile(log + ".1", "utf8")).toBe(line(older) + "\n")
    expect(gunzipSync(await fs.readFile(log + ".2.gz")).toString()).toBe(line(other) + "\n")
    expect(await fs.readFile(log + ".3.bz2", "utf8")).toBe("unsupported")
    expect(await fs.readFile(path.join(d, "unrelated.log"), "utf8")).toBe(line(mine) + "\n")
    // no temp files left behind
    expect((await fs.readdir(d)).filter((n) => n.includes("purge"))).toEqual([])

    const again = await processLogs(log, M(), "apply")
    expect(again.current.total + again.rotated.total).toBe(0)
  })

  it("leaves a file untouched when nothing matches", async () => {
    const { log } = await setup("nomatch")
    const st = await fs.stat(log)
    await processLogs(log, buildMatcher(ids({ usernames: ["nobody-here"] })), "apply")
    expect((await fs.stat(log)).mtimeMs).toBe(st.mtimeMs)
  })
})

describe("CLI", () => {
  async function setup() {
    const d = await fs.mkdtemp(path.join(dir, "cli-"))
    const log = path.join(d, "gideon.log")
    const idsFile = path.join(d, "ids.purge.yaml")
    await fs.writeFile(log, [line(ev({ SourceIp: "198.51.100.7", RemoteAddr: "198.51.100.7:1" })), line(ev({}))].join("\n") + "\n")
    await fs.writeFile(idsFile, "ips: [198.51.100.7]\n")
    const env = { GIDEON_PURGE_FILE: idsFile, GIDEON_LOG_FILE: log, GIDEON_PURGE_AUDIT: path.join(d, "audit.log"), DASHBOARD_DATA_DIR: d }
    return { d, log, env }
  }
  const io = () => {
    const out: string[] = []
    const err: string[] = []
    return { out, err, io: { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) } }
  }

  it("refuses --apply without --writer-stopped", async () => {
    const { log, env } = await setup()
    const before = await fs.readFile(log, "utf8")
    const c = io()
    expect(await runCli(["--apply"], env, c.io)).toBe(2)
    expect(c.err.join("")).toMatch(/--writer-stopped/)
    expect(await fs.readFile(log, "utf8")).toBe(before)
    await expect(fs.access(env.GIDEON_PURGE_AUDIT)).rejects.toThrow()
  })

  it("is a dry run by default", async () => {
    const { log, env } = await setup()
    const before = await fs.readFile(log, "utf8")
    const c = io()
    expect(await runCli([], env, c.io)).toBe(0)
    expect(c.out.join("")).toMatch(/Dry run/)
    expect(c.out.join("")).toMatch(/live log: 1 matching/)
    expect(await fs.readFile(log, "utf8")).toBe(before)
  })

  it("applies with --writer-stopped, audits without values, and finds 0 the second time", async () => {
    const { log, env } = await setup()
    const c = io()
    expect(await runCli(["--apply", "--writer-stopped"], env, c.io)).toBe(0)
    expect(await fs.readFile(log, "utf8")).not.toContain("198.51.100.7")
    const c2 = io()
    expect(await runCli(["--apply", "--writer-stopped"], env, c2.io)).toBe(0)
    expect(c2.out.join("")).toMatch(/live log: 0 matching/)

    const audit = (await fs.readFile(env.GIDEON_PURGE_AUDIT, "utf8")).trim().split("\n")
    expect(audit).toHaveLength(2)
    const rec = JSON.parse(audit[0])
    expect(rec).toMatchObject({ source: "cli", action: "apply", rawLog: { total: 1 } })
    expect(audit.join("\n")).not.toContain("198.51.100.7")
    expect(audit.join("\n")).not.toContain(path.basename(log))
  })

  describe("with a run file from the dashboard", () => {
    const APPLY = ["--apply", "--writer-stopped"]
    const OTHER = "192.0.2.50" // of the event that the identifiers file does not list
    /** Runs the CLI, and tells which of the two addresses are left in the log. */
    async function apply(s: Awaited<ReturnType<typeof setup>>, args = APPLY) {
      const c = io()
      const code = await runCli(args, s.env, c.io)
      const text = await fs.readFile(s.log, "utf8")
      return { code, said: [...c.out, ...c.err].join(""), left: ["198.51.100.7", OTHER].filter((ip) => text.includes(ip)) }
    }
    const run = (s: { d: string }) => path.join(s.d, RUN_FILE)
    const ALL = ["198.51.100.7", OTHER]

    it("purges what was confirmed and nothing else on the list", async () => {
      const s = await setup()
      await fs.writeFile(s.env.GIDEON_PURGE_FILE, `ips: [198.51.100.7, ${OTHER}]\n`)
      await confirmRun(s.env.GIDEON_PURGE_FILE, ids({ ips: [OTHER] }))
      expect((await fs.stat(run(s))).mode & 0o777).toBe(0o600)
      expect(await apply(s)).toMatchObject({ code: 0, left: ["198.51.100.7"] })
      // The values are gone from it, and a second start by the same trigger deletes nothing.
      expect(await fs.readFile(run(s), "utf8")).not.toContain(OTHER)
      const again = await apply(s)
      expect(again).toMatchObject({ code: 0, left: ["198.51.100.7"] })
      expect(again.said).toMatch(/Nothing to do/)
      expect((await fs.readdir(s.d)).filter((n) => n.endsWith(".tmp"))).toEqual([])
    })

    it("refuses a second confirmation while one is waiting, but not after it is done or stale", async () => {
      const s = await setup()
      await confirmRun(s.env.GIDEON_PURGE_FILE, ids({ ips: ["198.51.100.7"] }))
      const before = await fs.readFile(run(s), "utf8")
      await expect(confirmRun(s.env.GIDEON_PURGE_FILE, ids({ ips: [OTHER] }))).rejects.toThrow(RunWaitingError)
      expect(await fs.readFile(run(s), "utf8")).toBe(before)
      expect(await apply(s)).toMatchObject({ code: 0, left: [OTHER] })
      await confirmRun(s.env.GIDEON_PURGE_FILE, ids({ ips: [OTHER] }))
      expect(await apply(s)).toMatchObject({ code: 0, left: [] })

      const t = await setup()
      await confirmRun(t.env.GIDEON_PURGE_FILE, ids({ ips: ["198.51.100.7"] }), Date.now() - RUN_TTL_MS - 1000)
      await confirmRun(t.env.GIDEON_PURGE_FILE, ids({ ips: [OTHER] }))
      expect(await apply(t)).toMatchObject({ code: 0, left: ["198.51.100.7"] })
    })

    it("deletes nothing when it is stale, unless all is asked for", async () => {
      const s = await setup()
      await confirmRun(s.env.GIDEON_PURGE_FILE, ids({ ips: [OTHER] }), Date.now() - RUN_TTL_MS - 1000)
      const r = await apply(s)
      expect(r).toMatchObject({ code: 1, left: ALL })
      expect(r.said).toMatch(/Nothing deleted/)
      expect(await apply(s, [...APPLY, "--all"])).toMatchObject({ code: 0, left: [OTHER] })
    })

    it("deletes nothing when it is damaged", async () => {
      const at = new Date().toISOString()
      const identifiers = { ips: ["198.51.100.7"] }
      for (const text of [
        "", "{", "null", "[]", "{}",
        JSON.stringify({ identifiers }),
        JSON.stringify({ at: "yesterday", identifiers }),
        JSON.stringify({ at: new Date(Date.now() + 86_400_000).toISOString(), identifiers }),
        JSON.stringify({ at }),
        JSON.stringify({ at, identifiers: {} }),
        JSON.stringify({ at, identifiers: { ips: ["0.0.0.0/0"] } }),
        JSON.stringify({ at, identifiers: { ...identifiers, more: ["x"] } }),
      ]) {
        const s = await setup()
        await fs.writeFile(run(s), text)
        const r = await apply(s)
        expect(r, text).toMatchObject({ code: 1, left: ALL })
        expect(r.said).toMatch(/Nothing deleted/)
        expect(r.said).not.toContain("198.51.100.7")
      }
    })

    it("purges the whole list when there is none, also long after a finished run", async () => {
      expect(await apply(await setup())).toMatchObject({ code: 0, left: [OTHER] })
      const s = await setup()
      await fs.writeFile(run(s), JSON.stringify({ at: new Date(Date.now() - RUN_TTL_MS - 1000).toISOString(), done: true }))
      expect(await apply(s)).toMatchObject({ code: 0, left: [OTHER] })
    })

    it("with --confirmed never purges the whole list, whatever the run file is", async () => {
      const CONFIRMED = [...APPLY, "--confirmed"]
      const old = new Date(Date.now() - RUN_TTL_MS - 1000).toISOString()
      // Missing, finished long ago, damaged: each could be met by a trigger that comes late.
      for (const text of [null, JSON.stringify({ at: old, done: true }), "{"]) {
        const s = await setup()
        if (text !== null) await fs.writeFile(run(s), text)
        const r = await apply(s, CONFIRMED)
        expect(r, String(text)).toMatchObject({ code: 1, left: ALL })
        expect(r.said).toMatch(/Nothing deleted/)
      }
      const s = await setup()
      await confirmRun(s.env.GIDEON_PURGE_FILE, ids({ ips: [OTHER] }))
      // Without --apply it only counts, and the confirmation stays.
      expect(await apply(s, ["--confirmed"])).toMatchObject({ code: 0, left: ALL, said: expect.stringMatching(/live log: 1 matching/) })
      expect(await apply(s, CONFIRMED)).toMatchObject({ code: 0, left: ["198.51.100.7"] })
      expect(await apply(s, CONFIRMED)).toMatchObject({ code: 0, left: ["198.51.100.7"], said: expect.stringMatching(/Nothing to do/) })
      expect(await apply(s, [...CONFIRMED, "--all"])).toMatchObject({ code: 2, left: ["198.51.100.7"] })
      expect(await apply({ ...s, env: { ...s.env, GIDEON_PURGE_FILE: "" } }, CONFIRMED)).toMatchObject({ code: 1, left: ["198.51.100.7"] })
    })

    it("is started with --confirmed by the example unit", async () => {
      const unit = await fs.readFile("deploy/examples/gideon-purge.service", "utf8")
      expect(/^ExecStart=.*$/m.exec(unit)![0]).toMatch(/ --apply --confirmed --writer-stopped'$/)
    })

    it("never runs together with the rotation in the example units", async () => {
      const unit = async (name: string) => {
        const text = await fs.readFile(`deploy/examples/${name}`, "utf8")
        const start = [...text.matchAll(/^ExecStart(?:Pre)?=(.*)$/gm)].map((m) => m[1])
        expect(start, name).toHaveLength(1)
        // What systemd would replace.
        expect(start[0]).not.toMatch(/[$%\\"]/)
        const [, options, lock, command] = /^\/usr\/bin\/flock ((?:-\w \d+ |-\w )+)(\/\S+) (\/.*)$/.exec(start[0])!
        return { text, options, lock, command }
      }
      const purge = await unit("gideon-purge.service")
      const rotation = await unit("gideon-logrotate.service")
      expect(purge.lock).toBe("/run/gideon-log.lock")
      expect(rotation.lock).toBe(purge.lock)
      // Whoever can open the file can hold the lock.
      for (const { text } of [purge, rotation]) expect(text).toMatch(/^UMask=0077$/m)

      // With the lock first, gideon runs on while the purge waits.
      const [, stop, exec] = /^\/bin\/sh -c '([^']*) && ([^']*)'$/.exec(purge.command)!
      expect(stop).toMatch(/ stop gideon$/)
      const [, kill, limit] = /^\/usr\/bin\/docker exec gideon-dashboard timeout -k (\d+) (\d+) node /.exec(exec)!.map(Number)
      const wait = Number(/^-w (\d+) $/.exec(purge.options)![1])
      const total = Number(/^TimeoutStartSec=(\d+)min$/m.exec(purge.text)![1]) * 60
      // The unit never ends before the CLI in the container does. Two minutes to stop gideon.
      expect(total).toBeGreaterThanOrEqual(wait + 120 + limit + kill)

      // A rotation that is skipped is no failure, and one that runs is never cut off.
      const skipped = /^-n -E (\d+) $/.exec(rotation.options)![1]
      expect(rotation.text).toMatch(new RegExp(`^SuccessExitStatus=${skipped}$`, "m"))
      expect(rotation.text).toMatch(/^TimeoutStartSec=infinity$/m)
    })

    it("keeps the confirmation when the purge fails", async () => {
      const s = await setup()
      await confirmRun(s.env.GIDEON_PURGE_FILE, ids({ ips: ["198.51.100.7"] }))
      const before = await fs.readFile(run(s), "utf8")
      await fs.chmod(s.d, 0o500)
      try {
        expect(await apply(s)).toMatchObject({ code: 1, left: ALL })
      } finally {
        await fs.chmod(s.d, 0o700)
      }
      expect(await fs.readFile(run(s), "utf8")).toBe(before)
    })
  })

  it("also looks for what is always masked, but never for host names", async () => {
    const { d, log, env } = await setup()
    const mine = line(ev({ SourceIp: "100.64.3.4", RemoteAddr: "100.64.3.4:1" }))
    const listed = line(ev({ User: "example-user" }))
    const scanner = line(ev({ HostHTTPRequest: "trap.example.org", HeadersMap: { Host: ["trap.example.org"] } }))
    await fs.appendFile(log, [mine, listed, scanner].join("\n") + "\n")
    await fs.writeFile(path.join(d, LIST_FILE), JSON.stringify({ version: 1, ips: [], hostnames: ["example.org"], usernames: ["example-user"] }))
    const c = io()
    expect(await runCli(["--apply", "--writer-stopped"], { ...env, DASHBOARD_OWNER_IDENTIFIERS: "trap.example.org" }, c.io)).toBe(0)
    expect((await fs.readFile(log, "utf8")).trim().split("\n")).toEqual([line(ev({})), scanner])
  })

  it("runs as a plain Node script (type stripping, no extra packages)", async () => {
    const { log, env } = await setup()
    const run = (args: string[]) =>
      spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", "scripts/purge-own-data.mjs", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, ...env },
        encoding: "utf8",
      })
    const guarded = run(["--apply"])
    expect(guarded.status).toBe(2)
    expect(guarded.stderr).toMatch(/--writer-stopped/)
    const dry = run([])
    expect(dry.status).toBe(0)
    expect(dry.stdout).toMatch(/live log: 1 matching/)
    expect(await fs.readFile(log, "utf8")).toContain("198.51.100.7")
  })

  it("fails cleanly on a bad identifiers file", async () => {
    const { env } = await setup()
    await fs.writeFile(env.GIDEON_PURGE_FILE, "ips: [definitely-secret-value]\n")
    const c = io()
    expect(await runCli([], env, c.io)).toBe(1)
    expect(c.err.join("")).toMatch(/bad_ip at ips\[0\]/)
    expect(c.err.join("")).not.toContain("definitely-secret-value")
  })
})

describe("alert history", () => {
  it("removes matching groups and entries left empty; keeps ungrouped entries", () => {
    const m = buildMatcher(ids({ ips: ["203.0.113.0/24"], usernames: ["example-user"] }))
    const entries = [
      { id: "a", groupBy: "SourceIp", groups: [{ key: "203.0.113.1", count: 2 }] },
      { id: "b", groupBy: "SourceIp", groups: [{ key: "203.0.113.2", count: 1 }, { key: "192.0.2.1", count: 4 }] },
      { id: "c", groupBy: "User", groups: [{ key: "example-user", count: 1 }] },
      { id: "d", groupBy: null, groups: [{ key: "", count: 9 }] },
      { id: "e", groupBy: "SourceIp", groups: [{ key: "192.0.2.3", count: 1 }] },
    ]
    const r = filterHistory(entries, m)
    expect(r.removedEntries).toBe(2)
    expect(r.removedGroups.total).toBe(3)
    expect(r.removedGroups.byCategory).toMatchObject({ ips: 2, usernames: 1 })
    expect(r.kept.map((e) => e.id)).toEqual(["b", "d", "e"])
    expect(r.kept[0].groups).toEqual([{ key: "192.0.2.1", count: 4 }])
    expect(filterHistory(r.kept, m).removedGroups.total).toBe(0)
  })
})

describe("audit line", () => {
  it("holds time, source and counts only", () => {
    const l = auditLine(
      { source: "ui", action: "confirm", stores: { events: 2, alerts: 1 }, rawLogRequested: true },
      new Date("2026-01-01T00:00:00Z"),
    )
    expect(l.endsWith("\n")).toBe(true)
    expect(Object.keys(JSON.parse(l))).toEqual(["at", "source", "action", "stores", "rawLogRequested"])
    expect(JSON.parse(l).at).toBe("2026-01-01T00:00:00.000Z")
  })
})
