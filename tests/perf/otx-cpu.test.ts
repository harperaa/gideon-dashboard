// How much processor time the OTX counts add to a page of events, with a full cache and with
// texts for which the masking needs the longest (vitest project "perf", run by `pnpm test`).
import fs from "node:fs"
import { afterEach, expect, it } from "vitest"
import { pause, pub, withOtx, type WithOtx } from "../otx-util"
import { ev, iso } from "../thread-events"
import { cpu } from "./timed"

const ROWS = 50
const LENGTH = 8000
const fill = (part: string) => part.repeat(Math.ceil(LENGTH / part.length)).slice(0, LENGTH)
const PAGES: [string, string][] = [
  ["an ordinary page", "Linux web 6.1.0 x86_64 GNU/Linux\nuid=0(root) gid=0(root)\n"],
  ["short IPv6, a control character, IPv4", fill("1::2\x01192.0.2.1 ")],
  ["many short IPv4 with control characters", fill("1.2.3.4\x01")],
  ["hidden characters in the last IPv6 group", fill("2001:db8::1\u200b2\u31643 ")],
  ["hex numbers with Hangul fillers", fill("0xcb007107\u3164")],
]
/** As long as somebody's real one, and nothing on it is in the texts. */
const LIST = {
  ips: Array.from({ length: 12 }, (_, i) => `198.18.${i}.7`).concat("198.19.0.0/24", "2001:db8:aaaa::/48"),
  maskOnlyIps: [pub(200), "2001:db8:bbbb::1"],
  hostnames: ["lab.example.net", "node7.example.org", "vpn.example.net"],
  usernames: ["caseyops", "sam-admin", "build_agent"],
}
const PURGE = `ips:\n  - 203.0.113.190\nstrings:\n${Array.from({ length: 10 }, (_, i) => `  - "example-secret-${i}-value"\n`).join("")}`
const NAMES = Array.from({ length: 10 }, (_, i) => `SSH brute force and miner campaign, part ${i}`)

let on: WithOtx
afterEach(() => on.close())

it.each(PAGES)("adds little to %s", async (name, text) => {
  const at = Date.now() - 60_000
  const events = Array.from({ length: ROWS }, (_, i) => ev({ DateTime: iso(at - i * 1000), ID: `s-${i}`, SourceIp: pub(i + 1), Command: "uname -a; id", CommandOutput: text }))
  on = await withOtx({ events, lists: LIST, purge: PURGE })
  const entry = { at: Date.now(), count: 3, names: NAMES, falsePositive: false, whitelisted: false, flagsKnown: true }
  const ips = [...events.map((e) => e.SourceIp), ...Array.from({ length: 10_000 - ROWS }, (_, i) => `2001:db8:5::${(i + 1).toString(16)}`)]
  fs.writeFileSync(on.file("otx-counts.json"), JSON.stringify({ version: 1, ips: Object.fromEntries(ips.map((ip) => [ip, entry])) }))
  Reflect.deleteProperty(globalThis, "__otxCounts")
  const load = async (isOn: boolean) => {
    const [from, to] = [on.file("otx.key"), on.file("otx.key.off")]
    if (isOn && fs.existsSync(to)) fs.renameSync(to, from)
    if (!isOn && fs.existsSync(from)) fs.renameSync(from, to)
    let otx: object | undefined
    const ms = await cpu(async () => void ({ otx } = await on.own.get<{ otx?: object }>("/api/events?range=all&withStats=1")))
    expect(Object.keys(otx ?? {})).toHaveLength(isOn ? ROWS : 0)
    return ms
  }
  await load(false)
  await load(false)
  const plain = await load(false)
  const first = await load(true) // reads the cache, and compares all of it with the list
  const off: number[] = []
  const withCounts: number[] = []
  await pause(5000) // the rest of the cache is compared in the background
  // A page of some seconds takes 10 % more or less each time, for what else the machine does. So the least of each counts, and they take turns at going first.
  for (let i = 0; i < 5; i++) for (const isOn of i % 2 ? [true, false] : [false, true]) (isOn ? withCounts : off).push(await load(isOn))
  const [without, withIt] = [Math.min(...off), Math.min(...withCounts)]
  const added = withIt - without
  console.log(`${name}: ${without.toFixed(0)} ms without OTX, ${withIt.toFixed(0)} ms with it (${added.toFixed(0)} ms more); the first time ${(first - plain).toFixed(0)} ms more`)
  expect(on.otx.seen).toEqual([])
  expect(added).toBeLessThan(Math.max(50, 0.1 * without))
  // It also reads a file of 10,000 addresses, so this is more than for the pages after it.
  expect(first - plain).toBeLessThan(Math.max(500, 0.5 * without))
}, 240_000)
