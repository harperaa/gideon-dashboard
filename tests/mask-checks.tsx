import fs from "node:fs"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ComponentType } from "react"
import { expect, vi } from "vitest"
import type { GideonEvent } from "@/lib/types"
import { fakeLive, setup, type Own } from "./always-mask-fixture"
import { assertNoLiveMarkup, ATTR_BREAK, SCRIPT } from "./payloads"
import { iso } from "./thread-events"

// Listed values in every form in which they can be written, and the checks that none of them
// is in an output. For the tests that put them in all fields of an event.

export const V4 = "192.0.2.10"
export const V4_IN_RANGE = "198.51.100.77"
export const V6 = "2001:db8:1234:5678::10"
export const HOST = "host.example.com"
export const USER = "caseyops"
export const LISTS = {
  ips: { ips: [V4, V6, "198.51.100.64/26"], hostnames: [HOST], usernames: [USER] },
  maskOnlyIps: { maskOnlyIps: [V4, V6, "198.51.100.64/26"], hostnames: [HOST], usernames: [USER] },
}

const reversed = (ip: string) => ip.split(".").reverse().join(".")
export const FORMS: string[] = [
  ...[V4, V4_IN_RANGE].flatMap((ip) => [
    ip, `${ip}:8080`, `http://${ip}:8080/a?b=${ip}`, ip.replaceAll(".", "-"), `ip-${ip.replaceAll(".", "-")}.example.net`, `${reversed(ip)}.in-addr.arpa`,
    ip.replaceAll(".", "%2E"), ip.replaceAll(".", "%2e"), ip.replaceAll(".", "%252E"), ip.replaceAll(".", "%2D"), ip.replaceAll(".", "\\."), ip.replaceAll(".", "[.]"), ip.replaceAll(".", "\\x2e"), ip.replaceAll(".", "\\u002e"),
  ]),
  reversed(V4), reversed(V4).replaceAll(".", "-"),
  V6, V6.toUpperCase(), `[${V6}]:8080`, `http://[${V6}]:8080/a`, V6.replaceAll(":", "%3A"), V6.replaceAll(":", "%3a").toUpperCase(), `${V6}%eth0`,
  HOST, HOST.toUpperCase(), `${HOST}:8080`, `https://www.${HOST}/a`, `user@${HOST}`, HOST.replaceAll(".", "%2E"), HOST.replaceAll(".", "\\."), HOST.replaceAll(".", "[.]"),
]
const AROUND: ((v: string) => string)[] = [(v) => v, (v) => `the client at ${v}, version 1`, (v) => `${SCRIPT}${v}${ATTR_BREAK}`, (v) => `"${v}"`]
/** The form with some text around it, by turns. */
export const around = (form: string, i: number) => AROUND[i % AROUND.length](form)
export const WAYS_AROUND = AROUND.length

const char = (_: string, hex: string) => String.fromCharCode(parseInt(hex, 16))
/** Every escaped character becomes the plain one. JSON doubles a backslash, and a page writes "&" as "&amp;". */
const plain = (text: string) =>
  text.toLowerCase()
    .replace(/%(?:25)*([2-7][0-9a-f])/g, char)
    .replace(/&(?:amp;)*#x0*([2-7][0-9a-f]);/g, char).replace(/&(?:amp;)*#0*(\d{2,3});/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&(?:amp;)*period;/g, ".").replace(/&(?:amp;)*colon;/g, ":")
    .replace(/\\+(?:x|u00)([2-7][0-9a-f])/g, char).replace(/\\+([.:-])/g, "$1").replace(/\[([.:-])\]/g, "$1").toLowerCase()
/** What all runs of base64 characters say, wherever the first group starts. */
function fromBase64(text: string): string {
  const out: string[] = []
  for (const [run] of text.replace(/%(?:25)*2b/gi, "+").replace(/%(?:25)*2f/gi, "/").matchAll(/[\w+/-]{6,}/g)) {
    for (const from of [0, 1, 2, 3]) out.push(Buffer.from(run.slice(from), "base64").toString("latin1").replaceAll("\0", ""))
  }
  return out.join("\n")
}
const NEEDLES = [V4, V4_IN_RANGE].flatMap((ip) => [ip, reversed(ip)]).flatMap((ip) => [ip, ip.replaceAll(".", "-")]).concat("2001:db8:1234", "host.example", "host-example", USER)
export function expectClean(text: string, where: string) {
  const once = fromBase64(text)
  for (const s of [text, once, fromBase64(once)].map(plain)) {
    for (const n of NEEDLES) {
      const i = s.indexOf(n)
      if (i >= 0) throw new Error(`${where}: ${n} is in …${s.slice(Math.max(0, i - 80), i + 60)}…`)
    }
  }
}

const SLOW = { timeout: 30_000 }

/** The dashboard on top of `events`, with `lists` as the only listed values. */
export async function startMasked(events: GideonEvent[], lists: object): Promise<Own> {
  const own = await setup({ events, env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  const at = iso(Date.now() - 20 * 60_000)
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ...lists }))
  fs.writeFileSync(path.join(own.dir, "alert-history.json"), JSON.stringify([{ id: "h1", ruleId: "r1", ruleName: `From ${HOST}`, severity: "warning", at, firedAt: at, groups: FORMS.map((key) => ({ key, count: 1 })), deliveries: [] }]))
  return own
}

export async function readClean(own: Own, url: string): Promise<string> {
  const res = await own.call(url)
  expect(res.status, url).toBe(200)
  const text = await res.text()
  expectClean(text, url)
  return text
}

/** Changes of the notebook one client can make in a minute, see /api/notebook. */
const CHANGES = 60

/** An investigation has room for 300 items, and the notebook for 200 investigations. */
const PER_INVESTIGATION = 60

/**
 * Puts what the "+" buttons of the events would add in investigations: their IDs, and how many
 * items they have together. As many as one client may add go through the route, and the others
 * are applied in one change, by the code that the route uses.
 */
export async function fillNotebook(own: Own, events: GideonEvent[]): Promise<{ ids: string[]; items: number }> {
  const { maskOut, resolveTree } = await import("@/lib/server/always-mask")
  const { eventItem, valueItem } = await import("@/lib/notebook/items")
  const { keyOf } = await import("@/lib/notebook/types")
  const { applyOp } = await import("@/lib/server/notebook/ops")
  const { changeNotebook } = await import("@/lib/server/notebook/store")
  const groups = Array.from({ length: Math.ceil(events.length / PER_INVESTIGATION) }, (_, n) => {
    const added = new Map<string, object>()
    for (const e of events.slice(n * PER_INVESTIGATION, (n + 1) * PER_INVESTIGATION)) {
      const shown = maskOut(e) as GideonEvent
      for (const item of [eventItem(shown), valueItem("client", shown.UserAgent ?? ""), valueItem("path", shown.RequestURI ?? ""), valueItem("command", shown.Command ?? "")]) {
        // The page has no button for what can't be an item, and adds each once.
        const key = keyOf(item.type, item.value)
        if (key) added.set(key, item)
      }
    }
    return [...added.values()]
  })
  const ids: string[] = []
  const op = (n: number, item: object) => ({ op: "addItem", ...(ids[n] ? { investigation: ids[n] } : { title: "Case" }), item })
  let changes = 0
  for (const [n, items] of groups.entries()) {
    for (const item of items.splice(0, CHANGES - changes)) {
      changes++
      const { status, body } = await own.post<{ id: string }>("/api/notebook", op(n, item))
      expect(status, `${JSON.stringify(body)} for ${JSON.stringify(item)}`).toBe(200)
      expectClean(JSON.stringify(body), "notebook")
      ids[n] = body.id
    }
  }
  await changeNotebook((nb) => groups.forEach((items, n) => items.forEach((item) => {
    changes++
    ids[n] = applyOp(nb, resolveTree(op(n, item))).id!
  })))
  return { ids, items: changes }
}

export async function checkExports(own: Own, events: GideonEvent[]) {
  const { ids, items } = await fillNotebook(own, events)
  expect(items).toBeGreaterThanOrEqual(events.length)
  await readClean(own, "/api/notebook")
  for (const id of ids) await readClean(own, `/api/notebook/investigations/${id}`)
  for (const format of ["md", "json"]) {
    for (const raw of ["", "&raw=1"]) {
      const text = await readClean(own, `/api/notebook/export?format=${format}${raw}`)
      if (format === "json") expect((JSON.parse(text) as { investigations: { items: object[] }[] }).investigations.flatMap((i) => i.items)).toHaveLength(items)
    }
  }
}

/** Messages and test results of a rule on `condition`, by each of `fields`. */
export async function checkAlerts(own: Own, events: GideonEvent[], condition: { field: string; op: string; value: string }, fields: string[]) {
  const { buildRequest } = await import("@/lib/server/alerts/notify")
  const { evaluateRule, sampleEvents } = await import("@/lib/server/alerts/evaluate")
  for (const field of fields) {
    const rule = { id: "r", name: `From ${HOST}`, enabled: true, severity: "info", conditions: [condition], window: "1h", thresholdOp: "gte", threshold: 1, groupBy: field, intervalSeconds: 60, cooldownMinutes: 1, channels: [] }
    const { firing } = await evaluateRule(rule as never)
    expect(firing.length).toBeGreaterThan(0)
    const samples = [...(await sampleEvents(rule as never, firing, 5)), ...events]
    for (const type of ["webhook", "slack", "discord", "telegram", "feishu", "dingtalk", "wecom"]) {
      expectClean(buildRequest({ id: "c", name: "c", type, enabled: true, url: "https://example.com/hook", chatId: "1" } as never, { rule: rule as never, firing, samples, at: new Date() }).payload, type)
    }
    const { status, body } = await own.post<{ samples: object[] }>("/api/alerts/test-rule", rule)
    expect(status, "test-rule").toBe(200)
    expect(body.samples.length, "test-rule").toBeGreaterThan(0)
    expectClean(JSON.stringify(body), "test-rule")
  }
}

export async function checkLive(own: Own, events: GideonEvent[]) {
  vi.stubEnv("GIDEON_LIVE_EVENTS_URL", "http://127.0.0.1:2113")
  vi.stubEnv("GIDEON_LIVE_EVENTS_TOKEN", "example-token")
  for (const e of events) {
    const upstream = fakeLive(e)
    const stop = new AbortController()
    const reader = (await own.call("/api/live", { signal: stop.signal })).body!.getReader()
    let text = ""
    while (!text.includes("event: event")) text += new TextDecoder().decode((await reader.read()).value)
    stop.abort()
    upstream.stop()
    expectClean(text, "live")
  }
}

/** The analyst (a stub) gets the question and an ID, and nothing of an event. Its answer is masked. */
export async function checkQuestions(own: Own, sessionId: string) {
  const asked: string[] = []
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    asked.push(String(init?.body ?? ""))
    return Response.json({ answer: `It was ${FORMS.join(" and ")}.`, provider: "p", model: "m" })
  })
  for (const [url, body] of [["/api/analyst/ask", { question: "Who was this?", sessionId }], ["/api/docs/ask", { question: "What is an MCP client?" }]] as const) {
    const { status, body: answer } = await own.post(url, body)
    expect(status, url).toBe(200)
    expectClean(JSON.stringify(answer), url)
  }
  expect(asked).toHaveLength(2)
  for (const text of asked) expectClean(text, "question")
}

/** Pages that read from the routes of `own`. `nav` is what the test's mock of next/navigation uses. */
export function maskedPages(own: Own, nav: { path: string }) {
  let running = 0
  const copied: string[] = []
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    running++
    try {
      return await own.call(String(url), init)
    } finally {
      running--
    }
  })
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => void copied.push(s) } })

  async function show(url: string, load: () => Promise<{ default: ComponentType }>) {
    window.history.replaceState(null, "", url)
    nav.path = url.split("?")[0]
    const { SidebarProvider } = await import("@/components/ui/sidebar")
    const { TooltipProvider } = await import("@/components/ui/tooltip")
    const { DrillProvider } = await import("@/components/drill/drill")
    const { default: Page } = await load()
    return render(<TooltipProvider><SidebarProvider><DrillProvider><Page /></DrillProvider></SidebarProvider></TooltipProvider>)
  }
  const waitForText = (text: string) => waitFor(() => expect(document.body.textContent).toContain(text), SLOW)
  const expectWell = async (where: string) => {
    await waitFor(() => expect(running).toBe(0), SLOW)
    expectClean(document.documentElement.outerHTML, where)
    expectClean(document.body.textContent ?? "", `${where}, text`)
    assertNoLiveMarkup(document.body)
  }
  /** The details of an event, and what the button there copies: with `field` in it. */
  async function checkPanel(event: GideonEvent, field: string) {
    const { EventPanel } = await import("@/components/drill/event-panel")
    await show("/events", async () => ({ default: () => <EventPanel event={event} /> }))
    fireEvent.click(await screen.findByText("Copy JSON"))
    await waitFor(() => expect(copied.length).toBeGreaterThan(0), SLOW)
    await expectWell("event")
    expect(copied.join()).toContain(field)
    expectClean(copied.join(), "clipboard")
    copied.length = 0
    cleanup()
  }
  async function checkReplay(id: string, text: string) {
    const { SessionPanel } = await import("@/components/drill/session-panel")
    await show("/sessions", async () => ({ default: () => <SessionPanel id={id} /> }))
    await waitForText(text)
    await expectWell("replay")
    cleanup()
  }
  return { show, waitForText, expectWell, checkPanel, checkReplay }
}
