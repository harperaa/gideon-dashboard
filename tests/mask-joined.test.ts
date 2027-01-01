import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"
import { fakeLive, setup, type Own } from "./always-mask-fixture"
import { EXACT, GROUPS, type Group } from "./mask-joined-cases"
import production from "./mask-joined-prod.json"
import { pub } from "./otx-util"
import { withBoth } from "./share-opencti-util"
import { ran } from "./share-util"
import { B, ev, iso } from "./thread-events"

// Listed values that are joined to each other or to another word. Production (c7f0a6f) masks each
// of these, and #73 left some of them in the clear. All values are made up.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

const TMP = path.join(process.cwd(), ".tmp")
const T0 = Date.now() - 10 * 60_000
/** By the name of the group and the text. */
const MASKS: Record<string, Record<string, string>> = production.masks
const line = (e: GideonEvent) => JSON.stringify({ msg: "New Event", event: e }) + "\n"
const event = (text: string, i: number, at = T0) => ev({ DateTime: iso(at), ID: `j${i}`, SourceIp: B, User: text, Command: text, CommandOutput: text })
const purgeOf = (strings: string[] = []) => `strings: ${JSON.stringify(strings)}\n`

let own: Own | undefined
async function start({ lists, texts }: Pick<Group, "lists" | "texts">) {
  fs.mkdirSync(TMP, { recursive: true })
  own = await setup({
    events: texts.map((t, i) => event(t, i)),
    root: TMP,
    env: { DASHBOARD_OWNER_IDENTIFIERS: "", DASHBOARD_OWNER_DEFAULTS: "false", GIDEON_LIVE_EVENTS_URL: "http://127.0.0.1:2113", GIDEON_LIVE_EVENTS_TOKEN: "example-token" },
  })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: lists.ips ?? [], hostnames: lists.hostnames ?? [], usernames: lists.usernames ?? [] }))
  fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), purgeOf(lists.strings))
  fs.writeFileSync(path.join(own.dir, "gideon.log.1"), texts.map((t, i) => line(event(t, i, T0 - 60_000))).join(""))
  vi.resetModules()
  return own
}
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(() => {
  own?.cleanup()
  own = undefined
  vi.restoreAllMocks()
})

const readable = (text: string) => plainMasks(text).replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).toLowerCase()
function expectMasked(text: string, values: string[], where: string) {
  for (const v of values) expect(readable(text), `${where}: ${v}`).not.toContain(v)
}

async function liveText(own: Own, event: GideonEvent) {
  const upstream = fakeLive(event)
  const stop = new AbortController()
  const reader = (await own.call("/api/live", { signal: stop.signal })).body!.getReader()
  let text = ""
  while (!text.includes("event: event")) text += new TextDecoder().decode((await reader.read()).value)
  stop.abort()
  upstream.stop()
  return text
}

describe.each(GROUPS)("$name", (group) => {
  it("is as masked as in production", async () => {
    await start(group)
    const { maskOut, resolveText } = await import("@/lib/server/always-mask")
    for (const text of group.texts) {
      const was = MASKS[group.name][text]
      expect(was, text).toBeTypeOf("string")
      expectMasked(was, group.values, `production, ${JSON.stringify(text)}`)
      const out = maskOut(text)
      expectMasked(out, group.values, JSON.stringify(text))
      // Masks stand for what was there, so links with them keep working.
      expect(resolveText(out)).toBe(text)
    }
  })

  it("on the pages, the live view, the notebook and its export, and from the rotated log", async () => {
    const own = await start(group)
    for (const url of ["/api/events?range=all&withStats=1", `/api/threads/events?range=all&ip=${B}`, "/api/stats?range=all"]) {
      const res = await own.call(url)
      expect(res.status, url).toBe(200)
      expectMasked(await res.text(), group.values, url)
    }
    const rule = {
      id: "r", name: "Commands", enabled: true, severity: "info", conditions: [{ field: "SourceIp", op: "equals", value: B }],
      window: "1h", thresholdOp: "gte", threshold: 1, intervalSeconds: 60, cooldownMinutes: 1, channels: [],
    }
    const tested = await own.post("/api/alerts/test-rule", rule)
    expect(tested.status).toBe(200)
    expectMasked(JSON.stringify(tested.body), group.values, "test-rule")

    const { maskOut } = await import("@/lib/server/always-mask")
    for (const [i, text] of group.texts.entries()) {
      expectMasked(await liveText(own, event(text, i)), group.values, `live, ${JSON.stringify(text)}`)
      expect((await own.post("/api/notebook", { op: "addItem", title: `Case ${i}`, item: { type: "command", value: maskOut(text) } })).status).toBe(200)
    }
    for (const url of [...(group.readableInKeys ? [] : ["/api/notebook"]), "/api/notebook/export?format=json"]) expectMasked(await (await own.call(url)).text(), group.values, url)

    // No page reads the rotated file. What is taken from it goes through the same masking.
    const rotated = own.read("gideon.log.1").trim().split("\n").map((l) => (JSON.parse(l) as { event: GideonEvent }).event)
    expect(rotated.map((e) => e.Command)).toEqual(group.texts)
    expectMasked(JSON.stringify(maskOut(rotated)), group.values, "gideon.log.1")
  })
})

it.each(EXACT)("$name: each value has its own mask, as in production", async (group) => {
  await start(group)
  const { maskOut } = await import("@/lib/server/always-mask")
  for (const text of group.texts) expect(plainMasks(maskOut(text)), text).toBe(MASKS[group.name][text])
})

it("is masked in what is shared with OTX and OpenCTI", async () => {
  const all = (key: keyof Group["lists"]) => [...new Set(GROUPS.flatMap((g) => g.lists[key] ?? []))]
  fs.mkdirSync(TMP, { recursive: true })
  const share = await withBoth({
    // Who mentions a listed value isn't offered, so another one is there as well.
    events: [...GROUPS.flatMap((g) => g.texts).map((text) => ran(pub(1), { Command: `get ${text}` })), ran(pub(2))],
    // Without the sensor's own address and a purge list nothing can be shared.
    lists: { ips: all("ips"), maskOnlyIps: [pub(200)], hostnames: all("hostnames"), usernames: all("usernames") },
    purge: `ips:\n  - 203.0.113.190\n${purgeOf(all("strings"))}`,
  })
  try {
    const values = GROUPS.flatMap((g) => g.values)
    expectMasked(JSON.stringify(await share.preview()), values, "preview")
    expectMasked(JSON.stringify(await share.to("both")), values, "result")
    for (const [to, seen] of [["OTX", share.otx.seen], ["OpenCTI", share.seen]] as const) {
      const sent = seen.map((r) => r.body).join("\n")
      expect(sent, to).toContain(pub(2))
      expectMasked(sent, values, to)
    }
  } finally {
    await share.close()
  }
})

it("leaves what is not listed, beside a word with a code", async () => {
  await start({ lists: { ips: ["2001:db8:3d4f:7::9", "192.0.2.10"], hostnames: ["zqaaad.net"], usernames: ["zqaaab"] }, texts: [] })
  const { maskOut } = await import("@/lib/server/always-mask")
  for (const text of [
    "hello-hello %68ello", "2001:db8:3d4f:7::8.2001:db8:3d4f:7::7 %68ello", "192.0.2.100-192.0.2.101 %68ello", "other-zqaaad.net %68ello", "zqaaabx-hello %68ello", "::ffff:198.51.100.7 %68ello",
  ]) expect(maskOut(text), text).toBe(text)
  expect(plainMasks(maskOut("192.0.2.10 192.0.2.100 %68ello"))).toBe("***.***.***.10 192.0.2.100 %68ello")
})

it("very many joined values take time in proportion to their number", async () => {
  await start({ lists: { ips: ["1477::9", "1551::9", "192.0.2.181"], hostnames: ["zqaaad.net"], usernames: ["zqaaab"] }, texts: [] })
  const { maskOut } = await import("@/lib/server/always-mask")
  const started = performance.now()
  for (const part of ["1477::9.1551::9.", "zqaaad.net-", "zqaaab-zqaaad.net ", "1477::9192.0.2.181", "1477::9\u200b0"]) maskOut(`${part.repeat(Math.ceil(50_000 / part.length))} %68ello`)
  expect(performance.now() - started).toBeLessThan(4000)
})
