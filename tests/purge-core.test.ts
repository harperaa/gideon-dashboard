import { spawnSync } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  auditLine,
  buildMatcher,
  filterHistory,
  listLogFiles,
  parseIdentifiers,
  processLogs,
  PurgeFileError,
  runCli,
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

  async function setup(name: string) {
    const d = await fs.mkdtemp(path.join(dir, `${name}-`))
    const log = path.join(d, "gideon.log")
    const live = [line(other), line(mine), "not json", line(mine, "Event published"), line(mine2), line(other)].join("\n") + "\n"
    await fs.writeFile(log, live, { mode: 0o640 })
    await fs.writeFile(log + ".1", [line(mine), line(other)].join("\n") + "\n")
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
    expect(await fs.readFile(log + ".1", "utf8")).toBe(line(other) + "\n")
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
    await fs.writeFile(log, [line(ev({ SourceIp: "198.51.100.7" })), line(ev({}))].join("\n") + "\n")
    await fs.writeFile(idsFile, "ips: [198.51.100.7]\n")
    const env = { GIDEON_PURGE_FILE: idsFile, GIDEON_LOG_FILE: log, GIDEON_PURGE_AUDIT: path.join(d, "audit.log") }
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
      { source: "ui", action: "confirm", alertHistory: { entries: 1, groups: { total: 1, byCategory: { ips: 1, usernames: 0, userAgents: 0, strings: 0 } } }, rawLogRequested: true },
      new Date("2026-01-01T00:00:00Z"),
    )
    expect(l.endsWith("\n")).toBe(true)
    expect(Object.keys(JSON.parse(l))).toEqual(["at", "source", "action", "alertHistory", "rawLogRequested"])
    expect(JSON.parse(l).at).toBe("2026-01-01T00:00:00.000Z")
  })
})
