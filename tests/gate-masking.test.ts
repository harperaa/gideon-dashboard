import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { gateOf } from "@/lib/gate"
import { plainMasks } from "@/lib/mask-ref"
import type { GideonEvent, SessionDetail } from "@/lib/types"
import { fakeLive, HOST, IP, PRIVATE, setup, T0, USER, type Own } from "./always-mask-fixture"
import { gate } from "./gate-events"
import { http, iso } from "./thread-events"

// The steps of the reasoning gate go through the same masking as everything else.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

const shared = { ID: "req-1", SourceIp: IP, RemoteAddr: `${IP}:40000`, DateTime: iso(T0) }
const REQUEST = http({
  ...shared, RequestURI: `/job/${HOST}/build?from=${IP}`, HostHTTPRequest: HOST, Headers: `[Key: Referer, values: http://${HOST}/script],`, HeadersMap: { Host: [HOST], Referer: [`http://${HOST}/script`] },
})
const FIELDS = ["Step", "Action", "Family", "Proof"]
const VALUES = [IP, HOST, USER]
const GATES = [
  gate({ Step: "correct", Action: `run on ${HOST}`, Family: `kind-of-${IP}`, Proof: `for ${USER}`, ResponseMs: 4000 }, shared),
  ...VALUES.map((v) => gate({ Step: v, Action: v, Family: v }, shared)),
  gate({ Step: "correct", Action: "build_trigger", Proof: "strong", Family: "zone-signing" }, shared),
]

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await setup({ events: [REQUEST, ...GATES] })
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})

function expectClean(text: string) {
  for (const v of PRIVATE) expect(text.toLowerCase()).not.toContain(v.toLowerCase())
}

describe("masking", () => {
  it("covers every field of a step, and the request it is about", async () => {
    const { items } = await own.get<{ items: GideonEvent[] }>("/api/events?range=all")
    expect(items).toHaveLength(GATES.length + 1)
    const full = items.find((e) => (e.Gate as Record<string, unknown> | undefined)?.ResponseMs === 4000)!.Gate as Record<string, string>
    expect(FIELDS.map((k) => plainMasks(full[k]))).toEqual(["correct", "run on ****.net", "kind-of-***.***.***.91", "for …yops"])
    const request = items.find((e) => e.Msg !== "Reasoning gate")!
    expect(plainMasks(request.RequestURI)).toBe("/job/****.net/build?from=***.***.***.91")
    expect(plainMasks(request.HostHTTPRequest)).toBe("****.net")
    expect(plainMasks(request.HeadersMap!.Referer[0])).toBe("http://****.net/script")
    own.sent.forEach(expectClean)
  })

  it("holds in the session, the lists and the search, and the reader keeps the masks whole", async () => {
    const { items } = await own.get<{ items: { id: string; gate?: boolean }[] }>("/api/threads?range=all&view=sessions&gate=1")
    expect(items).toMatchObject([{ gate: true }])
    const detail = await own.get<SessionDetail>(`/api/insights/session?id=${encodeURIComponent(items[0].id)}`)
    expect(detail.gates).toHaveLength(GATES.length)
    for (const e of detail.gates!) expect(gateOf(e)!.action).toBe((e.Gate as { Action?: string }).Action ?? "")
    await own.get(`/api/threads/events?range=all&ip=${IP}`)
    expect((await own.get<{ items: unknown[] }>(`/api/events?range=all&q=kind-of-${IP}`)).items).toHaveLength(1)
    own.sent.forEach(expectClean)
  })

  it("holds in the live feed", async () => {
    vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113/events")
    vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
    fakeLive(GATES[0])
    const stop = new AbortController()
    const res = await own.call("/api/live", { signal: stop.signal })
    const reader = res.body!.getReader()
    let text = ""
    while (!text.includes("Reasoning gate")) {
      const { done, value } = await reader.read()
      if (done) break
      text += new TextDecoder().decode(value)
    }
    stop.abort()
    expect(text).toContain("Reasoning gate")
    expectClean(text)
  })
})
