// @vitest-environment jsdom
import { cleanup } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { linkForm } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"
import type { Own } from "./always-mask-fixture"
import { HOST, LISTS, startMasked, V4, V6 } from "./mask-checks"
import { eventsOf, FILE, leaks, outputs, pages, report, type Case } from "./mask-outputs"

// A shell script in base64, on one long line of a command, with a listed value in it. The
// base64 is whole here. When it comes in several commands and the value is in two of them,
// each is read on its own, see "Always masked" in the README.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 })

const VALUES: Record<string, string> = { IPv4: V4, IPv6: V6, host: HOST }

const LINES = (n: number) => Array.from({ length: n }, (_, i) => `echo "step ${i + 1}: nothing to do"\n`).join("")
/** Harmless, and about 670 bytes. The value is in it twice, in the middle. `shift` moves it to another base64 offset. */
const script = (v: string, shift = 0, before = LINES(9)) => `#!/bin/sh\n${"#".repeat(shift)}\n${before}LABEL=xx/${v}\nIP=${v}\n${LINES(9)}exit 0\n`
const b64 = (s: string | Buffer) => Buffer.from(s as string).toString("base64")

const each = (make: (v: string, shift: number, name: string) => Case[]): Case[] =>
  Object.entries(VALUES).flatMap(([kind, v]) => [0, 1, 2].flatMap((shift) => make(v, shift, `${kind}, offset ${shift}`)))
const one = (name: string, Command: string, more: Partial<GideonEvent> = {}): Case => ({ name, commands: [{ Command, ...more }] })

const WRITES: Record<string, (s: string) => string> = {
  "double quotes": (s) => `echo "${s}" > ${FILE}`,
  "no quotes": (s) => `echo ${s} > ${FILE}`,
  "echo -n": (s) => `echo -n '${s}' > ${FILE}`,
  printf: (s) => `printf '${s}' > ${FILE}`,
  "printf %s": (s) => `printf '%s' '${s}' > ${FILE}`,
  "printf %s, no quotes": (s) => `printf %s ${s}>${FILE}`,
  "into base64 -d": (s) => `echo '${s}' | base64 -d > /tmp/x.sh; cat ${FILE}`,
  "into base64 -d, no spaces": (s) => `echo ${s}|base64 -d>/tmp/x.sh;cat ${FILE}`,
}

const latin1 = (s: string) => Buffer.from(s, "latin1")
const bytes: Record<string, (v: string, shift: number) => Buffer> = {
  "UTF-8 letters": (v, n) => Buffer.from(script(v, n, `# déjà vu, 你好\n${LINES(8)}`)),
  "single bytes above 7F": (v, n) => latin1(script(v, n, `# d\xe9j\xe0 \xff\xfe\n${LINES(8)}`)),
  "such bytes around the value": (v, n) => latin1(script(`\xff${v}\xfe`, n)),
}

const MAIN = each((v, n, name) => [one(name, `echo '${b64(script(v, n))}' > ${FILE}`)])
const GROUPS: Record<string, Case[]> = {
  "one command": MAIN,
  "in CommandRaw and CommandOutput too": each((v, n, name) => {
    const Command = `echo '${b64(script(v, n))}' > ${FILE}`
    return [one(name, Command, { CommandRaw: `${Command}\r\n`, CommandOutput: `${b64(script(v, n))}\n` })]
  }),
  "written in other ways": each((v, n, name) => Object.entries(WRITES).map(([way, write]) => one(`${name}, ${way}`, write(b64(script(v, n)))))),
  "bytes that are not ASCII": each((v, n, name) => Object.entries(bytes).map(([way, make]) => one(`${name}, ${way}`, `echo '${b64(make(v, n))}' > ${FILE}`))),
  "cut off at the end": each((v, n, name) => [1, 2, 3, 5].map((off) => one(`${name}, ${off} off`, `echo '${b64(script(v, n)).replace(/=+$/, "").slice(0, -off)}' > ${FILE}`))),
}

let own: Own
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
})
afterEach(() => {
  cleanup()
  own?.cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it("the script is as long as it should be, with the value at each base64 offset", () => {
  for (const v of Object.values(VALUES)) {
    const texts = [0, 1, 2].map((n) => script(v, n))
    for (const t of texts) expect(Math.abs(b64(t).length - 900)).toBeLessThan(150)
    for (const before of ["LABEL=xx/", "IP="]) expect(new Set(texts.map((t) => (t.indexOf(before + v) + before.length) % 3)).size).toBe(3)
  }
})

it("the check finds the value in every command, and in every output when nothing is listed", async () => {
  for (const [group, cases] of Object.entries(GROUPS)) for (const c of cases) expect(leaks(JSON.stringify(eventsOf([c]))), `${group}: ${c.name}`).not.toEqual([])
  const events = eventsOf(MAIN)
  own = await startMasked(events, {})
  const out = [...(await outputs(own, events)), ...(await pages(own, nav, events))]
  // The test of a rule shows the five newest events only.
  expect(out.filter(([w]) => w === "alert test").flatMap(([, text]) => leaks(text)).join()).toContain(HOST)
  const found: Record<string, string[]> = {}
  for (const [where, text] of out) (found[where] ??= []).push(...leaks(text))
  for (const where of [
    "events list", "events list, sorted", "top commands", "search", "attacker thread", "session replay", "IP profile", "notebook", "investigation", "export, md", "export, json", "export, md&raw=1", "export, json&raw=1", "alert, webhook", "live",
    "event detail", "copy button", "session replay page", "events page", "search page", "overview", "thread page", "investigation page",
  ]) expect(found[where], where).toEqual(expect.arrayContaining([V4, V6, HOST].map((v) => expect.stringContaining(v))))
})

describe.each(Object.entries(GROUPS))("%s", (_, cases) => {
  const events = eventsOf(cases)
  it("in no answer, export, message or live event", async () => {
    own = await startMasked(events, LISTS.ips)
    expect(report(await outputs(own, events))).toEqual({})
  })
  it("on no page, and not in what the button copies", async () => {
    own = await startMasked(events, LISTS.maskOnlyIps)
    expect(report(await pages(own, nav, events))).toEqual({})
  })
})

it("a search still finds the event", async () => {
  const events = eventsOf(MAIN)
  own = await startMasked(events, LISTS.ips)
  const { maskOut } = await import("@/lib/server/always-mask")
  const find = async (query: string) => ((await own.get<{ items: GideonEvent[] }>(`/api/events?range=all&limit=500&${query}`)).items.map((e) => e.ID).sort())
  expect(await find("q=x.b64")).toHaveLength(MAIN.length)
  for (const e of events.filter((e) => e.Command)) {
    // By the mask as the page has it, and by the text itself. A search has at most 200 characters.
    const masked = linkForm(maskOut(e.Command))
    expect(masked).not.toBe(e.Command)
    expect(await find(`command=${encodeURIComponent(masked)}`)).toEqual([e.ID])
    expect(await find(`q=${encodeURIComponent(masked)}`)).toContain(e.ID)
    const middle = e.Command.slice(420, 600)
    expect(await find(`q=${encodeURIComponent(middle)}`)).toContain(e.ID)
  }
})
