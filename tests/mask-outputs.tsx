import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react"
import type { ComponentType } from "react"
import { expect, vi } from "vitest"
import type { GideonEvent } from "@/lib/types"
import { fakeLive, type Own } from "./always-mask-fixture"
import { expectClean, fillNotebook, HOST, maskedPages, USER, V4, V6 } from "./mask-checks"
import { B, ev, iso } from "./thread-events"

// Everything in which commands of shell sessions are shown, and what can still be read of a
// listed value there. The commands of these tests all name the file FILE.

export const FILE = "/tmp/x.b64"
const T = Date.now() - 20 * 60_000

export interface Case {
  name: string
  /** The commands of one session, in order. */
  commands: Partial<GideonEvent>[]
}
export const eventsOf = (cases: Case[]): GideonEvent[] =>
  cases.flatMap(({ commands }, i) => {
    const e = { ID: `shell-${i}`, SourceIp: B, User: "root" }
    const at = (n: number) => iso(T + i * 8000 + n * 1000)
    return [ev({ ...e, DateTime: at(0), Status: "Start", Msg: "New SSH Terminal Session" }), ...commands.map((c, n) => ev({ ...e, ...c, DateTime: at(n + 1), Msg: "SSH Terminal Session Interaction" }))]
  })

// ---- What can be read ----

/** What all runs of base64 characters say, from each of the first four, as in mask-checks. */
export function decoded(text: string): string {
  const out: string[] = []
  for (const [run] of text.matchAll(/[\w+/-]{6,}/g)) for (const from of [0, 1, 2, 3]) out.push(Buffer.from(run.slice(from), "base64").toString("latin1"))
  return out.join("\n")
}
/** The text, and what is encoded in it once and twice. */
export const readings = (text: string) => [text, decoded(text), decoded(decoded(text))].join("\n")

const SHORTEST: Record<string, number> = { [V4]: 6, [V6]: 9, [HOST]: 6, [USER]: 6 }
/** The longest part of the value that is in the text, when it is long enough to be no accident. */
function partOf(v: string, text: string): string | null {
  for (let n = v.length; n >= SHORTEST[v]; n--) {
    for (let i = 0; i + n <= v.length; i++) {
      const part = v.slice(i, i + n)
      if (!".example.com".includes(part) && text.includes(part)) return part
    }
  }
  return null
}
/** Every value of which a part can be read in the text, and what is around it when it is there as it is. */
export function leaks(text: string): string[] {
  const all = readings(text)
  return Object.keys(SHORTEST).flatMap((v) => {
    const part = partOf(v, all)
    if (part === null) return []
    const at = text.indexOf(part)
    return [at < 0 ? `"${part}" in base64` : `"${part}" in ${JSON.stringify(text.slice(Math.max(0, at - 12), at + part.length + 6))}`]
  })
}

/** What can be read of a value, and where. */
export function report(out: Outputs, find: (text: string, where: string) => string[] = leaks): Record<string, string> {
  const found = new Map<string, Set<string>>()
  const add = (what: string, where: string) => void found.set(what, (found.get(what) ?? new Set()).add(where))
  for (const [where, text] of out) {
    for (const part of find(text, where)) add(part, where)
    try {
      expectClean(text, where)
    } catch (e) {
      add(`whole: ${/: (\S+) is in/.exec((e as Error).message)?.[1]}`, where)
    }
  }
  return Object.fromEntries([...found].map(([what, where]) => [what, where.size > 8 ? `${where.size} outputs` : [...where].join(" | ")]))
}

// ---- The outputs ----

export type Outputs = [where: string, text: string][]

/** Answers of the routes, messages, exports and the live view. */
export async function outputs(own: Own, events: GideonEvent[]): Promise<Outputs> {
  const out: Outputs = []
  const read = async (url: string) => {
    const res = await own.call(url)
    expect(res.status, url).toBe(200)
    return res.text()
  }
  const sessions = [...new Set(events.map((e) => e.ID))]
  for (const [where, url] of [
    ["events list", "/api/events?range=all&withStats=1&limit=500"], ["events list, sorted", "/api/events?range=all&sort=details&dir=asc&limit=500"], ["top commands", "/api/stats?range=all"], ["search", "/api/events?range=all&limit=500&q=x.b64"],
    ["attackers", "/api/threads?range=all"], ["sessions", "/api/threads?range=all&view=sessions&limit=100"], ["attacker", `/api/threads/attacker?range=all&ip=${B}`], ["attacker thread", `/api/threads/events?range=all&ip=${B}&limit=200`],
    ["shared values", `/api/threads/related?range=all&ip=${B}`], ["driver reasons", "/api/threads/automation?range=all"], ["IP profile", `/api/insights/ip?ip=${B}`], ["context", `/api/insights/context?session=${sessions[0]}`],
    ...sessions.map((id) => ["session replay", `/api/insights/session?id=${id}`]),
  ]) out.push([where, await read(url)])

  const { ids } = await fillNotebook(own, events.filter((e) => e.Command.includes(FILE)))
  out.push(["notebook", await read("/api/notebook")])
  for (const id of ids) out.push(["investigation", await read(`/api/notebook/investigations/${id}`)])
  for (const format of ["md", "json"]) for (const raw of ["", "&raw=1"]) out.push([`export, ${format}${raw}`, await read(`/api/notebook/export?format=${format}${raw}`)])

  const { buildRequest } = await import("@/lib/server/alerts/notify")
  const { evaluateRule, sampleEvents } = await import("@/lib/server/alerts/evaluate")
  for (const groupBy of ["Command", undefined]) {
    const rule = { id: "r", name: "Commands", enabled: true, severity: "info", conditions: [{ field: "Command", op: "contains", value: FILE }], window: "1h", thresholdOp: "gte", threshold: 1, groupBy, intervalSeconds: 60, cooldownMinutes: 1, channels: [] }
    const { firing } = await evaluateRule(rule as never)
    expect(firing.length).toBeGreaterThan(0)
    const samples = [...(await sampleEvents(rule as never, firing, 5)), ...events]
    for (const type of ["webhook", "slack", "discord", "telegram", "feishu", "dingtalk", "wecom"]) {
      out.push([`alert, ${type}`, buildRequest({ id: "c", name: "c", type, enabled: true, url: "https://example.com/hook", chatId: "1" } as never, { rule: rule as never, firing, samples, at: new Date() }).payload])
    }
    const { status, body } = await own.post("/api/alerts/test-rule", rule)
    expect(status).toBe(200)
    out.push(["alert test", JSON.stringify(body)])
  }

  vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113")
  vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
  for (const e of events.filter((e) => e.Command.includes(FILE))) {
    const upstream = fakeLive(e)
    const stop = new AbortController()
    const reader = (await own.call("/api/live", { signal: stop.signal })).body!.getReader()
    let text = ""
    while (!/event: event\n[^]*?\n\n/.test(text)) text += new TextDecoder().decode((await reader.read()).value)
    stop.abort()
    upstream.stop()
    out.push(["live", text])
  }
  return out
}

/** Pages and panels, and what the button of an event copies. `nav` is what the test's mock of next/navigation uses. */
export async function pages(own: Own, nav: { path: string }, events: GideonEvent[]): Promise<Outputs> {
  const out: Outputs = []
  const { maskOut } = await import("@/lib/server/always-mask")
  const { ids } = await fillNotebook(own, events.filter((e) => e.Command.includes(FILE)))
  const { show, waitForText, expectWell } = maskedPages(own, nav)
  const copied: string[] = []
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => void copied.push(s) } })
  const add = (where: string) => {
    out.push([where, document.documentElement.outerHTML], [`${where}, text`, document.body.textContent ?? ""])
    cleanup()
  }
  const { EventPanel } = await import("@/components/drill/event-panel")
  for (const e of events.filter((e) => e.Command.includes(FILE))) {
    const event = maskOut(e)
    await show("/events", async () => ({ default: () => <EventPanel event={event} /> }))
    fireEvent.click(await screen.findByText("Copy JSON"))
    await waitFor(() => expect(copied.length).toBeGreaterThan(0))
    out.push(["copy button", copied.pop()!])
    add("event detail")
  }
  const { SessionPanel } = await import("@/components/drill/session-panel")
  for (const id of new Set(events.map((e) => e.ID))) {
    await show("/sessions", async () => ({ default: () => <SessionPanel id={id} /> }))
    await waitForText(FILE)
    add("session replay page")
  }
  const { NotebookProvider } = await import("@/components/notebook/provider")
  const { InvestigationView } = await import("@/components/notebook/investigation-view")
  const { default: NotebookPage } = await import("@/app/notebook/page")
  const inNotebook = (page: React.ReactNode) => async () => ({ default: () => <NotebookProvider>{page}</NotebookProvider> })
  for (const [where, url, load, text] of [
    ["events page", "/events?range=all", () => import("@/app/events/page"), "x.b64"],
    ["search page", "/events?range=all&q=x.b64", () => import("@/app/events/page"), "x.b64"],
    ["overview", "/?range=all", () => import("@/app/page"), "x.b64"],
    ["thread page", `/sessions?range=all&ip=${B}`, () => import("@/app/sessions/page"), "x.b64"],
    ["driver page", "/attack?range=all&tab=ai", () => import("@/app/attack/page"), events.some((e) => e.Command.startsWith("please tell me")) ? "cd /tmp; echo" : "Read the session"],
    ["notebook page", "/notebook", inNotebook(<NotebookPage />), "Case"],
    ...ids.map((id) => ["investigation page", `/notebook/${id}`, inNotebook(<InvestigationView id={id} />), "echo"]),
  ] as [string, string, () => Promise<{ default: ComponentType }>, string][]) {
    await show(url, load)
    await waitForText(text)
    // Waits for the last answer. What it finds is found again by the caller.
    await expectWell(where).catch(() => {})
    add(where)
  }
  return out
}
