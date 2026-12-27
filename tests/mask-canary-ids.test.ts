import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm, plainMasks } from "@/lib/mask-ref"
import { canaryItem } from "@/lib/notebook/items"
import { normalizeValue } from "@/lib/notebook/types"
import { buildMatcher } from "@/lib/purge/core"
import { fakeLive, setup, type Own } from "./always-mask-fixture"
import { A, analysis, canary, ev, iso } from "./thread-events"

// The three fields of a used canary that gideon builds from the address a service listens on.
// The ID has it with dashes only, and at most 24 characters of it.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await setup({ events: [] })
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
const list = (lists: object) => fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ...lists }))
const mask = async () => (await import("@/lib/server/always-mask")).maskOut
const resolve = async () => (await import("@/lib/server/always-mask")).resolveText

const HASH = "0a1b2c3d4e"
/** gideon's rule for the ID (slug and derivedID in its internal/canary). */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
const idOf = (service: string, location: string) => `prompt-bait-${service}-${slug(location).slice(0, 24).replace(/-$/, "")}-${HASH}`

const V4 = "192.0.2.10"
const V6 = "2001:db8:1234:5678::10"
const V6_LONG = "2001:db8:1234:5678:9abc:def0:1234:10"
const HOST = "host.example.com"
const HOST_LONG = "a-rather-long-name.example.com"

/** listen address, what is listed, the masks in the ID and in the location */
const CASES: [string, string, string, string, string][] = [
  ["IPv4", `${V4}:22`, V4, "***.***.***.10-22", "***.***.***.10:22"],
  ["IPv6", `[${V6}]:22`, V6, "****:…:10-22", "[****:…:10]:22"],
  ["IPv6, cut", `[${V6_LONG}]:22`, V6_LONG, "****:…:10", "[****:…:10]:22"],
  ["host name", `${HOST}:22`, HOST, "****.com-22", "****.com:22"],
  ["host name, cut", `${HOST_LONG}:22`, HOST_LONG, "****.com", "****.com:22"],
]
const LISTS = { ips: "ips", maskOnlyIps: "maskOnlyIps", hostnames: "hostnames" } as const
const ROWS = CASES.flatMap(([name, location, value, inId, inPlace]) =>
  Object.values(LISTS).filter((key) => key === "hostnames" || !name.startsWith("host")).map((key) => ({ name: `${name} on ${key}`, location, value, inId, inPlace, lists: { [key]: [value] } })))
/** Beginnings of the values, with dots, colons and dashes. */
const PARTS = [V4, V6, HOST, HOST_LONG].flatMap((v) => [v, slug(v)]).concat("2001:db8:1234", "2001-db8-1234", "a-rather", "host-ex")
const expectClean = (text: string, where = "") => {
  for (const p of PARTS) expect(text.toLowerCase(), where).not.toContain(p)
}

describe("the ID of a canary", () => {
  it.each(ROWS)("$name is masked, and works as a reference", async ({ location, inId, inPlace, lists }) => {
    list(lists)
    const [maskOut, resolveText] = [await mask(), await resolve()]
    const id = idOf("ssh", location)
    for (const [before, after] of [["", ""], ["used ", ", again"], ["/events?q=", "&range=all"], ['{"id":"', '"}'], ["x_", "\n"]]) {
      const text = before + id + after
      const out = maskOut(text)
      expect(plainMasks(out)).toBe(`${before}prompt-bait-ssh-${inId}-${HASH}${after}`)
      expect(resolveText(out)).toBe(text)
      expect(resolveText(linkForm(out))).toBe(text)
    }
    const masked = maskOut(id)
    expect(normalizeValue("canary", masked)).toBe(masked)
    expect(plainMasks(maskOut(`ssh ${location}`))).toBe(`ssh ${inPlace}`)
    expect(plainMasks(maskOut(id.toUpperCase()))).toContain("PROMPT-BAIT-SSH-*")
  })

  const shown = async (id: string) => plainMasks((await mask())(id))
  it("with a name below a listed one, however much of that is left", async () => {
    list({ hostnames: ["example.com"] })
    for (const sub of ["", "www.", "a.b.", "web-01.", "name-of-19-letters-x.", "a-name-of-many-more-letters."]) {
      const id = idOf("http", `${sub}example.com:80`)
      expect(await shown(id), id).toMatch(/^prompt-bait-http-\*{4}(?:\.com)?(?:-80?)?-0a1b2c3d4e$/)
    }
  })
  it("with an address in a listed range, in any spelling", async () => {
    list({ maskOnlyIps: ["2001:db8::/32", "198.51.100.0/24"] })
    for (const a of ["2001:db8::1", "2001:0db8:0:0:0:0:0:7", "2001:DB8:ffff:1:2:3:4:5", "2001:db8:1:2::", "2001:db8:0:0:1::"]) {
      expect(await shown(idOf("mcp", `[${a}]:8000`)), a).toMatch(/^prompt-bait-mcp-\*{4}:…:\w{1,4}(?:-80*)?-0a1b2c3d4e$/)
    }
    expect(await shown(idOf("mcp", "198.51.100.7:8000"))).toBe(`prompt-bait-mcp-***.***.***.7-8000-${HASH}`)
  })
  it("of a secret in a bait file, and one that was cut off elsewhere", async () => {
    list({ hostnames: [HOST], ips: [V6] })
    expect(await shown(`bait-password-db-host-example-com-${HASH}`)).toBe(`bait-password-db-****.com-${HASH}`)
    expect(await shown("see prompt-bait-ssh-host-exam")).toBe("see prompt-bait-ssh-****.com")
  })
  it("is left alone without a listed value, and so is other text", async () => {
    list({ hostnames: [HOST, "db"], ips: [V6, V4] })
    for (const text of [
      idOf("ssh", ":22"), idOf("ssh", "203.0.113.5:22"), idOf("ssh", "other.example.org:22"), idOf("ssh", "[2001:db8:1::10]:22"), idOf("ssh", "[2001:db8:1111:2222:3333:4444:5555:6666]:22"),
      `prompt-bait-bait-env-5f6a7b8c9d`, `bait-aws-backup-${HASH}`, "host-example-com", "2001-db8-1234-5678-10", "bait-ssh-host-example-com", "prompt-bait-", "prompt-bait-ssh",
    ]) expect(await shown(text), text).toBe(text)
  })
  it("doesn't take long, whatever is in the text", async () => {
    list({ hostnames: Array.from({ length: 100 }, (_, i) => `h${i}.example.com`), ips: Array.from({ length: 100 }, (_, i) => `2001:db8::${i}`) })
    const maskOut = await mask()
    const start = performance.now()
    for (const s of ["a-b-c-d-e-f", "2001-db8-a-b-c"]) maskOut(Array.from({ length: 2000 }, (_, i) => `prompt-bait-ssh-${s}-${i.toString(16)}-${HASH}`).join(" "))
    for (const s of ["prompt-bait-", "a-", "bait-a-", "0-"]) maskOut(`prompt-bait-ssh-${s.repeat(20_000)}`)
    expect(performance.now() - start).toBeLessThan(5000)
  })
  it("is nothing a purge selects by", () => {
    const m = buildMatcher({ ips: [V4, V6], usernames: [], userAgents: [], strings: [] } as Parameters<typeof buildMatcher>[0])
    for (const { location } of ROWS) expect(m.identify({ SourceIp: A, Msg: "Canary triggered", Canary: { CanaryID: idOf("ssh", location), Label: `ssh ${location}` } })).toEqual([])
  })
})

describe("every output", () => {
  const used = (location: string) => {
    const Canary = { CanaryID: idOf("ssh", location), Type: "prompt_bait", Label: `ssh ${location}`, PlacedIn: [{ Service: "ssh", Location: location }], Where: "command", Action: "echo", FirstHit: true, HitCount: 1, Revoked: false }
    const now = Date.now()
    return {
      Canary,
      events: [
        ev({ DateTime: iso(now - 9000), ID: "s-1", Status: "Start", User: "root" }),
        ev({ DateTime: iso(now - 8000), ID: "s-1", Command: `echo ${Canary.CanaryID}` }),
        canary({ DateTime: iso(now - 7000), ID: "s-1", Severity: "high", Canary }),
        analysis({ DateTime: iso(now - 6000), ID: "s-1", Analysis: { Status: "ok", Summary: `It used ${Canary.CanaryID} (${Canary.Label}).`, IOCs: [Canary.CanaryID] } }),
      ],
    }
  }

  it.each(ROWS)("for $name", async ({ location, inId, lists }) => {
    const { Canary, events } = used(location)
    const id = Canary.CanaryID
    own.cleanup()
    own = await setup({ events, env: { GIDEON_CANARY_URL: "http://127.0.0.1:2117", GIDEON_CANARY_TOKEN: "example-token" } })
    list(lists)
    fs.writeFileSync(path.join(own.dir, "alert-history.json"), JSON.stringify([{ id: "h1", ruleId: "r1", ruleName: `Use of ${id}`, severity: "warning", firedAt: iso(Date.now()), groups: [{ key: id, count: 1 }, { key: Canary.Label, count: 1 }], deliveries: [] }]))
    const maskOut = await mask()
    const ref = encodeURIComponent(linkForm(maskOut(id)))
    const want = `prompt-bait-ssh-${inId}-${HASH}`

    const read = async (url: string, has = true) => {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      const text = await res.text()
      expectClean(text, url)
      if (has) expect(plainMasks(text), url).toContain(want)
      return text
    }
    for (const url of ["/api/events?range=all&withStats=1", "/api/threads/automation?range=all", `/api/threads/events?range=all&ip=${A}`, "/api/insights/session?id=s-1", "/api/insights/context?session=s-1", "/api/analyses?range=all", "/api/alerts/history", "/api/stats?range=all"]) await read(url)
    for (const url of ["/api/threads?range=all", "/api/threads?range=all&view=sessions", `/api/threads/attacker?range=all&ip=${A}`]) await read(url, false)

    // The search finds the same by the ID and by its reference.
    for (const q of [encodeURIComponent(id), ref]) {
      expect((JSON.parse(await read(`/api/events?range=all&q=${q}`)) as { items: object[] }).items).toHaveLength(3)
      expect((JSON.parse(await read(`/api/threads?range=all&q=${q}`, false)) as { items: object[] }).items).toHaveLength(1)
    }
    expect((await own.post<{ text: string }>("/api/mask", { text: id })).body.text).toBe(maskOut(id))

    // The notebook takes the masked item, keeps the real one and exports masks.
    const item = maskOut(canaryItem({ id, type: "prompt_bait", label: Canary.Label, action: "echo" }))
    const { status, body } = await own.post<{ id: string }>("/api/notebook", { op: "addItem", title: `Case ${id}`, item, note: `See ${id}` })
    expect(status).toBe(200)
    expect(own.read("ir-notebook.json")).toContain(`"${id}"`)
    for (const url of ["/api/notebook", `/api/notebook/investigations/${body.id}`, "/api/notebook/export?format=md&raw=1", "/api/notebook/export?format=json&raw=1"]) await read(url)

    // The canaries page, and an answer of the analyst.
    const asked: string[] = []
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      asked.push(url)
      if (init?.method === "DELETE") return new Response(null, { status: 204 })
      if (url.endsWith("/analyst/ask") || url.includes(":2114")) return Response.json({ answer: `It was ${id} at ${location}.`, provider: "p", model: "m" })
      const one = { id, type: "prompt_bait", label: Canary.Label, createdAt: iso(0), placements: [{ service: "ssh", location }], hitCount: 1 }
      return Response.json(url.includes("/hits") ? { hits: events.slice(2, 3) } : url.endsWith(id) ? one : { canaries: [one] })
    })
    await read("/api/canaries")
    await read(`/api/canaries/${ref}`)
    expect(JSON.parse(await read(`/api/canaries/${ref}/hits`, false))).toMatchObject({ hits: [{ action: "echo" }] })
    expect((await own.call(`/api/canaries/${encodeURIComponent(maskOut(id))}`, { method: "DELETE" })).status).toBe(204)
    expect(asked.slice(1)).toEqual([`http://127.0.0.1:2117/canaries/${id}`, `http://127.0.0.1:2117/canaries/${id}/hits?limit=100`, `http://127.0.0.1:2117/canaries/${id}`])
    const answer = await own.post<{ answer: string }>("/api/analyst/ask", { question: `What is ${maskOut(id)}?` })
    expectClean(JSON.stringify(answer.body))
    expect(plainMasks(answer.body.answer)).toContain(want)

    // A message that leaves the dashboard.
    const { buildRequest } = await import("@/lib/server/alerts/notify")
    const rule = { id: "r1", name: `Use of ${id}`, severity: "warning", window: "5m", thresholdOp: "gte", threshold: 1, groupBy: "Canary.CanaryID", conditions: [], channels: [] }
    for (const type of ["webhook", "slack"]) {
      const { payload } = buildRequest({ id: "c", name: "c", type, enabled: true, url: "https://example.com/hook" } as never, { rule: rule as never, firing: [{ key: id, count: 1 }], samples: events, at: new Date() })
      expectClean(payload)
      expect(payload).toContain(want)
    }

    // The live feed.
    vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113")
    vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
    const upstream = fakeLive(events[2])
    const stop = new AbortController()
    const reader = (await own.call(`/api/live?q=${ref}`, { signal: stop.signal })).body!.getReader()
    let text = ""
    while (!text.includes("event: event")) text += new TextDecoder().decode((await reader.read()).value)
    stop.abort()
    upstream.stop()
    expectClean(text)
    expect(plainMasks(text)).toContain(want)
  })
})
