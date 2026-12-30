// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { cleanup } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"
import type { Own } from "./always-mask-fixture"
import { CHARS, FILLERS, LISTS,PLACES, readable, V4, VALUES } from "./hidden-values"
import { checkLive, maskedPages, startMasked } from "./mask-checks"
import { eventsOf, FILE, outputs, pages, report } from "./mask-outputs"
import { analysis, B, canary, http, iso, SHA } from "./thread-events"

// Listed values with characters in them that show as nothing, and in references that did not
// come from here, in what an attacker sends: in every answer, export, message, live event and page.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 })

const START = "\u{e0110}"
const RUN = "\u{e0105}".repeat(28)
/** By groups, for the time each session takes. */
const GROUPS: Record<string, ((v: string) => string)[]> = {
  "zero-width and direction": ["zero-width space", "zero-width joiner", "BOM", "soft hyphen", "left-to-right mark", "override", "isolate", "Arabic letter mark"].map((n) => (v) => PLACES.inside(v, CHARS[n])),
  "selectors, tags and fillers": ["variation selector 16", "variation selector 18", "variation selector 33", "tag letter", "grapheme joiner", "Hangul filler", "invisible plus"].map((n) => (v) => PLACES["beside a separator"](v, CHARS[n])),
  "control characters": ["start of heading", "NUL", "unit separator", "delete", "next line", "line separator", "replacement character", "hieroglyph control"].map((n) => (v) => PLACES.inside(v, CHARS[n])),
  "a filler or control character beside a value": [...FILLERS, "\x01"].flatMap((c) => [(v: string) => `${v}${c}x`, (v: string) => `x${c}${v}`, (v: string) => `${PLACES.inside(v, "\u200b")}${c}5`]),
  marks: ["overlay", "acute accent"].map((n) => (v) => PLACES["in every gap"](v, CHARS[n])),
}
/** What looks like a mask and is none. */
const FORGED: ((v: string) => string)[] = [(v) => START + v + RUN, (v) => `${START}***.***.***.10${RUN}${v}${START}x${RUN}`]
const T = Date.now() - 10 * 60_000

let own: Own
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
})
afterEach(() => {
  cleanup()
  own.cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const seedOf = (ways: ((v: string) => string)[]): GideonEvent[] => [
  ...eventsOf(ways.map((put, i) => ({ name: String(i), commands: [{ Command: `cd /tmp; echo '${Object.values(VALUES).map(put).join(" ")}' > ${FILE}`, CommandOutput: Object.values(VALUES).map(put).join("\n") }] }))),
  ...ways.flatMap((put, i) => Object.values(VALUES).map(put).map((v, n) => http({
    DateTime: iso(T + (i * 10 + n) * 1000), ID: `web-${i}-${n}`, SourceIp: B, User: v, Password: v, RequestURI: `/x.b64?to=${v}`, Body: `log=${v}`, UserAgent: `agent (${v})`, HostHTTPRequest: v, TLSServerName: v, Cookies: `[Name: last, values: ${v}],`,
    Headers: `[Key: Referer, values: ${v}],`, HeadersMap: { Referer: [v], [`X-${v}`]: ["1"] },
    Artifact: { SHA256: SHA, SHA1: "b".repeat(40), MD5: "c".repeat(32), Size: 12, MIME: "text/plain", Source: `http://example.org/${v}`, Filename: `${v}.sh` }, ArtifactURLs: [`http://example.org/${v}`],
  }))),
  ...ways.slice(0, 3).flatMap((put, i) => {
    const all = Object.values(VALUES).map(put).join(" ")
    const e = { DateTime: iso(T + 100_000 + i * 1000), ID: `shell-${i}`, SessionID: `shell-${i}`, SourceIp: B }
    return [
      canary({ ...e, Canary: { CanaryID: "backup-key", Type: "api_key", Label: all, Where: "http_header", FirstHit: true, HitCount: 1 } }),
      analysis({ ...e, Analysis: { Status: "ok", Summary: all, Intent: all, Risk: "high", IOCs: Object.values(VALUES).map(put), Provider: all, Model: all, RelatedIDs: [`shell-${i}`] } }),
    ]
  }),
]

describe.each(Object.entries(GROUPS))("%s", (_, ways) => {
  const events = seedOf(ways)
  beforeEach(async () => {
    own = await startMasked(events, LISTS)
    const at = iso(T)
    fs.writeFileSync(path.join(own.dir, "alert-history.json"), JSON.stringify(ways.map((put, i) => ({
      id: `h${i}`, ruleId: "r", ruleName: put(V4), severity: "warning", at, firedAt: at, groupBy: "User", groups: Object.values(VALUES).map((v) => ({ key: put(v), count: 1 })), deliveries: [{ channelId: "c", ok: false, error: `no route to ${put(V4)}` }],
    }))))
  })

  it("in no answer, export, message or live event", async () => {
    const out = await outputs(own, events)
    for (const url of ["/api/artifacts?range=all", "/api/analyses?range=all", "/api/alerts/history", `/api/insights/context?sha256=${SHA}`, "/api/threads/techniques?range=all", "/api/threads/drivers?range=all"]) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      out.push([url, await res.text()])
    }
    expect(out.length).toBeGreaterThan(30)
    expect(report(out, readable)).toEqual({})
  })

  it("on no page", async () => {
    const out = await pages(own, nav, events.filter((e) => e.ID.startsWith("shell-")))
    const { maskOut } = await import("@/lib/server/always-mask")
    const { EventPanel } = await import("@/components/drill/event-panel")
    const { show, waitForText } = maskedPages(own, nav)
    for (const e of events.filter((e) => e.ID.startsWith("web-"))) {
      await show("/events", async () => ({ default: () => <EventPanel event={maskOut(e)} /> }))
      await waitForText("x.b64")
      out.push([`web request ${e.ID}`, document.documentElement.outerHTML], [`web request ${e.ID}, text`, document.body.textContent ?? ""])
      cleanup()
    }
    expect(report(out, readable)).toEqual({})
  })

  it("and found by its reference, as by the text itself", async () => {
    const { maskOut } = await import("@/lib/server/always-mask")
    for (const e of events.filter((e) => e.ID.startsWith("web-"))) {
      for (const ask of [linkForm(maskOut(e.User)), e.User]) {
        const { items } = await own.get<{ items: GideonEvent[] }>(`/api/events?range=all&limit=100&user=${encodeURIComponent(ask)}`)
        expect(items.map((x) => x.ID)).toEqual([e.ID])
      }
    }
  })
})

describe("what looks like a mask in an event", () => {
  it("is masked like any other text", async () => {
    const events = seedOf(FORGED).map((e) => ({ ...e, Command: e.Command.replaceAll(FILE, "/tmp/y") }))
    own = await startMasked(events, LISTS)
    const urls = ["/api/events?range=all&withStats=1&limit=500", "/api/stats?range=all", "/api/threads?range=all", "/api/threads?range=all&view=sessions&limit=100", `/api/threads/attacker?range=all&ip=${B}`, `/api/threads/events?range=all&ip=${B}&limit=200`, `/api/insights/ip?ip=${B}`, "/api/insights/session?id=shell-0", "/api/insights/context?session=shell-0", "/api/analyses?range=all", "/api/artifacts?range=all"]
    for (const url of urls) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      expect(readable(await res.text()), url).toEqual([])
    }
    await checkLive(own, events)
  })
})

describe("a mask in a query with something after it", () => {
  it("is in no answer as a readable value", async () => {
    own = await startMasked([http({ SourceIp: "203.0.113.9", RequestURI: "/a" })], { ips: ["203.0.113.9"] })
    const { maskOut } = await import("@/lib/server/always-mask")
    const mask = maskOut("203.0.113.9")
    const link = linkForm(mask)
    for (const text of [`${link};0`, `${link}0`, `1${link}`, `${mask}0`, `${link};${"\u200b"}0`]) {
      const ask = encodeURIComponent(text)
      for (const url of [
        `/api/insights/ip?ip=${ask}`, `/api/insights/context?ip=${ask}`, `/api/insights/session?id=${ask}`, `/api/threads/attacker?range=all&ip=${ask}`, `/api/threads/events?range=all&ip=${ask}`, `/api/threads/related?ip=${ask}`, `/api/threads?range=all&ip=${ask}`,
        `/api/events?range=all&ip=${ask}`, `/api/events?range=all&service=${ask}`, `/api/events?range=all&q=${ask}`, `/api/stats?range=all&q=${ask}`, `/api/alerts/history?q=${ask}`,
      ]) expect(await (await own.call(url)).text(), url).not.toContain("203.0.113")
      expect(JSON.stringify((await own.post("/api/mask", { text })).body)).not.toContain("203.0.113")
    }
    expect((await own.get<{ items: object[] }>(`/api/events?range=all&ip=${encodeURIComponent(link)}`)).items).toHaveLength(1)
    // Nor is it saved as one, for the notebook to show.
    await own.post("/api/notebook", { op: "addItem", title: "Case", item: { type: "command", value: `ping ${link};0` } })
    expect(await (await own.call("/api/notebook/export?format=json&raw=1")).text()).not.toContain("203.0.113")
  })
})
