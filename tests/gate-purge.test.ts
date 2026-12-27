import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { gateOf } from "@/lib/gate"
import { buildMatcher, noIdentifiers, processLogs } from "@/lib/purge/core"
import type { GideonEvent } from "@/lib/types"
import { setup, type Own } from "./always-mask-fixture"
import { gate, strongVisit } from "./gate-events"
import { A, B, C, iso, MIN } from "./thread-events"

// The steps of the reasoning gate are indexed on their own, so a purge has to reach them there too.

const START = Date.now() - 60 * MIN
const root = path.join(process.cwd(), ".tmp")
const mine = strongVisit(START, { SourceIp: A }, "mine")
const other = strongVisit(START, { SourceIp: B }, "other")
// Steps without a request or session: of a purged address with one, and of one with nothing else.
const lost = gate({ Step: "shown" }, { SourceIp: A, ID: "lost", DateTime: iso(START + 300 * MIN) })
const alone = gate({ Step: "shown" }, { SourceIp: C, ID: "alone", DateTime: iso(START) })

let own: Own
afterEach(() => own.cleanup())

describe("a purge of an address", () => {
  it("takes its steps out of the index and every view, and leaves those of others", async () => {
    fs.mkdirSync(root, { recursive: true })
    own = await setup({ root, events: [...mine.gates, ...mine.requests, ...other.gates, ...other.requests, lost, alone] })
    const { loadThreads } = await import("@/lib/server/threads")
    const indexed = async () => [...(await loadThreads()).idx.gates].map(([ip, steps]) => [ip, steps.length]).sort()
    const strong = async () => (await own.get<{ items: { ip: string }[] }>("/api/threads?range=all&view=sessions&gate=1")).items.map((s) => s.ip).sort()
    const thread = async (ip: string) => (await own.get<{ items: { event: GideonEvent }[] }>(`/api/threads/events?range=all&ip=${ip}`)).items?.filter((s) => gateOf(s.event)).length ?? 0
    const count = async () => (await own.get<{ gate: number }>("/api/threads/automation?range=all")).gate
    const events = async () => (await own.get<{ items: GideonEvent[] }>("/api/events?range=all&q=Reasoning%20gate")).items.map((e) => e.SourceIp)

    expect(await indexed()).toEqual([[A, 4], [B, 3], [C, 1]].sort())
    expect([await strong(), await thread(A), await thread(B), await count(), (await events()).length]).toEqual([[A, B].sort(), 4, 3, 2, 8])

    await processLogs(path.join(own.dir, "events.log"), buildMatcher({ ...noIdentifiers(), ips: [A, C] }), "apply")
    expect(own.read("events.log")).not.toContain(A)

    expect(await indexed()).toEqual([[B, 3]])
    expect([await strong(), await thread(A), await thread(B), await count(), await events()]).toEqual([[B], 0, 3, 1, [B, B, B]])
  })
})
