import { execFileSync } from "node:child_process"
import dns from "node:dns/promises"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import nodeTls from "node:tls"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { OpenctiProblem, OpenctiResult } from "@/lib/opencti"
import { isAllowed, parseAddress } from "@/lib/server/opencti/address"
import { MARKER } from "./always-mask-fixture"
import { id, nothing, refusal, RIGHTS, SERVER, TOKEN, US, VERSION, withOpencti, type WithOpencti } from "./opencti-util"
import { endless, fakeClock, json, LISTS, pause, pub, SENSOR, standIn, until, type Reply } from "./otx-util"
import { ev, iso } from "./thread-events"

// What may be sent to OpenCTI, and where. Every check looks at what the stand-in received.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

/** Newer than the types that are installed; Node 22 has them too. */
const tls = nodeTls as typeof nodeTls & { getCACertificates: (type: "default") => string[]; setDefaultCACertificates: (certs: string[]) => void }

const HASH = "ab".repeat(32)
const DOWN = { kind: "unavailable", answered: false }
let on: WithOpencti
let logged: string[]
beforeEach(() => {
  logged = []
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(" ")))
})
afterEach(async () => {
  vi.useRealTimers()
  await on?.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("the server's address", () => {
  it.each([
    ["https://opencti.example.com", "https://opencti.example.com"], ["HTTPS://OpenCTI.example.com/", "https://opencti.example.com"], ["https://opencti.example.com:8443/cti/", "https://opencti.example.com:8443/cti"],
    ["https://opencti.example.com:443", "https://opencti.example.com"], [`https://[2001:DB8::1]`, "https://[2001:db8::1]"], ["https://3221225985", "https://192.0.2.1"],
  ])("%s is one", (raw, address) => expect(parseAddress(raw)).toBe(address))
  it.each([
    "http://opencti.example.com", "opencti.example.com", "https://", "https:opencti.example.com", "https://user@opencti.example.com", "https://user:secret@opencti.example.com", "https://opencti.example.com?a=1", "https://opencti.example.com?",
    "https://opencti.example.com/#x", "https://opencti.example.com/a b", " https://opencti.example.com", "https://opencti.example.com\n", "https://opencti.example.com\\@example.net", "https://opencti.example.com/%2e%2e/x", "ftp://opencti.example.com",
    "javascript:alert(1)", `https://${"x".repeat(300)}.example.com`, 1, null, {},
  ])("%j is none", (raw) => expect(parseAddress(raw)).toBeNull())

  const PRIVATE = ["10.1.2.3", "172.16.0.1", "192.168.1.1", "100.64.0.1", "fd00::1"]
  const NEVER = [
    "127.0.0.1", "127.8.8.8", "::1", "0.0.0.0", "::", "169.254.169.254", "169.254.1.1", "fe80::1", "fe80::1%en0", "224.0.0.1", "ff02::1", "240.0.0.1", "255.255.255.255", "192.0.2.1", "198.18.0.1", "100.100.100.200", "168.63.129.16", "fd00:ec2::254",
    "::ffff:127.0.0.1", "::ffff:10.1.2.3", "::ffff:a01:203", "::10.1.2.3", "64:ff9b::a01:203", "2002:a01:203::1", "::ffff:8.8.8.8", "2002:808:808::1", "010.1.2.3", "0x7f000001", "2130706433", "", "x",
  ]
  it("is a public one, or a private one that the environment names", () => {
    for (const ip of ["8.8.8.8", "2a00::1"]) expect(isAllowed(ip, false), ip).toBe(true)
    for (const ip of [...PRIVATE, ...NEVER]) expect(isAllowed(ip, false), ip).toBe(false)
    vi.stubEnv("DASHBOARD_OPENCTI_ALLOWED_PRIVATE_ADDRESSES", "10.1.2.0/24, 192.168.1.1,100.64.0.0/10,fd00::/16 ,172.16.0.1/32")
    for (const ip of PRIVATE) expect(isAllowed(ip, false), ip).toBe(true)
    // The mapped form is the same address.
    for (const ip of ["10.1.3.1", "192.168.1.2", "172.16.0.2", "fd01::1", "::ffff:10.1.3.1", ...NEVER.filter((n) => !/^::ffff:(?:10\.1\.2\.3|a01:203)$/.test(n))]) expect(isAllowed(ip, false), ip).toBe(false)
  })
  it.each(["0.0.0.0/0", "10.0.0.0/7", "::/0", "127.0.0.1", "169.254.169.254", "169.254.0.0/16", "8.8.8.8", "example.com", "10.1.2.3/33", "10.1.2.3/", "10.1.2", "*", "10.1.2.3;10.1.2.4", "::ffff:10.1.2.3"])("is no private one when the environment has an entry that isn't private space: %s", (entry) => {
    vi.stubEnv("DASHBOARD_OPENCTI_ALLOWED_PRIVATE_ADDRESSES", `10.1.2.3,${entry}`)
    for (const ip of [...PRIVATE, ...NEVER]) expect(isAllowed(ip, false), ip).toBe(false)
  })

  it.each([...PRIVATE, ...NEVER.slice(0, 20).filter((ip) => net.isIP(ip) && !ip.includes("%"))])("%s gets no request, by itself or by name", async (ip) => {
    on = await withOpencti({ address: `https://${net.isIPv6(ip) ? `[${ip}]` : ip}` })
    expect(await on.client.testServer()).toBe("address")
    on.client.setServer(TOKEN, "https://opencti.example.com")
    vi.spyOn(dns, "lookup").mockResolvedValue([{ address: pub(150), family: 4 }, { address: ip, family: net.isIP(ip) }] as never)
    expect(await on.client.testServer()).toBe("address")
    expect((await on.config()).down).toBe("address")
    expect(on.server.seen).toEqual([])
  })

  it("is resolved once, and the request goes to the address that was checked", async () => {
    on = await withOpencti({ address: "https://opencti.example.com:8443/cti" })
    const names = vi.spyOn(dns, "lookup").mockResolvedValueOnce([{ address: pub(150), family: 4 }] as never).mockResolvedValue([{ address: "127.0.0.1", family: 4 }] as never)
    const request = vi.spyOn(http, "request")
    expect(await on.client.lookupValue(pub(77))).toMatchObject({ kind: "answer" })
    expect(names.mock.calls).toEqual([["opencti.example.com", { all: true, family: 4 }]])
    const { lookup, agent, headers, path: to } = request.mock.calls[0][0] as unknown as https.RequestOptions
    expect([agent, to, (headers as Record<string, string>).Host]).toEqual([false, "/cti/graphql", "opencti.example.com:8443"])
    const given = await new Promise((r) => (lookup as unknown as (n: string, o: object, d: (...a: unknown[]) => void) => void)("opencti.example.com", {}, (...a) => r(a)))
    expect(given).toEqual([null, pub(150), 4])
    // The next one is checked again.
    expect(await on.client.lookupValue(pub(77))).toMatchObject({ ...DOWN, why: "address" })
    expect(on.server.seen).toHaveLength(1)
  })

  it("may be one of IPv6 only when there is none of IPv4", async () => {
    on = await withOpencti({ address: "https://opencti.example.com" })
    vi.spyOn(dns, "lookup").mockImplementation((async (_: string, { family }: { family: number }) => {
      if (family === 4) throw new Error("ENOTFOUND")
      return [{ address: "2001:db8::5", family: 6 }]
    }) as never)
    expect(await on.client.lookupValue(pub(77))).toMatchObject({ kind: "answer" })
  })
})

describe("listed values", () => {
  const URL6 = "2001:db8:7::9"
  const cases: [string, Parameters<typeof withOpencti>[0], string][] = [
    ["an address in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: pub(9) } }, pub(9)],
    ["a range in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.0/28" } }, pub(9)],
    ["an address on the list", { lists: { ips: [pub(9)] } }, pub(9)],
    ["a range on the list", { lists: { ips: ["203.0.113.8/30"] } }, pub(9)],
    ["an IPv6 range on the list", { lists: { ips: ["2001:db8:7::/48"] } }, URL6],
    ["another spelling of an address", { lists: { ips: [URL6] } }, "2001:0DB8:0007:0:0::9"],
    ["a mask-only address", { lists: { maskOnlyIps: [SENSOR, pub(9)] } }, pub(9)],
    ["a mask-only range", { lists: { maskOnlyIps: ["203.0.113.0/28"] } }, pub(9)],
    ["the sensor", {}, SENSOR],
    ["an address under host names", { lists: { hostnames: [pub(9)] } }, pub(9)],
    ["an address in a host name", { lists: { hostnames: ["ip-203-0-113-9.example.net"] } }, pub(9)],
    ["an address in the purge file", { purge: `ips:\n  - ${pub(9)}\n` }, pub(9)],
    ["a range in the purge file", { purge: "ips:\n  - 203.0.113.0/28\n" }, pub(9)],
    ["a string with the address in it", { purge: `strings:\n  - "from ${pub(9)} port"\n` }, pub(9)],
    ["a hash among the strings", { purge: `strings:\n  - ${HASH}\n` }, HASH],
    ["a hash in capitals", { purge: `strings:\n  - ${HASH.toUpperCase()}\n` }, HASH],
    ["a part of a hash", { purge: `strings:\n  - ${HASH.slice(0, 12)}\n` }, HASH],
    ["a hash as a username", { lists: { usernames: [HASH] } }, HASH],
    ["an address in the dashboard's environment", { env: { DASHBOARD_PUBLIC_URL: `https://${pub(9)}:3000` } }, pub(9)],
    ["the server's own address", {}, new URL(SERVER).hostname],
    ["a private address", {}, "10.1.2.3"],
    ["a shared address", {}, "100.64.1.1"],
    ["a documentation address", {}, "198.51.100.7"],
    ["a mapped address", {}, `::ffff:${pub(9)}`],
    ["a 6to4 address", {}, "2002:cb00:7109::1"],
    ["something else", {}, "example.com"],
  ]
  it.each(cases)("%s never leaves", async (_, options, value) => {
    on = await withOpencti(options)
    expect(on.client.gate().problems).toEqual([])
    expect(await on.client.lookupValue(value)).toEqual({ kind: "refused" })
    expect(await on.known.knownNow([value])).toEqual({})
    expect(on.server.seen).toEqual([])
    // The same setup lets others through.
    expect(await on.client.lookupValue(pub(77))).toMatchObject({ kind: "answer" })
    expect(await on.client.lookupValue("CD".repeat(32))).toMatchObject({ kind: "answer" })
    expect(on.cti.values()).toEqual([pub(77), "cd".repeat(32)])
  })

  it("nor do this machine's addresses, and one that is listed while the server's name is resolved", async () => {
    on = await withOpencti({ address: "https://opencti.example.com" })
    vi.spyOn(os, "networkInterfaces").mockReturnValue({ en0: [{ address: pub(41), family: "IPv4" }] } as never)
    expect(await on.client.lookupValue(pub(41))).toEqual({ kind: "refused" })
    vi.spyOn(dns, "lookup").mockImplementation((async () => {
      on.saveLists({ ips: [pub(77)] })
      return [{ address: pub(150), family: 4 }]
    }) as never)
    expect(await on.client.lookupValue(pub(77))).toEqual({ kind: "refused" })
    expect(on.server.seen).toEqual([])
  })

  it("a mask from the browser that stands for one never leaves", async () => {
    const mine = pub(9)
    const events = [ev({ DateTime: iso(Date.now() - 9000), ID: "s-mine", SourceIp: mine, Command: "id" }), ev({ DateTime: iso(Date.now() - 8000), ID: "s-other", SourceIp: pub(77), Command: "id" })]
    on = await withOpencti({ events, lists: { ips: [mine] }, purge: `strings:\n  - ${HASH}\n` })
    const { maskOut } = await import("@/lib/server/always-mask")
    const { linkForm } = await import("@/lib/mask-ref")
    const mask = maskOut(mine)
    expect(mask).not.toContain(mine)
    for (const value of [mask, linkForm(mask), `${linkForm(mask)};1`, mine, HASH]) {
      const q = encodeURIComponent(value)
      for (const url of [`/api/insights/ip?ip=${q}`, `/api/insights/context?sha256=${q}`, `/api/threads/attacker?range=all&ip=${q}`, `/api/events?range=all&withStats=1&ip=${q}`, `/api/threads?range=all&ip=${q}`, `/api/artifacts?range=all&q=${q}`, `/api/opencti/known?values=${q}`]) {
        const { opencti } = await on.own.get<{ opencti?: object }>(url)
        expect(opencti ?? {}, url).toEqual({})
      }
    }
    await on.own.get("/api/insights/session?id=s-mine")
    // Nor does one that the browser names itself: only what is in the log is looked up.
    await on.own.get(`/api/opencti/known?values=${pub(78)},${"cd".repeat(32)}`)
    await on.own.get(`/api/insights/ip?ip=${pub(79)}`)
    await on.own.get(`/api/insights/context?sha256=${"cd".repeat(32)}`)
    await pause(100)
    expect(on.server.seen).toEqual([])
    expect(on.own.sent.join("\n")).not.toContain(mine)
    expect(on.own.sent.join("\n")).not.toMatch(MARKER)
  })
})

describe("what is not in order", () => {
  const big = JSON.stringify({ ...LISTS, usernames: Array.from({ length: 30_000 }, (_, i) => `example-user-${i}`) })
  const cases: [string, Parameters<typeof withOpencti>[0], (on: WithOpencti) => void, OpenctiProblem[]][] = [
    ["a damaged list", {}, (o) => fs.writeFileSync(o.file("owner-identifiers.json"), "{"), ["file_bad"]],
    ["a list that is too large", {}, (o) => fs.writeFileSync(o.file("owner-identifiers.json"), big), ["file_bad"]],
    ["a list that is gone", {}, (o) => fs.rmSync(o.file("owner-identifiers.json")), ["file_missing", "sensor_unlisted"]],
    ["a list that lost the sensor", {}, (o) => o.saveLists({ ips: [pub(9)], maskOnlyIps: [] }), ["sensor_unlisted"]],
    ["a damaged purge file", {}, (o) => fs.writeFileSync(o.file("own.purge.yaml"), "ips: [1"), ["purge_bad"]],
    ["a purge file that is gone", {}, (o) => fs.rmSync(o.file("own.purge.yaml")), ["purge_missing"]],
    ["an invalid entry in the environment", { env: { DASHBOARD_OWNER_IDENTIFIERS: "203.0.113.0/99" } }, () => {}, ["env_bad"]],
    ["an environment without its list", {}, () => vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", ""), ["env_missing"]],
    ["no confirmation for the sensor", { env: { DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED: "" } }, () => {}, ["sensor_unconfirmed"]],
    ["damaged settings of the dashboard", {}, (o) => fs.writeFileSync(o.file("llm.json.x"), "") ?? fs.writeFileSync(o.file("alerts.json"), "{"), ["config_bad"]],
    ["settings of another shape", {}, (o) => fs.writeFileSync(o.file("opencti.json"), "{}"), ["settings_bad"]],
    ["settings that are gone", {}, (o) => fs.rmSync(o.file("opencti.json")), ["settings_bad"]],
    ["a damaged token", {}, (o) => fs.writeFileSync(o.file("opencti.key"), "two\nlines"), ["token_bad"]],
    ["no stand-in", { env: { DASHBOARD_DEV_OPENCTI_URL: "" } }, () => {}, ["no_stand_in", "sensor_unlisted"]],
    ["another host than this machine", { env: { DASHBOARD_DEV_OPENCTI_URL: "http://127.0.0.1.example.com:80" } }, () => {}, ["no_stand_in", "sensor_unlisted"]],
  ]
  it.each(cases)("%s: nothing is sent", async (_, options, change, problems) => {
    on = await withOpencti(options)
    change(on)
    expect((await on.config()).problems).toEqual(problems)
    for (const value of [pub(77), HASH]) expect((await on.client.lookupValue(value)).kind).not.toBe("answer")
    expect(await on.known.knownOf({ ips: [pub(77)] })).toBeUndefined()
    expect(await on.client.testServer()).toBe("off")
    await pause(50)
    expect(on.server.seen).toEqual([])
    expect(on.own.sent.join("\n")).not.toContain("203.0.113")
  })
})

describe("the server and the token", () => {
  const post = (body: unknown) => on.own.post<Record<string, unknown>>("/api/config/opencti", body)

  it("are set, tested, replaced and removed, and are in no answer, log or other file", async () => {
    on = await withOpencti({ token: null })
    expect(await on.config()).toEqual({ set: false, problems: [], paused: null, down: null, retryAt: null, version: null, tested: false, expiresAt: null, sharing: null })
    expect((await post({ action: "test" })).body).toMatchObject({ result: "off" })
    expect((await post({ action: "set", token: TOKEN })).status).toBe(400) // for which server?
    expect(on.server.seen).toEqual([])
    expect((await post({ action: "set", token: TOKEN, address: SERVER })).body).toMatchObject({ set: true, problems: [], paused: "untested" })
    for (const f of ["opencti.key", "opencti.json"]) expect(fs.statSync(on.file(f)).mode & 0o777, f).toBe(0o600)
    // Nothing is looked up before a test.
    await on.known.knownOf({ ips: [pub(77)] })
    await pause(50)
    expect(on.server.seen).toEqual([])
    expect((await post({ action: "test" })).body).toMatchObject({ result: "ok", status: { set: true, paused: null, version: VERSION, tested: true, sharing: { blocks: [], canDelete: true } } })
    expect(on.cti.names()).toEqual(["Version", "Me", "Known", "Rights"])
    for (const { method, url, headers } of on.server.seen) {
      expect([method, url]).toEqual(["POST", "/graphql"])
      expect(headers).toEqual({ authorization: `Bearer ${TOKEN}`, accept: "application/json", "content-type": "application/json", "content-length": expect.any(String), "user-agent": "node", "opencti-draft-id": "", host: new URL(SERVER).host, connection: "close" })
    }
    expect(on.cti.values()).toEqual([])
    // Without an address the server stays, and the new token has to be tested.
    expect((await post({ action: "set", token: "another-example-token" })).body).toMatchObject({ set: true, paused: "untested", version: null })
    on.cti.first = refusal("AUTH_REQUIRED")
    await post({ action: "test" })
    on.cti.first = (req) => req.socket.destroy()
    await post({ action: "test" })
    expect(on.server.seen.at(-1)!.headers.authorization).toBe("Bearer another-example-token")

    for (const url of ["/api/config/core", "/api/config/masking", "/api/config/otx", "/api/notebook", "/api/purge/count", "/api/alerts/history", "/api/events?range=all&withStats=1", "/api/opencti/known?values=x"]) await on.own.call(url)
    const files = fs.readdirSync(on.own.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== "opencti.key")
    const texts = files.map((f) => fs.readFileSync(path.join(f.parentPath, f.name), "utf8"))
    for (const secret of [TOKEN, TOKEN.slice(0, 8), "another-example-token"]) expect([...on.own.sent, ...logged, ...texts].join("\n")).not.toContain(secret)
    expect([...on.own.sent, ...logged].join("\n")).not.toContain(new URL(SERVER).host)

    expect((await post({ action: "remove" })).body).toMatchObject({ set: false, version: null })
    expect(fs.readdirSync(on.own.dir).filter((f) => f.startsWith("opencti"))).toEqual([])
    expect(await on.client.lookupValue(pub(77))).toEqual({ kind: "off" })
  })

  it("need the token again for another server, and forget what the old one knew", async () => {
    on = await withOpencti()
    await on.known.knownOf({ ips: [pub(77)] })
    await until(() => on.server.seen.length === 1)
    await pause(50)
    expect((await post({ action: "set", address: `https://${pub(151)}` })).status).toBe(400)
    expect(on.store.readSettings()!.address).toBe(SERVER)
    expect((await post({ action: "set", address: `https://${pub(151)}`, token: "another-example-token" })).status).toBe(200)
    expect(on.store.readSettings()).toMatchObject({ address: `https://${pub(151)}`, paused: "untested", version: null })
    expect(await on.known.knownNow([pub(77)])).toEqual({ [pub(77)]: { known: null } })
    // A crash between the two files leaves no token with the new address.
    fs.rmSync(on.file("opencti.key"))
    expect((await on.config()).set).toBe(false)
  })

  it.each(["", "short", "with space in it", "line\nbreak-token", "ends-with-one\n", "bell\u0007-in-it", "schlüssel-token", "x".repeat(513), 12345678, null])("refuse %j as a token", async (token) => {
    on = await withOpencti({ token: null })
    const { status, body } = await post({ action: "set", token, address: SERVER })
    expect(status).toBe(400)
    if (typeof token === "string" && token) expect(JSON.stringify(body)).not.toContain(token)
    expect(fs.existsSync(on.file("opencti.key"))).toBe(false)
  })
  it("refuse an address that is none, without repeating it", async () => {
    on = await withOpencti({ token: null })
    for (const address of ["http://opencti.example.com", "https://a:b@opencti.example.com", "", null, 5]) {
      const { status, body } = await post({ action: "set", token: TOKEN, address })
      expect(status).toBe(400)
      expect(JSON.stringify(body)).not.toContain("example.com")
    }
    expect(fs.existsSync(on.file("opencti.json"))).toBe(false)
  })

  it("leave nothing of a write that a crash cut off: when they are set, removed, and when the dashboard starts", async () => {
    on = await withOpencti({ token: null })
    const left = on.file("opencti.key.0123456789ab.tmp")
    for (const work of [() => on.client.setServer("another-example-token", SERVER), () => on.client.removeServer(), on.store.cleanUp]) {
      fs.writeFileSync(left, TOKEN)
      work()
      expect(fs.existsSync(left)).toBe(false)
    }
    expect(fs.readFileSync("src/instrumentation.ts", "utf8")).toMatch(/opencti\/store"\)[^]*\{ otx, opencti \}[^]*cleanUp\(\)/)
  })

  it("are changed by the dashboard's own pages only", async () => {
    on = await withOpencti()
    const { POST } = await import("@/app/api/config/opencti/route")
    const others: Record<string, string>[] = [{ origin: "https://example.com", "content-type": "application/json" }, { origin: "http://localhost", "sec-fetch-site": "same-origin", "content-type": "text/plain" }]
    for (const headers of others) {
      expect((await POST(new Request("http://localhost/api/config/opencti", { method: "POST", headers, body: JSON.stringify({ action: "remove" }) }))).status).toBeGreaterThanOrEqual(403)
    }
    expect((await post({ action: "other" })).status).toBe(400)
    expect(on.client.gate().set).toBe(true)
  })

  it("are removed while a request is on its way: it ends, and its answer counts for nothing", async () => {
    on = await withOpencti()
    on.cti.known = endless
    const result = on.client.lookupValue(pub(77))
    await until(() => on.server.seen.length > 0)
    on.client.removeServer()
    expect(await result).toEqual({ kind: "off", sent: true })
    expect(fs.existsSync(on.file("opencti.json"))).toBe(false)
  })

  it("go to no other host on a redirect", async () => {
    on = await withOpencti()
    const other = await standIn()
    try {
      for (const status of [301, 302, 303, 307, 308]) {
        on.cti.first = json("", status, { Location: `${other.url}/graphql` })
        expect(await on.client.lookupValue(pub(77))).toMatchObject({ kind: "unavailable" })
        expect(await on.client.testServer()).toBe("invalid")
      }
      expect(other.seen).toEqual([])
    } finally {
      await other.close()
    }
  })
})

describe("a test", () => {
  const run = async () => (await on.own.post<{ result: OpenctiResult; status: import("@/lib/opencti").OpenctiStatus }>("/api/config/opencti", { action: "test" })).body
  const inDays = (n: number) => new Date(Date.now() + n * 24 * 60 * 60_000).toISOString()
  const mine = (expires_at: unknown) => ({ expires_at, masked_token: `****${TOKEN.slice(-4)}` })

  it.each<[string, (o: WithOpencti) => void, OpenctiResult, boolean]>([
    ["a token that is refused", (o) => (o.cti.first = refusal("AUTH_REQUIRED")), "rejected", true],
    ["the same with a status", (o) => (o.cti.first = json({ detail: "Text of the other side" }, 401)), "rejected", true],
    ["a list of allowed addresses", (o) => (o.cti.first = refusal("IP_FORBIDDEN")), "ip_forbidden", true],
    ["no right to read", (o) => (o.cti.me = { capabilities: [{ name: "EXPLORE" }, { name: "xKNOWLEDGE" }], api_tokens: [] }), "forbidden", true],
    ["a right that is refused later", (o) => (o.cti.known = o.cti.first = (req, res, body = "") => (body.includes("Known") ? refusal("FORBIDDEN_ACCESS") : json({ data: body.includes("about {") ? { about: { version: VERSION } } : { me: o.cti.me } }))(req, res)), "forbidden", true],
    ["version 6", (o) => (o.cti.version = "6.9.4"), "version", true],
    ["version 8", (o) => (o.cti.version = "8.270101.0"), "version", true],
    ["an older version without these fields", (o) => (o.cti.first = (req, res, body = "") => (body.includes("about {") ? json({ data: { about: { version: "7.250101.0" } } }) : refusal("GRAPHQL_VALIDATION_FAILED"))(req, res)), "version", true],
    ["another server", (o) => (o.cti.first = json("<html>")), "invalid", false],
    ["a version that is none", (o) => (o.cti.version = "<b>7</b>"), "invalid", false],
    ["no version", (o) => (o.cti.version = null), "invalid", false],
    ["an error of the server", (o) => (o.cti.first = json("", 503)), "unavailable", false],
    ["an error without a code", (o) => (o.cti.first = json({ errors: [null, {}] })), "unavailable", false],
    ["too many requests", (o) => (o.cti.first = json("", 429)), "limited", false],
    ["a broken connection", (o) => (o.cti.first = (req) => req.socket.destroy()), "unavailable", false],
    ["an address that is refused", (o) => void o.client.setServer(TOKEN, "https://10.1.2.3"), "address", false],
  ])("tells %s", async (_, change, result, isPaused) => {
    on = await withOpencti()
    change(on)
    const answer = await run()
    expect(answer.result).toBe(result)
    if (isPaused) expect(answer.status.paused).toBe(result)
    const { OPENCTI_RESULTS } = await import("@/lib/opencti")
    expect(Object.values(OPENCTI_RESULTS).filter((t) => t === OPENCTI_RESULTS[result])).toHaveLength(1)
    // Nothing more is asked until a test succeeds.
    const n = on.server.seen.length
    if (isPaused) expect(await on.client.lookupValue(pub(77))).toEqual({ kind: "off" })
    if (isPaused) expect(on.server.seen).toHaveLength(n)
    expect([...on.own.sent, ...logged].join("\n")).not.toMatch(/Text of the other side|203\.0\.113|10\.1\.2\.3|example-token/)
    // It sent nothing of the log, and nothing that changes something there.
    expect(on.cti.values()).toEqual([])
    expect(on.cti.received()).not.toMatch(/mutation/i)
  })

  it.each([
    ["7.261224.0", true], ["7.261224.3", true], ["7.261229.0", true], ["7.270101.0", true], ["7.261230.0-rc.1", true],
    ["7.261223.0", false], ["7.261223.9", false], ["7.260224.0", false],
  ])("shows version %s, tested or not, and only a tested one can be shared to", async (version, tested) => {
    on = await withOpencti()
    on.cti.version = version
    expect(await run()).toMatchObject({ result: "ok", status: { version, tested, paused: null, sharing: { blocks: tested ? [] : ["version"] } } })
  })

  const OLDER = "7.260224.0"
  /** As the version before this one checks the file, for a rollback has to work. */
  const isReadableBefore = (s: { user: unknown; canDelete: unknown; blocks: unknown[] }) =>
    (s.user === null || typeof s.user === "string") && typeof s.canDelete === "boolean" && s.blocks.every((b) => ["version", "create", "amber", "confidence", "unknown"].includes(String(b)))
  it.each([[true, RIGHTS], [false, RIGHTS.slice(0, 2)]])("reads the rights on an older version too, which stays blocked for sharing (may delete: %s)", async (canDelete, capabilities) => {
    on = await withOpencti()
    on.cti.version = OLDER
    on.cti.me = { capabilities, api_tokens: [] }
    expect(await run()).toMatchObject({ result: "ok", status: { tested: false, sharing: { blocks: ["version"], canDelete } } })
    expect(on.cti.names()).toContain("Rights")
    const { sharing } = JSON.parse(fs.readFileSync(on.file("opencti.json"), "utf8"))
    expect(sharing).toEqual({ user: US, blocks: ["version"], canDelete })
    expect(isReadableBefore(sharing)).toBe(true)
  })
  it.each<[string, string, Reply, string]>([
    ["an older version that doesn't know the question", OLDER, refusal("GRAPHQL_VALIDATION_FAILED"), "version"],
    ["an older version that gives no answer", OLDER, json("", 503), "version"],
    ["a tested version that refuses the question", VERSION, refusal("FORBIDDEN_ACCESS"), "unknown"],
  ])("claims no missing right that it didn't read: %s", async (_, version, reply, block) => {
    on = await withOpencti()
    on.cti.version = version
    on.cti.on = (name) => (name === "Rights" ? reply : null)
    expect(await run()).toMatchObject({ result: "ok", status: { paused: null, sharing: { blocks: [block], canDelete: null } } })
    const { sharing } = JSON.parse(fs.readFileSync(on.file("opencti.json"), "utf8"))
    // The file is as it always was, so one that was written before is understood in the same way.
    expect(sharing).toEqual({ user: null, blocks: [block], canDelete: false })
    expect(isReadableBefore(sharing)).toBe(true)
  })

  it("knows when the token expires, and says so only once the date has passed", async () => {
    on = await withOpencti()
    const at = inDays(3)
    on.cti.me = { capabilities: [{ name: "BYPASS" }], api_tokens: [{ expires_at: inDays(90), masked_token: "****zzzz" }, mine(at)] }
    expect((await run()).status.expiresAt).toBe(Date.parse(at))
    on.cti.first = refusal("AUTH_REQUIRED")
    expect((await run()).result).toBe("rejected")
    on.store.writeSettings({ ...on.store.readSettings()!, expiresAt: Date.now() - 1000 })
    expect(await run()).toMatchObject({ result: "expired", status: { paused: "expired" } })
    expect((await on.config()).paused).toBe("expired")
  })
  it.each<[string, unknown]>([
    ["two that end the same", [mine(inDays(1)), mine(inDays(2))]], ["none of ours", [{ expires_at: inDays(1), masked_token: "****zzzz" }]], ["no date", [mine(null)]], ["an odd date", [mine("soon")]], ["odd entries", [null, 5, { masked_token: 1 }]], ["no list", null], ["text", "x"],
  ])("doesn't know the date with %s", async (_, api_tokens) => {
    on = await withOpencti()
    on.cti.me = { capabilities: [{ name: "KNOWLEDGE_KNUPDATE" }], api_tokens }
    expect(await run()).toMatchObject({ result: "ok", status: { expiresAt: null } })
  })
})

describe("the certificate", () => {
  const dir = path.join(process.cwd(), ".tmp", `opencti-tls-${process.pid}`)
  /** Made when the test runs, for this machine only. */
  function make(name: string, signedBy?: string) {
    const file = (f: string) => path.join(dir, f)
    const run = (...args: string[]) => execFileSync("openssl", args, { stdio: "ignore" })
    if (!signedBy) run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}`, "-keyout", file(`${name}.key`), "-out", file(`${name}.crt`))
    else {
      fs.writeFileSync(file(`${name}.ext`), `subjectAltName=DNS:${name}\n`)
      run("req", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${name}`, "-keyout", file(`${name}.key`), "-out", file(`${name}.csr`))
      run("x509", "-req", "-days", "2", "-in", file(`${name}.csr`), "-CA", file(`${signedBy}.crt`), "-CAkey", file(`${signedBy}.key`), "-CAcreateserial", "-extfile", file(`${name}.ext`), "-out", file(`${name}.crt`))
    }
    return { key: fs.readFileSync(file(`${name}.key`)), cert: fs.readFileSync(file(`${name}.crt`)) }
  }
  const listen = async (server: net.Server) => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    return (server.address() as net.AddressInfo).port
  }

  it("has to be a valid one for the server's name", async () => {
    fs.mkdirSync(dir, { recursive: true })
    const before = tls.getCACertificates("default")
    const seen: string[] = []
    const answer: http.RequestListener = (req, res) => void req.on("end", () => json(nothing)(req, res)).on("data", () => seen.push(String(req.headers.authorization)))
    let server: https.Server | undefined
    try {
      const ca = make("test-ca")
      const good = make("opencti.example.com", "test-ca")
      server = https.createServer(good, answer)
      on = await withOpencti({ address: "https://opencti.example.com", env: { DASHBOARD_DEV_OPENCTI_URL: `https://127.0.0.1:${await listen(server)}` } })
      vi.spyOn(dns, "lookup").mockResolvedValue([{ address: pub(150), family: 4 }] as never)
      // Nobody knows who signed it, and no switch changes that.
      vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0")
      expect(await on.client.lookupValue(pub(77))).toMatchObject({ kind: "unavailable", why: "certificate" })
      expect((await on.config()).down).toBe("certificate")
      vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "1")
      tls.setDefaultCACertificates([...before, ca.cert.toString()])
      expect(await on.client.lookupValue(pub(77))).toMatchObject({ kind: "answer" })
      on.client.setServer(TOKEN, "https://other.example.com")
      expect(await on.client.testServer()).toBe("certificate")
      expect(seen).toEqual([`Bearer ${TOKEN}`]) // with the good one only
      expect(logged.filter((l) => l.includes("example.com"))).toEqual([])
    } finally {
      tls.setDefaultCACertificates(before)
      server?.closeAllConnections()
      server?.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(["a firewall that drops the connection", "a name that is never resolved"])("%s is told after 5 s", async (what) => {
    const sockets = new Set<net.Socket>()
    const silent = net.createServer((s) => void sockets.add(s))
    try {
      on = await withOpencti({ address: "https://opencti.example.com", env: { DASHBOARD_DEV_OPENCTI_URL: `https://127.0.0.1:${await listen(silent)}` } })
      vi.spyOn(dns, "lookup").mockImplementation((async () => (what.startsWith("a name") ? new Promise(() => {}) : [{ address: pub(150), family: 4 }])) as never)
      fakeClock()
      let result: unknown
      void on.client.testServer().then((r) => (result = r))
      if (!what.startsWith("a name")) await until(() => sockets.size > 0)
      await vi.advanceTimersByTimeAsync(4900)
      await pause(50)
      expect(result).toBeUndefined()
      await vi.advanceTimersByTimeAsync(100)
      await until(() => result !== undefined, "the end of the request")
      expect(result).toBe("unreachable")
    } finally {
      sockets.forEach((s) => s.destroy())
      silent.close()
    }
  })
})

describe("requests", () => {
  // gc() for this file only, without a flag for the whole test run.
  setFlagsFromString("--expose-gc")
  const gc = runInNewContext("gc") as () => void

  it("end after 15 s although the answer goes on, after a garbage collection too", async () => {
    on = await withOpencti()
    on.cti.known = endless
    fakeClock()
    let result: unknown
    void on.client.lookupValue(pub(77)).then((r) => (result = r))
    await until(() => on.server.seen.length > 0)
    await pause(100)
    for (let i = 0; i < 3; i++) {
      gc()
      await pause(5)
    }
    await vi.advanceTimersByTimeAsync(14_900)
    await pause(100)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(100)
    await until(() => result !== undefined, "the end of the request")
    expect(result).toMatchObject({ ...DOWN, why: "unavailable" })
  })

  it("take no more than 1 MiB, and end when the answer switches protocols or the port is closed", async () => {
    on = await withOpencti()
    on.cti.known = json({ ...nothing, more: "x".repeat(2 * 1024 * 1024) })
    expect(await on.client.lookupValue(pub(77))).toMatchObject({ kind: "unavailable" })
    on.cti.first = (req) => void req.socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n")
    expect(await on.client.lookupValue(pub(77))).toMatchObject(DOWN)
    await on.server.close()
    expect(await on.client.lookupValue(pub(77))).toMatchObject({ ...DOWN, why: "unreachable" })
    expect(logged.join("\n")).not.toContain("203.0.113")
    on.server.close = async () => {}
  })

  it("ask with the value as a variable, in the form that OpenCTI's filters have", async () => {
    on = await withOpencti()
    for (const value of [pub(77), "2001:DB8::77", HASH]) await on.client.lookupValue(value)
    const [v4, v6, file] = on.cti.asked()
    expect(new Set(on.cti.asked().map((a) => a.query)).size).toBe(1)
    const filter = (key: string, value: string) => ({ mode: "and", filters: [{ key: [key], values: [value] }], filterGroups: [] })
    expect(v4.variables).toEqual({ types: ["IPv4-Addr"], value: filter("value", pub(77)), pattern: filter("pattern", `[ipv4-addr:value = '${pub(77)}']`) })
    expect(v6.variables).toEqual({ types: ["IPv6-Addr"], value: filter("value", "2001:db8::77"), pattern: filter("pattern", "[ipv6-addr:value = '2001:db8::77']") })
    expect(file.variables).toEqual({ types: ["StixFile", "Artifact"], value: filter("hashes.SHA-256", HASH), pattern: filter("pattern", `[file:hashes.'SHA-256' = '${HASH}']`) })
  })

  it("in a production build go to the configured server over HTTPS, whatever the switch for the stand-in says", async () => {
    on = await withOpencti({ address: "https://opencti.example.com/cti" })
    vi.stubEnv("NODE_ENV", "production")
    const plain = vi.spyOn(http, "request")
    const secure = vi.spyOn(https, "request").mockImplementation(() => {
      throw new Error("not sent by a test")
    })
    const names = vi.spyOn(dns, "lookup").mockResolvedValue([{ address: pub(150), family: 4 }] as never)
    expect(on.client.gate().problems).toEqual(["sensor_unlisted"]) // the examples are no public addresses then
    on.saveLists({ maskOnlyIps: ["9.9.9.0/24"] })
    expect(await on.client.lookupValue("8.8.8.8")).toMatchObject({ kind: "unavailable", why: "address" })
    names.mockResolvedValue([{ address: "9.9.9.9", family: 4 }] as never)
    expect(await on.client.lookupValue("8.8.8.8")).toMatchObject({ kind: "unavailable" })
    expect(secure).toHaveBeenCalledOnce()
    expect(secure.mock.calls[0][0]).toMatchObject({ method: "POST", hostname: "opencti.example.com", servername: "opencti.example.com", port: 443, path: "/cti/graphql", agent: false, rejectUnauthorized: true })
    expect(plain).not.toHaveBeenCalled()
    expect(on.server.seen).toEqual([])

    vi.stubEnv("DASHBOARD_DEV_MOCK_OPENCTI", "1")
    const { POST } = await import("@/app/api/dev/mock-opencti/[...path]/route")
    const ask = () => POST(new NextRequest("http://localhost/api/dev/mock-opencti/graphql", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ query: "{ about { version } }", variables: {} }) }), { params: Promise.resolve({ path: ["graphql"] }) })
    expect((await ask()).status).toBe(404)
    vi.stubEnv("NODE_ENV", "development")
    expect((await ask()).status).toBe(200)
  })

  it("are made in one place", () => {
    const files = (fs.readdirSync("src", { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
    const users = (what: RegExp) => files.filter((f) => what.test(fs.readFileSync(path.join("src", f), "utf8"))).sort()
    const client = "lib/server/opencti/client.ts"
    expect(users(/\breadToken\b/)).toEqual([client, "lib/server/opencti/store.ts"])
    expect(users(/opencti\.key/)).toEqual(["lib/server/opencti/store.ts", "lib/server/purge-stores.ts"])
    expect(users(/DASHBOARD_DEV_OPENCTI_URL/)).toEqual(["app/api/dev/mock-opencti/[...path]/route.ts", client])
    expect(users(/\/graphql\b/)).toEqual([client])
    // The address: the client, and the check that keeps it from being looked up.
    expect(users(/opencti\.json/)).toEqual(["lib/server/opencti/store.ts", "lib/server/owner-check.ts", "lib/server/purge-stores.ts"])
    expect(users(/\bentryPage\b/)).toEqual(["app/api/opencti/open/route.ts", client])
    const code = fs.readFileSync(path.join("src", client), "utf8")
    expect(code.match(/\.request\b|\bhttps\)\.request/g)).toHaveLength(1)
    expect(code).not.toMatch(/\bfetch\(|export (?:async )?function (?:send|ask)\b|export \{/)
    expect(code.match(/(?<!function )\bsend\(/g)).toHaveLength(3) // the lookup, sharing (`ask`), and the test
    // What changes something there, and who may do so: sharing, after the owner's click.
    expect(code.match(/\bmutation \w+/g)).toEqual(["mutation Share", "mutation Expire", "mutation Remove", "mutation Empty"])
    expect(users(/\bmutation\b/)).toEqual(["app/api/dev/mock-opencti/[...path]/route.ts", client]) // the stand-in only answers
    for (const change of ["addIndicator", "setExpiry", "deleteIndicator", "emptyFromTrash"]) expect(users(new RegExp(`\\b${change}\\b`)), change).toEqual([client, "lib/server/share/opencti.ts"])
    expect(users(/\bshareToOpencti\b/)).toEqual(["lib/server/share/opencti.ts", "lib/server/share/share.ts"])
  })
})

describe("the link to an entry", () => {
  const open = (q: string) => on.own.call(`/api/opencti/open${q}`)
  it("goes through the dashboard, to the configured server only", async () => {
    on = await withOpencti({ address: `${SERVER}/cti` })
    const res = await open(`?id=${id(7)}`)
    expect(res.status).toBe(302)
    expect(Object.fromEntries(res.headers)).toMatchObject({ location: `${SERVER}/cti/dashboard/id/${id(7)}`, "cache-control": "no-store", "referrer-policy": "no-referrer" })
    expect(await res.text()).toBe("")
    for (const q of ["", "?id=", "?id=x", `?id=${id(7)}/../x`, `?id=${id(7)}%0d%0aX:y`, "?id=//example.com", `?id=${id(7).toUpperCase().replace("0", "G")}`, `?id=${id(7)}&id=x`.replace(id(7), "y")]) {
      const no = await open(q)
      expect(no.status, q).toBe(404)
      expect(no.headers.get("location")).toBeNull()
      expect(await no.text()).not.toContain("203.0.113")
    }
    expect(on.server.seen).toEqual([])
    on.client.removeServer()
    expect((await open(`?id=${id(7)}`)).status).toBe(404)
  })
})
