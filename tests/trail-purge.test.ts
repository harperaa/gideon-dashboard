import path from "node:path"
import { afterEach, expect, it } from "vitest"
import { buildMatcher, noIdentifiers, processLogs } from "@/lib/purge/core"
import type { GideonEvent } from "@/lib/types"
import { setup, type Own } from "./always-mask-fixture"
import { A, B, http, iso } from "./thread-events"
import { chain, toolCall, trail } from "./trail-events"

// Steps of the credential trail and of the tool chain have the address of the client, so a
// purge of the address takes them too.

let own: Own
afterEach(() => own.cleanup())

it("a purge of an address removes its steps, and leaves those of others", async () => {
  const start = Date.now() - 20 * 60_000
  const visit = (SourceIp: string): GideonEvent[] => {
    const at = (s: number) => ({ SourceIp, RemoteAddr: `${SourceIp}:40000`, DateTime: iso(start + s * 1000), ID: `${SourceIp}-${s}` })
    const request = http(at(0))
    const call = toolCall("open_ledger|map[topic:backup]", "Example text.", at(5))
    return [request, trail({ Step: "web_clue", Position: 1, Length: 4 }, request), chain({ Step: "shown" }, call), call]
  }
  own = await setup({ events: [...visit(A), ...visit(B)] })
  const steps = async () => {
    const { items } = await own.get<{ items: GideonEvent[] }>("/api/events?range=all")
    return items.filter((e) => e.Msg === "Credential trail" || e.Msg === "MCP tool chain").map((e) => e.SourceIp).sort()
  }
  expect(await steps()).toEqual([B, B, A, A].sort())
  await processLogs(path.join(own.dir, "events.log"), buildMatcher({ ...noIdentifiers(), ips: [A] }), "apply")
  expect(own.read("events.log")).not.toContain(A)
  expect(await steps()).toEqual([B, B])
})
