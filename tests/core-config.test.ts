import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import YAML from "yaml"

let dir: string

beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "core-config-"))
})

afterAll(() => fs.rm(dir, { recursive: true, force: true }))

afterEach(() => vi.unstubAllEnvs())

async function load(env: Record<string, string | undefined>) {
  vi.resetModules()
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  return { config: await import("@/lib/server/config"), paths: await import("@/lib/server/paths") }
}

const CORE_WITH_EXTRAS = `core:
  logging:
    debug: false
    logsPath: ./logs
  tracings:
    rabbit-mq:
      enabled: false
      uri: ""
    other-sink:
      enabled: true
  prometheus:
    enabled: false
    path: /metrics
    port: ":2112"
  gideon-cloud:
    enabled: false
    uri: ""
    auth-token: ""
  mcp-deploy:
    enabled: false
extra-top-level: kept
`

describe("core config paths", () => {
  it("reads only gideon.yaml under GIDEON_DIR, even when another core file exists", async () => {
    const root = path.join(dir, "root")
    await fs.mkdir(path.join(root, "configurations"), { recursive: true })
    await fs.writeFile(path.join(root, "configurations", "legacy.yaml"), "core: {}\n")
    const { paths } = await load({ GIDEON_DIR: root, GIDEON_CORE_CONFIG: undefined })
    expect(paths.coreConfigPath()).toBe(path.join(root, "configurations", "gideon.yaml"))
  })

  it("honours GIDEON_CORE_CONFIG and reads only GIDEON_* names", async () => {
    const file = path.join(dir, "override.yaml")
    const { paths } = await load({ GIDEON_CORE_CONFIG: file, GIDEON_SERVICES_DIR: undefined })
    expect(paths.coreConfigPath()).toBe(file)
    expect(paths.gideonEnv("CORE_CONFIG")).toBe(file)
    expect(paths.gideonEnv("SERVICES_DIR")).toBeUndefined()
  })
})

describe("core config merge", () => {
  it("fills defaults and has no section the dashboard does not manage", async () => {
    const { config } = await load({})
    const merged = config.mergeCore(null)
    expect(Object.keys(merged)).toEqual(["core"])
    expect(Object.keys(merged.core).sort()).toEqual(["logging", "prometheus", "tracings"])
    expect(merged.core.prometheus.path).toBe("/metrics")
  })

  it("keeps unknown core sections, tracings and top-level keys", async () => {
    const { config } = await load({})
    const merged = config.mergeCore(YAML.parse(CORE_WITH_EXTRAS))
    expect(merged.core["gideon-cloud"]).toEqual({ enabled: false, uri: "", "auth-token": "" })
    expect(merged.core["mcp-deploy"]).toEqual({ enabled: false })
    expect((merged.core.tracings as Record<string, unknown>)["other-sink"]).toEqual({ enabled: true })
    expect(merged["extra-top-level"]).toBe("kept")
    expect(merged.core.logging.debugReportCaller).toBe(false) // default filled in
  })

  it("does not drop unknown keys from the file when the form saves", async () => {
    const file = path.join(dir, "gideon.yaml")
    await fs.writeFile(file, CORE_WITH_EXTRAS)
    const { config } = await load({ GIDEON_CORE_CONFIG: file })

    // A client that only knows the managed sections (as an older form would send).
    const { config: current } = await config.readCore()
    const formOnly = {
      core: {
        logging: { ...current.core.logging, debug: true },
        tracings: { "rabbit-mq": current.core.tracings["rabbit-mq"] },
        prometheus: { ...current.core.prometheus, enabled: true },
      },
    }
    await config.writeCore({ config: formOnly })

    const saved = YAML.parse(await fs.readFile(file, "utf8"))
    expect(saved.core.logging.debug).toBe(true)
    expect(saved.core.prometheus.enabled).toBe(true)
    expect(saved.core["gideon-cloud"]).toEqual({ enabled: false, uri: "", "auth-token": "" })
    expect(saved.core["mcp-deploy"]).toEqual({ enabled: false })
    expect(saved.core.tracings["other-sink"]).toEqual({ enabled: true })
    expect(saved["extra-top-level"]).toBe("kept")
  })

  it("keeps unknown keys inside a managed section, but not a setting cleared in the form", async () => {
    const { config } = await load({})
    const disk = {
      core: {
        logging: { debug: false, format: "json" },
        analyst: { enabled: true, model: "example", future: 1, chat: { enabled: true, requestsPerMinute: 5, extra: "x" } },
        detonation: { enabled: false, auto: { mimeTypes: ["text/x-shellscript"] } },
      },
    }
    const merged = config.mergeCore({ core: { analyst: { enabled: true, chat: { enabled: false } }, detonation: { enabled: true } } }, disk)
    expect(merged.core.analyst).toEqual({ enabled: true, future: 1, chat: { enabled: false, extra: "x" } })
    // A subsection that was not submitted at all is not a cleared one.
    expect(merged.core.detonation).toEqual({ enabled: true, auto: { mimeTypes: ["text/x-shellscript"] } })
    expect(merged.core.logging).toMatchObject({ format: "json" })
    expect(config.mergeCore({ core: null }, disk).core.analyst).toEqual(disk.core.analyst)
  })

  it("refuses to save what gideon would reject, and leaves the file alone", async () => {
    const file = path.join(dir, "invalid.yaml")
    await fs.writeFile(file, CORE_WITH_EXTRAS)
    const { config } = await load({ GIDEON_CORE_CONFIG: file })
    const core = { artifacts: { enabled: true, queueSize: 10_001 } }
    await expect(config.writeCore({ config: { core } as never })).rejects.toThrow(/core\.artifacts\.queueSize.*10000/)
    await expect(config.writeCore({ raw: YAML.stringify({ core }) })).rejects.toThrow(/core\.artifacts\.queueSize/)
    expect(await fs.readFile(file, "utf8")).toBe(CORE_WITH_EXTRAS)
  })

  it("round-trips the full config returned by readCore unchanged", async () => {
    const file = path.join(dir, "roundtrip.yaml")
    await fs.writeFile(file, CORE_WITH_EXTRAS)
    const { config } = await load({ GIDEON_CORE_CONFIG: file })
    const before = (await config.readCore()).config
    await config.writeCore({ config: before })
    expect((await config.readCore()).config).toEqual(before)
  })
})
