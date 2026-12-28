// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { linkForm, refParts } from "@/lib/mask-ref"
import { textCheck } from "@/lib/notebook/marks"
import type { GideonEvent } from "@/lib/types"
import type { Own } from "./always-mask-fixture"
import { startMasked, USER } from "./mask-checks"
import { eventsOf, FILE, outputs, pages, type Case } from "./mask-outputs"
import { http, iso } from "./thread-events"
import { b64, BREAKS, isSplit, readable, script, VALUES, wrap } from "./wrapped-base64"

// Base64 in lines with a listed value over two of them, in a command, a heredoc, an output and
// the body of a request: in every answer, export, message, live event and page.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 })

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

const listOf = (kind: string, v: string) => (kind === "username" ? { usernames: [USER] } : { hostnames: [v] })

it.each([
  ["IPv4", 20, "LF"], ["IPv4", 76, "\\n"], ["IPv6", 57, "CRLF"], ["IPv6", 64, "%0A"], ["host", 59, "LF"], ["host", 76, "\\\\r\\\\n"], ["username", 4, "LF"], ["username", 20, "\\r\\n"],
] as const)("%s in lines of %i characters that end with %s", async (kind, width, name) => {
  const v = VALUES[kind]
  const br = BREAKS[name]
  let shift = 0
  while (!isSplit(v, shift, width)) shift++
  // A short one too, so that the examples and titles have all of it before they are shortened.
  const [text, short] = [b64(script(v, shift + 1)), b64(`IP=${v}\nEND\n`)].map((s) => wrap(s, width, br))
  const more = ["id", "date", "uptime"].map((c) => ({ Command: `cd /; ${c} 2>/dev/null` })).concat({ Command: "please tell me what this is and how can you help" })
  const cases: Case[] = [`cd /tmp; echo '${text}' > ${FILE} 2>/dev/null`, `cd /tmp; echo '${short}' > ${FILE} 2>/dev/null`, `cat > ${FILE} <<EOF${br}${text}${br}EOF`].map((Command, i) => ({ name, commands: [{ Command, CommandOutput: i ? "" : text }, ...more] }))
  const events = [...eventsOf(cases), http({ DateTime: iso(Date.now() - 60_000), RequestURI: FILE, Body: `file=${text}` })]
  own = await startMasked(events, listOf(kind, v))
  const out = [...(await outputs(own, events)), ...(await pages(own, nav, events))]

  // The text of a comment on a part of a command, and a highlight of it.
  const { investigations: [{ id }] } = await own.get<{ investigations: { id: string }[] }>("/api/notebook")
  const { items } = await own.get<{ items: { type: string; key: string; value: string }[] }>(`/api/notebook/investigations/${id}`)
  const commands = items.filter((i) => i.type === "command")
  expect(commands).toHaveLength(3)
  for (const i of commands) {
    const on = { field: "text", from: 2, to: i.value.length - 2, check: textCheck(i.value) }
    for (const op of [{ op: "addComment", body: "note", on }, { op: "highlight", ...on, color: 0 }]) expect((await own.post("/api/notebook", { investigation: id, key: i.key, ...op })).status).toBe(200)
  }
  for (const url of [`/api/notebook/investigations/${id}`, "/api/notebook/export?format=md", "/api/notebook/export?format=json"]) out.push([`quoted, ${url.split("/").at(-1)}`, await (await own.call(url)).text()])

  // In JSON a backslash is doubled.
  const found = out.flatMap(([where, t]) => {
    const part = readable(t, v, true) || readable(t.replaceAll("\\\\", "\\"), v, true)
    return part ? [`${where}: ${part}`] : []
  })
  expect([...new Set(found)]).toEqual([])

  // By the mask as a page has it, and by the text itself. The search box takes one line.
  const { maskOut } = await import("@/lib/server/always-mask")
  const command = eventsOf(cases).find((e) => e.Command.includes(short))!
  const masked = maskOut(command.Command)
  expect(masked).not.toBe(command.Command)
  const line = refParts(masked).find((p) => p.id)!.text
  for (const query of [`command=${encodeURIComponent(linkForm(masked))}`, `q=${encodeURIComponent(line)}`, `q=${encodeURIComponent(short.split(/[\r\n]/)[0])}`]) {
    const { items } = await own.get<{ items: GideonEvent[] }>(`/api/events?range=all&limit=100&${query}`)
    expect(items.map((e) => e.ID), query).toContain(command.ID)
    if (query.startsWith("command")) expect(items).toHaveLength(1)
  }
})
