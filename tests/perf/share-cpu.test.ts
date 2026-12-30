// How long the Share page and its routes take with a long record and a long log, and for how long
// nothing else can run meanwhile (vitest project "perf", run by `pnpm test`).
import fs from "node:fs"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { afterEach, expect, it, vi } from "vitest"
import type { Share } from "@/lib/server/share/ledger"
import type { SharedList } from "@/lib/share"
import { pub } from "../otx-util"
import { dropped, ran, withShare, type WithShare } from "../share-util"

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

let on: WithShare
afterEach(() => on.close())

const FILES = 600
const SOURCES = 100
const sha = (n: number) => n.toString(16).padStart(64, "0")
const v6 = (n: number) => `2001:db8:7::${(n + 1).toString(16)}`

/** The time that `work` takes, and the longest in which nothing else could run. */
async function timed<T>(work: () => Promise<T>) {
  const delay = monitorEventLoopDelay({ resolution: 5 })
  await new Promise((r) => setTimeout(r, 20))
  delay.enable()
  await new Promise((r) => setTimeout(r, 20))
  const started = performance.now()
  const result = await work()
  const ms = performance.now() - started
  await new Promise((r) => setTimeout(r, 20))
  delay.disable()
  return { result, ms, blocked: delay.max / 1e6 - 5 }
}

it.each([["the same 100", 0], ["100 others each", SOURCES]])("the list of 600 files, from %s IPv6 addresses", async (name, step) => {
  on = await withShare({ events: [ran(pub(1))] })
  const shares = Array.from({ length: FILES / 100 }, (_, s): Share => ({
    id: `share-${s}`, service: "otx", pulse: s.toString(16).padStart(24, "a"), name: "Hostile activity indicators", public: false, tlp: "amber", at: Date.now(), state: "shared", purged: 0, pending: [],
    items: Array.from({ length: 100 }, (_, n) => ({ n, type: "sha256", value: sha(s * 100 + n + 1), ref: s * 100 + n + 1, state: "shared", from: Array.from({ length: SOURCES }, (_, i) => v6((s * 100 + n) * step + i)) })),
  }))
  fs.writeFileSync(on.file("shared.json"), JSON.stringify({ version: 1, shares }))
  const load = () => timed(async () => (await on.own.get<SharedList>("/api/share")).pulses.flatMap((p) => p.items))
  await on.own.get("/api/purge") // so that no module is loaded in what is measured
  const first = await load()
  const again = await load()
  // A change of the list is noticed, and costs as much as the first time.
  on.saveLists({ ips: [v6(1)] })
  const changed = await load()
  console.log(`600 files from ${name}: ${first.ms.toFixed(0)} ms the first time, at most ${first.blocked.toFixed(0)} ms in one go; ${again.ms.toFixed(0)} ms after that; ${changed.ms.toFixed(0)} ms after a change of the list`)
  expect(first.result).toHaveLength(FILES)
  expect(first.result.some((i) => i.listed)).toBe(false)
  expect(again.result).toEqual(first.result)
  expect(changed.result.filter((i) => i.listed)).toHaveLength(step ? 1 : FILES)
  expect(again.ms).toBeLessThan(200)
  expect(first.blocked).toBeLessThan(200)
}, 120_000)

it("the preview of 2,000 addresses and 500 files", async () => {
  const ips = Array.from({ length: 2000 }, (_, i) => v6(i))
  const events = [...ips.map((ip) => ran(ip)), ...Array.from({ length: 500 }, (_, i) => dropped(ips[i], sha(i + 1)))]
  on = await withShare({ events, clear: ips })
  const first = await timed(on.preview)
  const again = await timed(on.preview)
  console.log(`the preview: ${first.ms.toFixed(0)} ms the first time, at most ${first.blocked.toFixed(0)} ms in one go; then ${again.ms.toFixed(0)} ms and ${again.blocked.toFixed(0)} ms`)
  expect(first.result).toMatchObject({ problems: [], more: 2000 })
  expect(first.result.rows).toHaveLength(500)
  expect(on.otx.seen).toEqual([])
  expect(first.blocked).toBeLessThan(200)
}, 120_000)
