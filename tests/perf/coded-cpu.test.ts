// How much processor time a page of events takes whose texts have many coded characters: all of
// them in one way or another, encoded twice, or only some, as in a URL (vitest project "perf",
// run by `pnpm test`).
import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { setup, type Own } from "../always-mask-fixture"
import { pub } from "../otx-util"
import { ev, iso } from "../thread-events"
import { cpu, median } from "./timed"

const ROWS = 50
const LENGTH = 8000
const LISTS = { version: 1, ips: ["192.0.2.10", "198.51.100.0/24", "2001:db8::10", "2001:db8:5::/48"], hostnames: ["host.example.com", "nasbox"], usernames: ["caseyops", "casey"] }
/** For a machine that is busy or slow: a fast one takes less than a quarter of it. */
const MOST = 1500

let seed = 0
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}
const pick = <T>(all: readonly T[]) => all[Math.floor(random() * all.length)]
type Code = (c: string) => string
const hex = (c: string) => c.charCodeAt(0).toString(16).padStart(2, "0")
const percent: Code = (c) => `%${hex(c)}`
const slashed: Code = (c) => `\\x${hex(c)}`
const html: Code = (c) => `&#x${hex(c)};`
const CODES: Code[] = [percent, slashed, html, (c) => `\\u00${hex(c)}`, (c) => `&#${c.charCodeAt(0)};`]
/** Listed values, others, and what stands around them. */
const WORDS = ["curl ", "http://", "a.example.net/", "192.0.2.10", "198.18.4.7", "2001:db8::10", "casey", " -o /tmp/x; ", "chmod +x ", "id=7&q=", "nasbox", "\n"]
function textWith(code: Code): string {
  let out = ""
  while (out.length < LENGTH) out += [...pick(WORDS)].map(code).join("")
  return out.slice(0, LENGTH)
}

let own: Own
beforeEach(async () => {
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
})
afterEach(() => own.cleanup())

it.each<[string, Code]>([
  ["all as %31", percent],
  ["all as \\x31", slashed],
  ["all as &#x31;", html],
  ["each in another way", (c) => pick(CODES)(c)],
  ["every third one", (c) => (random() < 1 / 3 ? pick(CODES)(c) : c)],
  ["encoded twice", (c) => [...percent(c)].map(percent).join("")],
  ["only the signs, as in a URL", (c) => (/[a-z0-9.]/i.test(c) ? c : percent(c))],
])("a page of 50 events with 8,000 characters each, coded: %s", async (name, code) => {
  seed = 7
  const at = Date.now() - 60_000
  const events = Array.from({ length: ROWS }, (_, i) => ev({ DateTime: iso(at - i * 1000), ID: `s-${i}`, SourceIp: pub(i + 1), Command: `${textWith(code)} ${i}` }))
  fs.writeFileSync(path.join(own.dir, "events.log"), events.map((e) => `${JSON.stringify({ msg: "New Event", event: e })}\n`).join(""))
  const load = () => cpu(async () => expect((await own.get<{ items: unknown[] }>("/api/events?range=1h")).items).toHaveLength(ROWS))
  const first = await load()
  const all: number[] = []
  for (let i = 0; i < 3; i++) all.push(await load())
  console.log(`coded, ${name}: ${median(all).toFixed(0)} ms for a page, ${first.toFixed(0)} ms the first time`)
  expect(median(all)).toBeLessThan(MOST)
}, 120_000)
