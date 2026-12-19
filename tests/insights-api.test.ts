import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import type { GideonEvent, IpProfile, SessionDetail, Stats } from "@/lib/types"

// Drill-down and filter APIs over a small demo log: documentation IPs, made-up services.

let dir: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "insights-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => vi.unstubAllEnvs())

const A = "203.0.113.10" // LLM SSH session + HTTP probe
const B = "198.51.100.20" // plain SSH brute force
const C = "192.0.2.30" // service with no config on this host, answered by the LLM handler

const MIN = 60_000
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * MIN).toISOString().replace(/\.\d+Z$/, "Z")

function ev(e: Partial<GideonEvent>): GideonEvent {
  return {
    DateTime: at(30), RemoteAddr: `${e.SourceIp}:40000`, Protocol: "SSH", Command: "", CommandOutput: "", Status: "Stateless",
    Msg: "", ID: "", Environ: "", User: "", Password: "", Client: "", Headers: "", Cookies: "", UserAgent: "", HostHTTPRequest: "",
    Body: "", HTTPMethod: "", RequestURI: "", Description: "", SourceIp: "", SourcePort: "40000", TLSServerName: "", Handler: "",
    ...e,
  }
}

const EVENTS: GideonEvent[] = [
  // A: login, then an LLM-answered session (service configured with LLMHoneypot).
  ev({ DateTime: at(50), SourceIp: A, Description: "SSH decoy LLM", Msg: "New SSH Login Attempt", User: "root", Password: "example-pass" }),
  ev({ DateTime: at(49), SourceIp: A, Description: "SSH decoy LLM", Status: "Start", ID: "sess-1", User: "root", Password: "example-pass" }),
  ev({ DateTime: at(48), SourceIp: A, Description: "SSH decoy LLM", Status: "Interaction", ID: "sess-1", User: "root", Command: "uname -a", Handler: "LLMHoneypot" }),
  ev({ DateTime: at(47), SourceIp: A, Description: "SSH decoy LLM", Status: "Interaction", ID: "sess-1", User: "root", Command: "  whoami  ", Handler: "LLMHoneypot" }),
  ev({ DateTime: at(46), SourceIp: A, Description: "SSH decoy LLM", Status: "End", ID: "sess-1", User: "root" }),
  ev({ DateTime: at(40), SourceIp: A, Protocol: "HTTP", Description: "Web decoy", HTTPMethod: "GET", RequestURI: "/.env", UserAgent: "ExampleScanner/1.0" }),
  // B: plain SSH (static service).
  ev({ DateTime: at(20), SourceIp: B, Description: "SSH decoy", User: "admin", Password: "admin" }),
  ev({ DateTime: at(19), SourceIp: B, Description: "SSH decoy", User: "admin", Password: "123456" }),
  ev({ DateTime: at(18), SourceIp: B, Description: "SSH decoy", User: "test", Password: "test" }),
  // C: no config for this description; one event shows the LLM handler.
  ev({ DateTime: at(10), SourceIp: C, Description: "Remote LLM decoy", User: "pi", Password: "raspberry" }),
  ev({ DateTime: at(9), SourceIp: C, Description: "Remote LLM decoy", Status: "Interaction", ID: "sess-2", Command: "ls", Handler: "LLMHoneypot" }),
]

const SERVICES: Record<string, string> = {
  "ssh-llm.yaml": `protocol: ssh\naddress: ":2222"\ndescription: SSH decoy LLM\ncommands:\n  - regex: ^(.+)$\n    plugin: LLMHoneypot\n`,
  "ssh.yaml": `protocol: ssh\naddress: ":22"\ndescription: SSH decoy\ncommands:\n  - regex: ^(.+)$\n    handler: "command not found"\n`,
  "http.yaml": `protocol: http\naddress: ":80"\ndescription: Web decoy\ncommands:\n  - regex: .*\n    handler: ok\n`,
}

async function setup() {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  const log = path.join(d, "gideon.log")
  const lines = [...EVENTS].reverse().map((e) => JSON.stringify({ level: "info", msg: "New Event", event: e }))
  await fs.writeFile(log, ["not json", JSON.stringify({ msg: "Init service ssh" }), ...lines].join("\n") + "\n")
  const svcDir = path.join(d, "services")
  await fs.mkdir(svcDir)
  for (const [f, y] of Object.entries(SERVICES)) await fs.writeFile(path.join(svcDir, f), y)
  const geo = path.join(d, "geo.json")
  await fs.writeFile(
    geo,
    JSON.stringify({
      [A]: { country: "XA", countryName: "Eastmarch", city: "Example City", lat: 10, lon: 20, asn: "AS64500", org: "Example Net" },
      [B]: { country: "XB", countryName: "Northvale", city: "", lat: -5, lon: 30, asn: "AS64501", org: "Sample Hosting" },
    }),
  )
  const env = {
    GIDEON_LOG_FILE: log,
    GIDEON_SERVICES_DIR: svcDir,
    GIDEON_DEMO: "false",
    GIDEON_ENV_FILE: path.join(d, ".env"),
    DASHBOARD_DATA_DIR: d,
    DASHBOARD_GEO_FILE: geo,
  }
  vi.resetModules()
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  return {
    events: await import("@/app/api/events/route"),
    ip: await import("@/app/api/insights/ip/route"),
    session: await import("@/app/api/insights/session/route"),
  }
}

const get = (p: string) => new NextRequest(`http://localhost${p}`)
async function json<T>(res: Response | Promise<Response>): Promise<{ status: number; body: T }> {
  const r = await res
  return { status: r.status, body: (await r.json()) as T }
}
type Page = { total: number; items: GideonEvent[]; nextCursor: string | null; histogram?: { counts: number[] } }

describe("events API filters", () => {
  it("returns every event newest first with a histogram, skipping non-event lines", async () => {
    const { events } = await setup()
    const { status, body } = await json<Page>(events.GET(get("/api/events?range=all")))
    expect(status).toBe(200)
    expect(body.total).toBe(EVENTS.length)
    expect(body.items[0].SourceIp).toBe(C)
    expect(body.items.at(-1)?.Msg).toBe("New SSH Login Attempt")
    expect(body.histogram?.counts.reduce((a, b) => a + b, 0)).toBe(EVENTS.length)
  })

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty", "nope"])(
    "treats an unknown or inherited range name (%s) as all time",
    async (r) => {
      const { events } = await setup()
      const { status, body } = await json<Page>(events.GET(get(`/api/events?range=${r}`)))
      expect(status).toBe(200)
      expect(body.total).toBe(EVENTS.length)
    },
  )

  it.each(["constructor", "toString", "__proto__", "valueOf"])("stats falls back to 24h for an inherited range name (%s)", async (r) => {
    await setup()
    const stats = await import("@/app/api/stats/route") // sets the compute hook; replace it after
    const g = globalThis as { __statsCompute?: (range: string) => Promise<unknown>; __statsCache?: Map<string, unknown> }
    const prev = g.__statsCompute
    const seen: string[] = []
    g.__statsCache?.clear()
    g.__statsCompute = async (range) => (seen.push(range), { range })
    try {
      const res = await stats.GET(get(`/api/stats?range=${r}`))
      expect(res.status).toBe(200)
      expect(seen).toEqual(["24h"])
    } finally {
      g.__statsCompute = prev
      g.__statsCache?.clear()
    }
  })

  it.each([
    ["ip", `ip=${B}`, 3],
    ["user", "user=admin", 2],
    ["password", "password=raspberry", 1],
    ["command (trimmed match)", "command=whoami", 1],
    ["uri", "uri=%2F.env", 1],
    ["method", "method=GET", 1],
    ["ua", "ua=ExampleScanner%2F1.0", 1],
    ["service", "service=SSH+decoy", 3],
    ["session", "session=sess-1", 4],
    ["status", "status=Interaction", 3],
    ["q (substring, any field)", "q=uname", 1],
    ["country (via geo file)", "country=XA", 6],
    ["asn (via geo file)", "asn=AS64501", 3],
    ["combined", `ip=${A}&status=End`, 1],
    ["exact, not substring", "user=adm", 0],
  ])("filters by %s", async (_, qs, n) => {
    const { events } = await setup()
    const { body } = await json<Page>(events.GET(get(`/api/events?range=all&${qs}`)))
    expect(body.total).toBe(n)
  })

  it("filters a time window with from/to", async () => {
    const { events } = await setup()
    const from = Date.now() - 25 * MIN
    const to = Date.now() - 15 * MIN
    const { body } = await json<Page>(events.GET(get(`/api/events?range=all&from=${from}&to=${to}`)))
    expect(body.items.map((e) => e.SourceIp)).toEqual([B, B, B])
  })

  it("pages with a cursor and clamps the page size", async () => {
    const { events } = await setup()
    const first = await json<Page>(events.GET(get("/api/events?range=all&pageSize=1")))
    expect(first.body.items).toHaveLength(10) // minimum page size
    expect(first.body.nextCursor).toBe("10")
    const second = await json<Page>(events.GET(get("/api/events?range=all&pageSize=1&cursor=10")))
    expect(second.body.total).toBe(-1)
    expect(second.body.items).toHaveLength(1)
    expect(second.body.nextCursor).toBeNull()
  })
})

describe("LLM kind derivation", () => {
  it("splits LLM-backed services into their own kind on every event", async () => {
    const { events } = await setup()
    const { body } = await json<Page>(events.GET(get("/api/events?range=all")))
    const kinds = Object.fromEntries(body.items.map((e) => [`${e.SourceIp} ${e.Status} ${e.Command}`, e.Kind]))
    // Configured with LLMHoneypot: the login attempt and the End event are SSH-LLM too.
    expect(kinds[`${A} Stateless `]).toBe("SSH-LLM")
    expect(kinds[`${A} End `]).toBe("SSH-LLM")
    expect(kinds[`${A} Start `]).toBe("SSH-LLM")
    // Static service stays plain SSH; HTTP stays HTTP.
    expect(body.items.filter((e) => e.SourceIp === B).every((e) => e.Kind === "SSH")).toBe(true)
    expect(body.items.find((e) => e.Protocol === "HTTP")?.Kind).toBe("HTTP")
    // No config here, but the LLM handler answered one event: the whole service is SSH-LLM.
    expect(body.items.filter((e) => e.SourceIp === C).every((e) => e.Kind === "SSH-LLM")).toBe(true)
  })

  it("never merges SSH-LLM into SSH in the protocol filter", async () => {
    const { events } = await setup()
    const llm = await json<Page>(events.GET(get("/api/events?range=all&protocol=ssh-llm")))
    const ssh = await json<Page>(events.GET(get("/api/events?range=all&protocol=SSH")))
    expect(llm.body.total).toBe(7)
    expect(ssh.body.total).toBe(3)
    expect(llm.body.items.every((e) => e.Kind === "SSH-LLM")).toBe(true)
  })

  it("reports SSH-LLM separately in stats, timeline and LLM totals", async () => {
    await setup()
    const { loadEvents } = await import("@/lib/server/events")
    const { computeStats } = await import("@/lib/server/stats")
    const { events } = await loadEvents()
    const stats: Stats = computeStats(events, "24h", { source: "log", logFile: "x" })
    const protocols = Object.fromEntries(stats.protocols.map((p) => [p.key, p.count]))
    expect(protocols).toEqual({ "SSH-LLM": 7, SSH: 3, HTTP: 1 })
    const sum = (k: string) => stats.timeline.reduce((s, r) => s + Number(r[k] ?? 0), 0)
    expect(sum("SSH-LLM")).toBe(7)
    expect(sum("SSH")).toBe(3)
    expect(stats.extra?.llmTotals?.events).toBe(7)
    expect(stats.extra?.serviceActivity.find((s) => s.key === "SSH decoy LLM")?.kind).toBe("SSH-LLM")
  })

  it("follows the service config: removing the plugin turns the kind back to SSH", async () => {
    const { kindOf, serviceKind } = await import("@/lib/protocols")
    expect(serviceKind({ protocol: "ssh", address: ":1", commands: [{ regex: ".*", plugin: "LLMHoneypot" }] })).toBe("SSH-LLM")
    expect(serviceKind({ protocol: "http", address: ":1", fallbackCommand: { regex: ".*", plugin: "LLMHoneypot" } })).toBe("HTTP-LLM")
    expect(serviceKind({ protocol: "ssh", address: ":1", commands: [{ regex: ".*", handler: "x" }] })).toBe("SSH")
    expect(kindOf({ Protocol: "tcp" })).toBe("TCP")
    expect(kindOf({ Protocol: "SSH", Kind: "SSH-LLM" })).toBe("SSH-LLM")
  })
})

describe("IP profile API", () => {
  it("profiles one IP: sessions, credentials, commands, services, geo", async () => {
    const { ip } = await setup()
    const { status, body } = await json<IpProfile>(ip.GET(get(`/api/insights/ip?ip=${A}`)))
    expect(status).toBe(200)
    expect(body.total).toBe(6)
    expect(body.geo?.country).toBe("XA")
    expect(body.firstSeen! < body.lastSeen!).toBe(true)
    expect(body.sessions).toEqual([
      expect.objectContaining({ id: "sess-1", protocol: "SSH-LLM", user: "root", events: 4, commands: 2, service: "SSH decoy LLM" }),
    ])
    expect(body.credentials[0]).toMatchObject({ user: "root", password: "example-pass" })
    expect(body.commands.map((c) => c.key).sort()).toEqual(["uname -a", "whoami"])
    expect(body.uris).toEqual([{ key: "/.env", count: 1 }])
    expect(body.protocols.map((p) => p.key).sort()).toEqual(["HTTP", "SSH-LLM"])
    expect(body.serviceKinds).toEqual({ "SSH decoy LLM": "SSH-LLM", "Web decoy": "HTTP" })
    expect(body.recent).toHaveLength(6)
  })

  it("returns an empty profile for an unknown IP and 400 without one", async () => {
    const { ip } = await setup()
    const empty = await json<IpProfile>(ip.GET(get("/api/insights/ip?ip=192.0.2.99")))
    expect(empty.body.total).toBe(0)
    expect(empty.body.geo).toBeNull()
    expect((await ip.GET(get("/api/insights/ip"))).status).toBe(400)
    expect((await ip.GET(get(`/api/insights/ip?ip=${"1".repeat(65)}`))).status).toBe(400)
  })
})

describe("session API", () => {
  it("replays one session oldest first", async () => {
    const { session } = await setup()
    const { status, body } = await json<SessionDetail>(session.GET(get("/api/insights/session?id=sess-1")))
    expect(status).toBe(200)
    expect(body.events.map((e) => e.Status)).toEqual(["Start", "Interaction", "Interaction", "End"])
    expect(body).toMatchObject({ ip: A, protocol: "SSH-LLM", user: "root", password: "example-pass", service: "SSH decoy LLM" })
    expect(body.geo?.countryName).toBe("Eastmarch")
  })

  it("404s an unknown session and 400s a missing id", async () => {
    const { session } = await setup()
    expect((await session.GET(get("/api/insights/session?id=nope"))).status).toBe(404)
    expect((await session.GET(get("/api/insights/session"))).status).toBe(400)
  })
})
