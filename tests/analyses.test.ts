import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import type { GideonEvent } from "@/lib/types"

// The list of analyses, from the log to the API. Documentation IPs only.

const T = Date.now() - 30 * 60_000
const at = (s: number) => new Date(T + s * 1000).toISOString().replace(/\.\d+Z$/, "Z")
const HASH = "b".repeat(64)

/** `Summary` starts with the letter the tests know the event by. */
const LOG: Partial<GideonEvent>[] = [
  { DateTime: at(1), Msg: "Session analysis", Protocol: "SSH", ID: "s-1", SourceIp: "192.0.2.10", Analysis: { Status: "ok", Summary: "a: ran a script", Intent: "install", Risk: "high" } },
  { DateTime: at(2), Msg: "Session analysis", Protocol: "HTTP", ID: "s-2", SourceIp: "192.0.2.9", Analysis: { Status: "ok", Summary: "b: probe", Intent: "scan", Risk: "low" } },
  { DateTime: at(3), Msg: "Artifact analysis", Protocol: "", ID: "", Artifact: { SHA256: HASH }, Analysis: { Status: "ok", Summary: "c: dropper", Intent: "download", Risk: "medium" }, Static: { riskScore: 64 } },
  { DateTime: at(0), Msg: "Artifact captured", Protocol: "HTTP", ID: "r-1", SourceIp: "192.0.2.9", Artifact: { SHA256: HASH } },
  { DateTime: at(0), Msg: "Artifact captured", Protocol: "HTTP", ID: "r-2", SourceIp: "192.0.2.9", Artifact: { SHA256: "c".repeat(64) } },
  { DateTime: at(4), Msg: "Detonation analysis", Protocol: "", ID: "", Artifact: { SHA256: HASH }, Analysis: { Status: "unavailable", Summary: "d: analysis unavailable" } },
  // Not in the list: other annotations, a malformed analysis, and traffic claiming to have one.
  { DateTime: at(5), Msg: "IP enrichment", SourceIp: "192.0.2.10", Enrichment: { ASN: 64500 } },
  { DateTime: at(6), Msg: "Session analysis", ID: "s-3", Analysis: "not an object" },
  { DateTime: at(7), Msg: "", Protocol: "SSH", ID: "s-1", SourceIp: "192.0.2.10", Command: "id", Analysis: { Summary: "x" } },
]

let dir: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "analyses-"))
  await fs.writeFile(path.join(dir, "gideon.log"), LOG.map((e) => JSON.stringify({ msg: "New Event", event: e })).join("\n") + "\n")
  await fs.mkdir(path.join(dir, "services"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function analyses(query: string, env: Record<string, string> = {}) {
  vi.resetModules()
  const all = { GIDEON_LOG_FILE: path.join(dir, "gideon.log"), GIDEON_SERVICES_DIR: path.join(dir, "services"), GIDEON_DEMO: "false", DASHBOARD_DATA_DIR: dir, ...env }
  for (const [k, v] of Object.entries(all)) vi.stubEnv(k, v)
  const { GET } = await import("@/app/api/analyses/route")
  const res = await GET(new NextRequest(`http://localhost/api/analyses?range=all&${query}`))
  expect(res.status).toBe(200)
  const page = (await res.json()) as { total: number; items: GideonEvent[] }
  return page.items.map((e) => (e.Analysis as { Summary: string }).Summary[0]).join("")
}

describe("analyses API", () => {
  it("lists only valid analyses, newest first, and one kind on request", async () => {
    expect(await analyses("")).toBe("dcba")
    expect(await analyses("kind=session")).toBe("ba")
    expect(await analyses("kind=artifact")).toBe("c")
    expect(await analyses("kind=detonation")).toBe("d")
    expect(await analyses("kind=__proto__")).toBe("dcba")
  })

  it("sorts risk by level with unknown last, IPs before hashes, and ignores unknown columns", async () => {
    expect(await analyses("sort=risk&dir=desc")).toBe("acbd")
    expect(await analyses("sort=risk&dir=asc")).toBe("bcad")
    expect(await analyses("sort=score&dir=desc")).toMatch(/^c/)
    expect(await analyses("sort=score&dir=asc")).toMatch(/^c/)
    expect(await analyses("sort=source&dir=asc")).toMatch(/^ba/)
    expect(await analyses("sort=intent&dir=asc")).toBe("cabd")
    expect(await analyses("sort=size&dir=asc")).toBe("dcba") // an artifacts column
  })

  it("searches summary, intent and hash", async () => {
    expect(await analyses("q=SCRIPT")).toBe("a")
    expect(await analyses("q=download")).toBe("c")
    expect(await analyses(`q=${HASH.slice(0, 20)}`)).toBe("dc")
  })

  it("adds the known static scores to the captured files", async () => {
    await analyses("") // loads the log
    const { GET } = await import("@/app/api/artifacts/route")
    const page = await (await GET(new NextRequest("http://localhost/api/artifacts?range=all"))).json()
    expect(page.total).toBe(2)
    expect(page.scores).toEqual({ [HASH]: 64 })
  })

  it("asks Loki for analysis lines only", async () => {
    const queries: string[] = []
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      queries.push(new URL(u).searchParams.get("query") ?? "")
      return Response.json({ data: { result: [] } })
    }))
    await analyses("kind=session", { GIDEON_LOKI_URL: "http://127.0.0.1:3100" })
    await analyses("sort=risk", { GIDEON_LOKI_URL: "http://127.0.0.1:3100" })
    expect(queries[0]).toContain('|~ `"Msg":"(Session analysis)"`')
    expect(queries.at(-1)).toContain('|~ `"Msg":"(Session analysis|Artifact analysis|Detonation analysis)"`')
  })
})
