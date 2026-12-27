// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"
import type { Own } from "./always-mask-fixture"
import { BASE64, CODED, ESCAPED_IN_BASE64, GLUED, headers, PLAIN } from "./encoded-values"
import { checkAlerts, checkExports, checkLive, expectClean, LISTS, maskedPages, readClean, startMasked } from "./mask-checks"
import { B, ev, http, iso } from "./thread-events"

// Listed values in base64, or with their letters and digits encoded, in every field that a
// client fills, are in no output.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 })

const T = Date.now() - 20 * 60_000
const values = Object.values(PLAIN)
const TEXTS = [
  ...[...Object.values(CODED), ...Object.values(BASE64)].flatMap((write) => values.map(write)),
  ...ESCAPED_IN_BASE64, ...values.flatMap(headers), ...GLUED.flatMap((before) => values.map((v) => before + BASE64["standard alphabet"](v))),
]
const EVENTS = TEXTS.map((v, i): GideonEvent => {
  // Visits of twenty requests, and a few sessions with commands.
  const visit = String(Math.floor(i / 20)).padStart(4, "0")
  const e = { DateTime: iso(T + i * 1000), SourceIp: B, User: v, Password: v }
  if (i % 9 === 0) return ev({ ...e, ID: `shell-${visit}`, Command: `echo ${v}`, CommandOutput: v })
  return http({
    ...e, ID: `form-${i}`, SessionID: `0123456789ab${visit}`, HTTPMethod: "POST", RequestURI: `/go?to=${v}&n=${i}`, Body: `log=${v}&pwd=${v}`, UserAgent: `agent (${v})`, HostHTTPRequest: v, Cookies: `[Name: last, values: ${v}],`,
    Headers: `[Key: Authorization, values: ${v}],[Key: Referer, values: https://www.example.org/?u=${v}],`,
    HeadersMap: { Authorization: [v], Referer: [`https://www.example.org/?u=${v}`], Cookie: [`last=${v}`], [`X-${v}`]: ["1"] },
  })
})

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
const events = async (url: string) => JSON.parse(await read(url)) as { items: GideonEvent[]; total: number }

it("the check itself sees every one", async () => {
  own = await startMasked([], LISTS.ips)
  for (const v of TEXTS.filter((v) => !v.includes("\n"))) expect(() => expectClean(JSON.stringify({ v }), v), v).toThrow()
})

describe.each(Object.entries(LISTS))("listed under %s", (_, lists) => {
  beforeEach(async () => {
    own = await startMasked(EVENTS, lists)
  })

  it("in no answer of a route: events, statistics, sessions", async () => {
    for (const url of [
      "/api/events?range=all&withStats=1&limit=500", "/api/events?range=all&sort=details&dir=asc", "/api/stats?range=all", "/api/stats?range=24h",
      "/api/threads?range=all", "/api/threads?range=all&view=sessions", `/api/threads/attacker?range=all&ip=${B}`, `/api/threads/events?range=all&ip=${B}`, `/api/threads/related?range=all&ip=${B}`,
      `/api/insights/ip?ip=${B}`, "/api/insights/context?session=form-1",
    ]) await read(url)
    const { items } = JSON.parse(await read("/api/threads?range=all&view=sessions")) as { items: { id: string }[] }
    expect(items.length).toBeGreaterThan(10)
    for (const { id } of items) await read(`/api/insights/session?id=${encodeURIComponent(id)}`)
  })

  it("and a search by it finds the same as by its reference", async () => {
    const { maskOut } = await import("@/lib/server/always-mask")
    for (const v of [CODED["%31"], CODED["\\x31"], BASE64["the value"], BASE64["percent-encoded"], BASE64["UTF-16LE"], BASE64["a login"]].flatMap((write) => values.map(write))) {
      const ref = linkForm(maskOut(v))
      expect(ref, v).not.toBe(v)
      const { total } = await events(`/api/events?range=all&q=${encodeURIComponent(v)}`)
      expect(total, v).toBeGreaterThan(0)
      expect((await events(`/api/events?range=all&q=${encodeURIComponent(ref)}`)).total, v).toBe(total)
    }
    const { items } = await events("/api/events?range=all&protocol=HTTP&limit=60")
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
    for (const e of EVENTS.filter((_, i) => i % 4 === 1)) await pages.checkPanel(maskOut(e) as GideonEvent, "User")
  })
  it("the session replay", async () => {
    const { items } = JSON.parse(await read("/api/threads?range=all&view=sessions")) as { items: { id: string }[] }
    for (const { id } of items) await pages.checkReplay(id, id.startsWith("shell") ? "echo" : "/go?to=")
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
