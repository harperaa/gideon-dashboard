// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm, plainMasks } from "@/lib/mask-ref"
import type { GideonEvent, Stats } from "@/lib/types"
import type { Own } from "./always-mask-fixture"
import { BEFORE, HOST, ORDINARY, V4, V4_IN_RANGE, V6, VALUES, WAYS } from "./escaped-forms"
import { checkAlerts, checkExports, checkLive, expectClean, LISTS, maskedPages, readClean, startMasked } from "./mask-checks"
import { B, http, iso } from "./thread-events"

// Listed values in percent-encoded text, in every field of a request that a client fills, are
// in no output.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 })

const T = Date.now() - 20 * 60_000
const TEXTS = [
  ...Object.values(WAYS).flatMap((way) => Object.values(VALUES).map((write) => write(way))),
  ...BEFORE.flatMap((before) => [V4, V4_IN_RANGE, V6, HOST].map((v) => before + v)),
  ...ORDINARY,
]
const event = (v: string, i: number): GideonEvent => http({
  // Visits of twenty requests.
  ID: `form-${i}`, SessionID: `0123456789ab${String(Math.floor(i / 20)).padStart(4, "0")}`, DateTime: iso(T + i * 1000), SourceIp: B,
  HTTPMethod: "POST", RequestURI: `/go?to=${v}&n=${i}`, Body: `log=${v}&pwd=${v}`, User: v, Password: v, UserAgent: `agent (${v})`, HostHTTPRequest: v, Cookies: `[Name: last, values: ${v}],`,
  Headers: `[Key: Referer, values: https://www.example.org/?u=${v}],[Key: X-Forwarded-Host, values: ${v}],`,
  HeadersMap: { Referer: [`https://www.example.org/?u=${v}`], Cookie: [`last=${v}`], "X-Forwarded-Host": [v], [`X-${v}`]: ["1"] },
})
const EVENTS = TEXTS.map(event)

let own: Own
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
})
const read = (url: string) => readClean(own, url)
const events = async (url: string) => (JSON.parse(await read(url)) as { items: GideonEvent[]; total: number })

it("the check itself sees every form", async () => {
  own = await startMasked([], LISTS.ips)
  for (const v of TEXTS) expect(() => expectClean(JSON.stringify({ v }), v), v).toThrow()
})

describe.each(Object.entries(LISTS))("listed under %s", (_, lists) => {
  beforeEach(async () => {
    own = await startMasked(EVENTS, lists)
  })

  it.each(["RequestURI", "Body", "User", "Password", "UserAgent", "HostHTTPRequest", "Cookies", "Headers", "HeadersMap"] as const)("in no %s", async (field) => {
    const { maskOut } = await import("@/lib/server/always-mask")
    const seen = EVENTS.flatMap((e, i) => {
      try {
        expectClean(JSON.stringify(maskOut({ [field]: e[field] })), field)
        return []
      } catch {
        return [TEXTS[i]]
      }
    })
    expect(seen).toEqual([])
  })

  it("in no answer of a route: events, statistics, sessions", async () => {
    for (const url of [
      "/api/events?range=all&withStats=1&limit=500", "/api/events?range=all&sort=details&dir=asc", "/api/stats?range=all", "/api/stats?range=24h",
      "/api/threads?range=all", "/api/threads?range=all&view=sessions", `/api/threads/attacker?range=all&ip=${B}`, `/api/threads/events?range=all&ip=${B}`, `/api/threads/related?range=all&ip=${B}`,
      `/api/insights/ip?ip=${B}`, "/api/insights/context?session=form-0",
    ]) await read(url)
    const { items } = JSON.parse(await read("/api/threads?range=all&view=sessions")) as { items: { id: string }[] }
    expect(items.length).toBeGreaterThan(10)
    for (const { id } of items) await read(`/api/insights/session?id=${encodeURIComponent(id)}`)
    // The top paths are there, with masks.
    const { topUris } = JSON.parse(await read("/api/stats?range=all")) as Stats
    expect(topUris).toHaveLength(10)
    for (const { key } of topUris) expect(plainMasks(key)).toMatch(/\*{3}|\*{4}/)
  })

  it("and a search by the value finds the same as by its reference", async () => {
    const { maskOut } = await import("@/lib/server/always-mask")
    for (const v of [V4, V6, HOST, ...Object.values(VALUES).flatMap((write) => ["%5B.%5D", "%5C.", "%5Cx2e", "&#46;"].map((w) => write(WAYS[w])))]) {
      const ref = linkForm(maskOut(v))
      expect(ref, v).not.toBe(v)
      const { total } = await events(`/api/events?range=all&q=${encodeURIComponent(v)}`)
      expect(total, v).toBeGreaterThan(0)
      expect((await events(`/api/events?range=all&q=${encodeURIComponent(ref)}`)).total, v).toBe(total)
    }
    // A path with a mask in it leads back to its own event.
    const { items } = await events("/api/events?range=all&limit=40")
    for (const e of items) expect((await events(`/api/events?range=all&uri=${encodeURIComponent(linkForm(e.RequestURI))}`)).items.map((x) => x.ID)).toEqual([e.ID])
  })

  it("in no export, alert message or live event", async () => {
    await checkExports(own, EVENTS)
    await checkAlerts(own, EVENTS, { field: "Protocol", op: "eq", value: "HTTP" }, ["RequestURI", "User", "Password", "UserAgent"])
    await checkLive(own, EVENTS)
  })
})

describe("on a page", () => {
  let pages: ReturnType<typeof maskedPages>
  beforeEach(async () => {
    own = await startMasked(EVENTS, LISTS.ips)
    pages = maskedPages(own, nav)
  })

  it("the details of an event, and its raw JSON", async () => {
    const { maskOut } = await import("@/lib/server/always-mask")
    // Every kind of value, in one way after another, and all that isn't one of these.
    const some = EVENTS.filter((_, i) => i % 7 === 0 || i >= Object.keys(WAYS).length * Object.keys(VALUES).length)
    for (const e of some) await pages.checkPanel(maskOut(e) as GideonEvent, "HeadersMap")
  })
  it("the session replay", async () => {
    const { items } = JSON.parse(await read("/api/threads?range=all&view=sessions")) as { items: { id: string }[] }
    for (const { id } of items) await pages.checkReplay(id, "/go?to=")
  })
  it.each([
    ["/events?range=all", () => import("@/app/events/page"), "/go?to="],
    ["/?range=all", () => import("@/app/page"), "/go?to="],
    ["/sessions?range=all&view=sessions", () => import("@/app/sessions/page"), B],
    [`/sessions?range=all&ip=${B}`, () => import("@/app/sessions/page"), "Web decoy"],
  ] as [string, () => Promise<{ default: ComponentType }>, string][])("%s", async (url, load, text) => {
    await pages.show(url, load)
    await pages.waitForText(text)
    await pages.expectWell(url)
  })
})
