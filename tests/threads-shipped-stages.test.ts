// The Sessions view over the stages gideon's shipped rules log, from the log file on.
import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { furthestStage, stagesIn } from "@/lib/threads/stages"
import { parseThreadFilter } from "@/lib/threads/types"
import { ipOf, SHIPPED, shippedLog } from "./shipped-stage-events"

vi.mock("@/lib/server/geo", () => ({ loadGeo: async () => null }))

const dir = path.resolve(import.meta.dirname, "../.tmp", `shipped-stages-${process.pid}`)
const opts = { sort: { key: "score", dir: "desc" as const }, limit: 200 }
const filter = (q = "") => parseThreadFilter(new URLSearchParams(`range=all&${q}`))
let threads: typeof import("@/lib/server/threads")

beforeAll(async () => {
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, "gideon.log"), shippedLog(Date.now() - 86400_000))
  vi.stubEnv("GIDEON_LOG_FILE", path.join(dir, "gideon.log"))
  vi.stubEnv("GIDEON_DEMO", "false")
  vi.stubEnv("GIDEON_SERVICES_DIR", path.join(dir, "services"))
  vi.stubEnv("DASHBOARD_DATA_DIR", dir)
  vi.resetModules()
  threads = await import("@/lib/server/threads")
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

const ipsWith = async (q: string) => (await threads.listSessions(filter(q), opts)).items.map((s) => s.ip).sort()
const ipsWhere = (test: (s: (typeof SHIPPED)[number]) => boolean) => SHIPPED.flatMap((s, i) => (test(s) ? [ipOf(i)] : [])).sort()

describe("stages from gideon's shipped rules", () => {
  it.each(SHIPPED.map((s, i) => [s.name, s, ipOf(i)] as const))("%s", async (_, expected, ip) => {
    const { items } = await threads.listSessions(filter(`ip=${ip}`), opts)
    expect(items.map((s) => ({ stages: stagesIn(s.mask), furthest: furthestStage(s.mask), uploads: s.uploads, inferred: s.inferred }))).toEqual([
      { stages: expected.stages, furthest: expected.furthest, uploads: expected.uploads ?? 0, inferred: false },
    ])
    const [attacker] = (await threads.listAttackers(filter(`ip=${ip}`), opts)).items
    expect(furthestStage(attacker.mask)).toBe(expected.furthest)
  })

  it("finds every session with a file or download address, whatever stage was logged", async () => {
    expect(await ipsWith("upload=1")).toEqual(ipsWhere((s) => !!s.uploads))
    const wget = ipOf(SHIPPED.findIndex((s) => s.name.startsWith("SSH download")))
    const steps = await threads.threadSteps({ ...filter(), ip: wget }, { stage: "upload" }, { limit: 50 })
    expect(steps.items.map((s) => s.event.ArtifactURLs)).toEqual([["http://198.51.100.200/x.sh"]])
  })

  it("filters by the furthest stage", async () => {
    expect(await ipsWith("stage=download")).toEqual(ipsWhere((s) => ["download", "upload"].includes(s.furthest)))
  })
})
