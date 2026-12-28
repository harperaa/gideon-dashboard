// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import type { ComponentType } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GideonEvent } from "@/lib/types"
import type { Own } from "./always-mask-fixture"
import { BASE64, CODED } from "./encoded-values"
import { around, checkAlerts, checkExports, checkLive, checkQuestions, expectClean, FORMS as PLAIN_FORMS, HOST, LISTS, maskedPages, readClean, startMasked, USER, V4, V6 } from "./mask-checks"
import { A, B, ev, iso } from "./thread-events"
import { chain, form, gate, gatewayLogin, notebookCommand, notebookLogin, refused, toolCall, trail } from "./trail-events"

// Listed values in every field of the AI gateway's and the notebook's events, of the gate's
// steps on them, of the credential trail and of MCP tool calls and their chain. What was typed
// into the pages is in the log as the form that was sent, which escapes brackets and
// backslashes too.

const FORMS = [...PLAIN_FORMS, USER, ...[V4, V6, HOST, USER].flatMap((v) => [CODED["%31"](v), CODED["\\x31"](v), BASE64["a login"](v), BASE64["UTF-16LE"](v)])]

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 })

const T = Date.now() - 20 * 60_000
const KINDS: Record<string, (v: string, e: Partial<GideonEvent>) => GideonEvent> = {
  gateway: (v, e) => gatewayLogin(v, v, e),
  refused: (v, e) => refused({ ...e, Metadata: { refused: v, declared_length: v, bait_template: v, [v]: v } } as Partial<GideonEvent>),
  notebook: (v, e) => notebookLogin(v, e),
  command: (v, e) => notebookCommand(`ping ${v}`, e),
  gate: (v, e) => gate({ Step: v, Action: v, Family: v, CorrectInRow: v, FamiliesInRow: v, ResponseMs: v, Fast: v, Proof: v, From: [v] }, { ...e, Handler: "notebook-command" }),
  call: (v, e) => toolCall(`open_ledger|map[topic:${v}]`, `The topic ${v} is not known.`, e),
  "call on the web": (v, e) => toolCall(`open_ledger|map[topic:${v}]`, v, { Description: "Web decoy", HTTPMethod: "POST", ...e }),
  chain: (v, e) => chain({ Step: v, Action: v, Family: v, Proof: v, From: [v] }, toolCall("", "", e)),
  trail: (v, e) => ({ ...trail({ Step: v, Position: v, Length: v, Clue: v, Seen: [v, v], SinceFirstMs: v, From: { [v]: v } }, e), ...e }) as GideonEvent,
  ssh: (v, e) => ({ ...trail({ Step: "ssh_note", Position: 2, Length: 4, Clue: v, Seen: ["web_clue", v], SinceFirstMs: 1 }, { ...e, Protocol: "SSH" }), User: v, Password: v, Command: `cat ${v}`, CommandOutput: v }) as GideonEvent,
}
/** One event of the kind per form: it is in all fields, and escaped in the forms. */
const of = (kind: string, SourceIp: string) => FORMS.map((f, i) => {
  const v = around(f, i)
  const e = KINDS[kind](v, {
    ID: `${kind}-${i}`, SessionID: `0123456789${kind}`, DateTime: iso(T + i * 1000), SourceIp, RemoteAddr: `${V4}:40000`, RequestURI: `/a?from=${v}`,
    HostHTTPRequest: v, UserAgent: `agent ${v}`, Cookies: `[Name: s, values: ${v}],`, Headers: `[Key: X-From, values: ${v}],`, HeadersMap: { Host: [v], [`X-${f}`]: ["1"] },
  })
  return { ...e, User: e.User || v, Password: e.Password || v, Body: e.Body || form({ note: v }) }
})
const ALL = Object.keys(KINDS).flatMap((kind) => of(kind, B))
const OWN = [...of("trail", V4).slice(0, 1), ...of("gateway", V4).slice(0, 1)].map((e, i) => ({ ...e, ID: `own-${i}`, SessionID: "fedcba9876543210" }))
const EVENTS = [...ALL, ...of("command", A), ev({ ID: "ssh-1", SourceIp: B, DateTime: iso(T), Status: "Start", User: "root" }), ...OWN]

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

it("the check sees every form, also in a form that was sent", async () => {
  own = await startMasked([], LISTS.ips)
  for (const f of FORMS) for (const s of [f, form({ f })]) expect(() => expectClean(JSON.stringify({ s }), s), s).toThrow()
})

describe.each(Object.entries(LISTS))("listed under %s", (_, lists) => {
  beforeEach(async () => {
    own = await startMasked(EVENTS, lists)
  })

  it.each(Object.keys(KINDS))("in no field of an event: %s", async (kind) => {
    const { maskOut } = await import("@/lib/server/always-mask")
    // One by one, so that every form that gets through is named.
    const leaks = of(kind, B).flatMap((e, i) => {
      try {
        expectClean(JSON.stringify(maskOut(e)), FORMS[i])
        return []
      } catch (error) {
        return [(error as Error).message]
      }
    })
    expect(leaks).toEqual([])
  })

  it("in no answer of a route", async () => {
    const { inferredId } = await import("@/lib/threads/types")
    for (const url of [
      "/api/events?range=all&withStats=1&limit=500", "/api/events?range=all&sort=details&dir=asc", "/api/events?range=all&session=trail-3", "/api/stats?range=all", "/api/stats?range=24h",
      "/api/threads?range=all", "/api/threads?range=all&view=sessions", `/api/threads/attacker?range=all&ip=${B}`, `/api/threads/events?range=all&ip=${B}`, `/api/threads/related?range=all&ip=${B}`,
      "/api/threads/techniques?range=all", "/api/threads/drivers?range=all", "/api/threads/automation?range=all", `/api/insights/ip?ip=${B}`, `/api/insights/ip?ip=${V4}`,
      "/api/insights/session?id=ssh-1", "/api/insights/context?session=command-0", "/api/alerts/history", "/api/config/services/activity",
      ...Object.keys(KINDS).map((k) => `/api/insights/session?id=${encodeURIComponent(inferredId({ ID: `${k}-0`, DateTime: "" }, B))}`),
      ...["Credential trail", "Reasoning gate", "MCP tool", "notebook-command", "ai-gateway-refused", HOST, V4, V6].map((q) => `/api/events?range=all&limit=500&q=${encodeURIComponent(q)}`),
    ]) {
      const res = await own.call(url)
      // A kind without a visit of its own has no session.
      if (!url.startsWith("/api/insights/session")) expect(res.status, url).toBe(200)
      expectClean(await res.text(), url)
    }
  })

  it("in no export, message, live event or question", async () => {
    await checkExports(own, [...ALL, ...OWN])
    for (const [field, value] of [["Handler", "ai-gateway-login-attempt"], ["Handler", "notebook-command"], ["Msg", "Credential trail"], ["Msg", "Reasoning gate"], ["Msg", "MCP tool chain"], ["Msg", "New MCP tool invocation"]]) {
      await checkAlerts(own, EVENTS, { field, op: "eq", value }, ["User", "Password", "RequestURI", "SourceIp"])
    }
    await checkLive(own, [...ALL, ...OWN])
    await checkQuestions(own, "command-0")
  })
})

describe("on a page", () => {
  let pages: ReturnType<typeof maskedPages>
  beforeEach(async () => {
    own = await startMasked(EVENTS, LISTS.maskOnlyIps)
    pages = maskedPages(own, nav)
  })

  it.each(Object.keys(KINDS))("the details of an event, and what its button copies: %s", async (kind) => {
    const { maskOut } = await import("@/lib/server/always-mask")
    // Every form, with another text around it in turn.
    for (const e of of(kind, B)) await pages.checkPanel(maskOut(e) as GideonEvent, { gate: "FamiliesInRow", chain: "tool chain", call: "open_ledger", "call on the web": "open_ledger", trail: "SinceFirstMs", ssh: "SinceFirstMs", refused: "declared_length" }[kind] ?? "Body")
  })
  it("the session replay", async () => {
    const { items } = JSON.parse(await read(`/api/threads?range=all&view=sessions&ip=${B}`)) as { items: { id: string }[] }
    expect(items.length).toBeGreaterThan(3)
    for (const { id } of items) await pages.checkReplay(id, "decoy")
  })
  it.each([
    ["/events?range=all", () => import("@/app/events/page"), "Credential trail"],
    ["/events?range=all&q=notebook-command", () => import("@/app/events/page"), "/a?from="],
    ["/?range=all", () => import("@/app/page"), B],
    ["/sessions?range=all&view=sessions", () => import("@/app/sessions/page"), B],
    [`/sessions?range=all&ip=${B}`, () => import("@/app/sessions/page"), "Notebook decoy"],
    ["/attack?range=all&tab=ai", () => import("@/app/attack/page"), ""],
  ] as [string, () => Promise<{ default: ComponentType }>, string][])("%s", async (url, load, text) => {
    await pages.show(url, load)
    await pages.waitForText(text)
    await pages.expectWell(url)
  })
})
