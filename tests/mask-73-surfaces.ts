import fs from "node:fs"
import path from "node:path"
import type { GideonEvent } from "@/lib/types"
import { fakeLive, setup, type Own } from "./always-mask-fixture"
import { B, ev, iso } from "./thread-events"
import { withBoth } from "./share-opencti-util"
import { pub } from "./otx-util"
import { dropped, hash, ran } from "./share-util"

// Surfaces whose answers must stay at least as masked as production. Synthetic data only.

export const EMAIL = "casey@example.org"
export const SHORT = "ab"
export const USER = "caseyops"
export const PHRASE = "night watch"
export const HOST = "node7.example.test"
export const IP6 = "fd77:12ab::9c3e"
export const IP6B = "fd77:12ab::9c3f"
export const LOOKALIKE = "\uFF0E"
export const CASE1 = `${EMAIL.replace("@", "%40")} other%31`
export const CASE2 = "%61%62"
export const CASE3_USER = `${USER}${LOOKALIKE}${HOST}`
export const CASE3_TEXT = `${PHRASE}${LOOKALIKE}${HOST}`
export const GLUED6 = `${IP6}\u200B${IP6B}`

export const NEEDLES = [EMAIL, "casey@example", USER, PHRASE, HOST, "example.test", IP6, IP6B, CASE1, CASE3_USER, CASE3_TEXT, GLUED6]
/** Whole coded forms that must not appear as written. Short names are not searched as letters. */
export const CODED_FORMS = [CASE1, CASE2, CASE3_USER, CASE3_TEXT]

const T0 = Date.now() - 10 * 60_000
const line = (e: GideonEvent) => JSON.stringify({ msg: "New Event", event: e }) + "\n"
const event = (id: string, more: Partial<GideonEvent>): GideonEvent =>
  ev({ DateTime: iso(T0), ID: id, SourceIp: B, User: "root", Command: "id", ...more })

export const LIVE_EVENTS: GideonEvent[] = [
  event("c1", { Command: CASE1, CommandOutput: CASE1, User: CASE1 }),
  event("c2", { User: CASE2, Password: CASE2, Command: CASE2 }),
  event("c3u", { Command: CASE3_USER }),
  event("c3t", { Command: CASE3_TEXT, CommandOutput: CASE3_TEXT }),
  event("v6", { Command: GLUED6, CommandOutput: `${IP6}%3Aeth0` }),
  ran(pub(1), { Command: `get ${CASE1}` }),
  dropped(pub(1), hash("a"), { Source: CASE3_USER }),
]

export const ROTATED_EVENTS: GideonEvent[] = [
  event("r1", { Command: CASE1, DateTime: iso(T0 - 120_000) }),
  event("r2", { User: CASE2, Command: CASE2, DateTime: iso(T0 - 110_000) }),
  event("r3", { Command: CASE3_TEXT, DateTime: iso(T0 - 100_000) }),
  event("r6", { Command: GLUED6, DateTime: iso(T0 - 90_000) }),
]

export function readable(text: string): string {
  return text
    .replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\uFF0E|\u3002|\u2024|\u00B7/g, ".")
    .toLowerCase()
}

export function leaksIn(text: string, needles = NEEDLES): string[] {
  const seen = readable(text)
  const raw = text.toLowerCase()
  return [
    ...needles.filter((n) => seen.includes(readable(n))),
    ...CODED_FORMS.filter((n) => raw.includes(n.toLowerCase()) || seen.includes(n.toLowerCase())),
  ]
}

async function liveOf(own: Own, event: GideonEvent) {
  const upstream = fakeLive(event)
  const stop = new AbortController()
  const reader = (await own.call("/api/live", { signal: stop.signal })).body!.getReader()
  let text = ""
  while (!text.includes("event: event")) text += new TextDecoder().decode((await reader.read()).value)
  stop.abort()
  upstream.stop()
  return text
}

/** Answers of the pages, the export, the live view and both shares, from the live log and the rotated file. */
export async function collectSurfaces(): Promise<Record<string, string>> {
  const root = path.join(process.cwd(), ".tmp")
  fs.mkdirSync(root, { recursive: true })
  const own = await setup({
    events: LIVE_EVENTS,
    root,
    env: {
      DASHBOARD_OWNER_IDENTIFIERS: "",
      DASHBOARD_OWNER_DEFAULTS: "false",
      GIDEON_LIVE_EVENTS_URL: "http://127.0.0.1:2113",
      GIDEON_LIVE_EVENTS_TOKEN: "example-token",
    },
  })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({
    version: 1, ips: [IP6, IP6B], maskOnlyIps: [pub(200)], hostnames: [HOST], usernames: [USER, SHORT],
  }))
  fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), `strings:\n  - ${JSON.stringify(EMAIL)}\n  - ${JSON.stringify(PHRASE)}\n`)
  fs.writeFileSync(path.join(own.dir, "gideon.log"), LIVE_EVENTS.map(line).join(""))
  fs.writeFileSync(path.join(own.dir, "gideon.log.1"), ROTATED_EVENTS.map(line).join(""))
  const out: Record<string, string> = {}
  const take = async (name: string, url: string) => {
    const res = await own.call(url)
    out[name] = await res.text()
  }
  await take("events", "/api/events?range=all&withStats=1")
  await take("stats", "/api/stats?range=all")
  await take("threads", `/api/threads/events?range=all&ip=${B}`)
  await take("overview-stats", "/api/stats?range=24h")
  const rule = {
    id: "r", name: "Commands", enabled: true, severity: "info",
    conditions: [{ field: "Command", op: "contains", value: "other" }],
    window: "1h", thresholdOp: "gte", threshold: 1, intervalSeconds: 60, cooldownMinutes: 1, channels: [],
  }
  out["test-rule"] = JSON.stringify((await own.post("/api/alerts/test-rule", rule)).body)
  out.live = await liveOf(own, LIVE_EVENTS[0])
  out["live-case3"] = await liveOf(own, LIVE_EVENTS[3])
  out["live-ipv6"] = await liveOf(own, LIVE_EVENTS[4])

  const { maskOut } = await import("@/lib/server/always-mask")
  for (const [i, value] of [CASE1, CASE2, CASE3_USER, CASE3_TEXT, GLUED6].entries()) {
    await own.post("/api/notebook", { op: "addItem", title: `Case ${i}`, item: { type: "command", value: maskOut(value) } })
  }
  await take("notebook", "/api/notebook")
  await take("export-json", "/api/notebook/export?format=json")
  await take("export-json-raw", "/api/notebook/export?format=json&raw=1")
  out.rotated = fs.readFileSync(path.join(own.dir, "gideon.log.1"), "utf8")
  // The rotated file itself is not an answer. Mask each of its event texts as a later reader would show them.
  out["rotated-masked"] = ROTATED_EVENTS.map((e) => JSON.stringify(maskOut(e))).join("\n")
  own.cleanup()

  const share = await withBoth({
    events: LIVE_EVENTS,
    lists: { ips: [IP6, IP6B], maskOnlyIps: [pub(200)], hostnames: [HOST], usernames: [USER, SHORT] },
    purge: `strings:\n  - ${JSON.stringify(EMAIL)}\n  - ${JSON.stringify(PHRASE)}\n`,
  })
  fs.writeFileSync(path.join(share.own.dir, "gideon.log.1"), ROTATED_EVENTS.map(line).join(""))
  const preview = await share.preview()
  out["otx-preview"] = JSON.stringify(preview)
  out["opencti-preview"] = JSON.stringify(preview)
  const confirmed = await share.to("both")
  out["share-result"] = JSON.stringify(confirmed)
  out["otx-received"] = share.otx.seen.map((r) => r.body).join("\n")
  out["opencti-received"] = share.seen.map((r) => r.body).join("\n")
  await share.close()
  return out
}
