// @vitest-environment jsdom
import { useState } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { DecoyPackDialog } from "@/components/decoy-pack-dialog"
import { PageHeader } from "@/components/page-header"
import { ServiceForm } from "@/components/service-editor/service-form"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DECOYS, decoyList } from "@/lib/decoys"
import type { ServiceConfig, ServiceFile } from "@/lib/types"
import { addressError, goRegexError, intError, ipv4Error, passivePortsError, serviceIssues } from "@/lib/validate"
import { serviceToYaml } from "@/lib/yaml"

// The service form's FTP and rule fields, its value checks, and the decoy dialog.

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/services",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function edit(initial: ServiceConfig) {
  let current = initial
  function Harness() {
    const [config, setConfig] = useState(initial)
    return (
      <ServiceForm
        config={config}
        onChange={(c) => {
          current = c
          setConfig(c)
        }}
      />
    )
  }
  render(<Harness />)
  return () => YAML.parse(serviceToYaml(current)) as ServiceConfig
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe("FTP form", () => {
  it("keeps the file tree and unknown keys", () => {
    const base = DECOYS.get("ftp-2121.yaml")!.config
    const saved = edit({ ...base, futureKey: "kept", ftp: { ...base.ftp, futureLimit: 7 } })
    type(/ftp\.userRegex/, "^backup$")
    type(/ftp\.passivePorts/, "50100-50119")
    type(/ftp\.passiveAddress/, "192.0.2.10")
    type(/ftp\.maxSessionsPerIp/, "3")
    type(/ftp\.maxDownloadBytes/, "1024")
    fireEvent.click(screen.getByRole("switch", { name: /ftp\.anonymous/ }))
    expect(saved()).toEqual({
      ...base,
      futureKey: "kept",
      ftp: {
        files: base.ftp!.files,
        futureLimit: 7,
        userRegex: "^backup$",
        passivePorts: "50100-50119",
        passiveAddress: "192.0.2.10",
        maxSessionsPerIp: 3,
        maxDownloadBytes: 1024,
      },
    })
  })

  it("drops a cleared field and shows errors", () => {
    const saved = edit({ protocol: "ftp", address: ":21", ftp: { anonymous: true, passivePorts: "50000-50019" } })
    type(/ftp\.passivePorts/, "80-90")
    expect(screen.getByText("Must be an ascending range within 1024-65535")).toBeTruthy()
    type(/ftp\.passivePorts/, "")
    expect(saved().ftp).toEqual({ anonymous: true })
  })

  it("refuses passive ports that include the service's own port", () => {
    edit({ protocol: "ftp", address: ":50005", ftp: { anonymous: true, passivePorts: "50000-50019" } })
    const message = "Must not include the service's own port 50005"
    expect(screen.getByText(message)).toBeTruthy()
    type(/^Listen address/, ":2121")
    expect(screen.queryByText(message)).toBeNull()

    const issues = (address: string, passivePorts?: string, protocol = "ftp") => serviceIssues({ protocol, address, ftp: { anonymous: true, passivePorts } })
    for (const [address, ports] of [[":50000", "50000-50019"], ["0.0.0.0:50019", "50000 - 50019"], ["[::1]:2121", "2121"]]) {
      expect([address, issues(address, ports)]).toEqual([address, [expect.stringMatching(/^ftp\.passivePorts: /)]])
    }
    for (const [address, ports] of [[":49999", "50000-50019"], [":50020", "50000-50019"], [":2121", undefined]] as const) {
      expect([address, issues(address, ports)]).toEqual([address, []])
    }
    expect(issues(":50005", "50000-50019", "tcp")).toEqual([])
  })
})

describe("phone width", () => {
  // jsdom has no layout, so this checks the classes that let long content shrink or wrap.
  it("lets the rule list shrink to its card", () => {
    edit({ protocol: "ftp", address: ":2121", ftp: { anonymous: true }, commands: [{ regex: "^RETR /(backups|config)/", severity: "high" }] })
    const trigger = screen.getByRole("button", { name: /RETR/ })
    expect(trigger.parentElement!.classList).toContain("min-w-0")
    const list = trigger.closest("[data-slot=accordion]")!.parentElement!
    expect(list.classList).toContain("grid-cols-1")
    expect(list.closest("[data-slot=card-content]")!.classList).toContain("grid-cols-1")
  })

  it("wraps header controls that don't fit", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    render(
      <TooltipProvider>
        <SidebarProvider>
          <PageHeader title="ftp-2121.yaml">
            <button>Save</button>
          </PageHeader>
        </SidebarProvider>
      </TooltipProvider>,
    )
    const controls = screen.getByRole("button", { name: "Save" }).parentElement!
    expect(controls.classList).toContain("flex-wrap")
    expect(controls.parentElement!.classList).toContain("flex-wrap")
  })
})

describe("rules and plugins", () => {
  it("shows the maze's own settings and the global rate limit", () => {
    edit(DECOYS.get("http-maze-8888.yaml")!.config)
    expect((screen.getByLabelText(/serverName/) as HTMLInputElement).value).toBe("files.internal.example.com")
    cleanup()
    const saved = edit({ protocol: "ssh", address: ":22", commands: [{ regex: "^(.+)$", plugin: "LLMHoneypot" }], plugin: { llmProvider: "openai", llmModel: "m" } })
    fireEvent.click(screen.getByRole("switch", { name: /globalRateLimitEnabled/ }))
    type(/globalRateLimitRequests/, "100")
    type(/globalRateLimitWindowSeconds/, "60")
    expect(saved().plugin).toEqual({ llmProvider: "openai", llmModel: "m", globalRateLimitEnabled: true, globalRateLimitRequests: 100, globalRateLimitWindowSeconds: 60 })
  })
})

describe("value checks", () => {
  it("accepts Go syntax the browser's parser lacks", () => {
    for (const ok of ["(?i)^/admin$", "(?s)^.{16}$", "(?P<user>\\w+)", "(?i:a)b", "[[:alpha:]_]+", "[]a]", "\\Q(?=\\E", "[(?=]", "\\x{10FFFF}", undefined]) {
      expect([ok, goRegexError(ok)]).toEqual([ok, null])
    }
  })
  it("refuses what Go cannot compile", () => {
    for (const bad of ["^(a", "[a", "a(?=b)", "(?<!a)b", "(a)\\1", "a{1001}", "\\Z", "a**"]) expect([bad, goRegexError(bad)]).not.toEqual([bad, null])
  })
  it("checks ports, addresses and numbers", () => {
    for (const ok of [":80", "127.0.0.1:65535", "[::1]:22"]) expect(addressError(ok)).toBeNull()
    for (const bad of ["", "80", ":0", ":65536", "::1:22"]) expect(addressError(bad)).not.toBeNull()
    for (const ok of [undefined, "50000", "50000-50019", "1024-2023"]) expect(passivePortsError(ok)).toBeNull()
    for (const bad of ["x", "1023-1030", "2000-1999", "1024-2024", "65000-65536"]) expect(passivePortsError(bad)).not.toBeNull()
    expect(ipv4Error("192.0.2.10")).toBeNull()
    for (const bad of ["192.0.2", "192.0.2.256", "2001:db8::1", "192.0.2.1.", "host"]) expect(ipv4Error(bad)).not.toBeNull()
    for (const bad of [-1, 1.5, NaN, "5"]) expect(intError(bad)).not.toBeNull()
  })
  it("lists every problem of a service", () => {
    const issues = serviceIssues({
      protocol: "ftp",
      address: ":99999",
      commands: [{ handler: "x" }, { regex: "a", severity: "critical", plugin: "MazeHoneypot" }, { regex: "a", plugin: "LLMHoneypot" }],
      plugin: { globalRateLimitEnabled: true, globalRateLimitRequests: 0 },
      ftp: { maxSessions: -1 },
    })
    expect(issues.map((x) => x.split(":")[0])).toEqual([
      "address",
      "passwordRegex",
      "ftp.maxSessions",
      "commands #1 regex",
      "commands #2 severity",
      "commands #2 plugin",
      "plugin.globalRateLimitRequests",
      "plugin.globalRateLimitWindowSeconds",
    ])
  })
})

describe("decoy dialog", () => {
  const services: ServiceFile[] = [
    { file: "tcp-3306.yaml", enabled: true, config: { protocol: "tcp", address: ":3306" } },
    { file: "cache.yaml", enabled: true, config: { protocol: "tcp", address: ":6379" } },
  ]

  it("shows conflicts first and sends an existing file only once it is ticked", async () => {
    const posts: unknown[] = []
    vi.stubGlobal("fetch", async (_: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push(JSON.parse(String(init.body)))
      return Response.json(init?.method === "POST" ? { written: [] } : { decoys: decoyList() })
    })
    const onClose = vi.fn()
    render(<DecoyPackDialog open services={services} onDone={() => {}} onClose={onClose} />)
    fireEvent.click(await screen.findByRole("button", { name: /^database/ }))
    await screen.findByText("tcp-6379-redis.yaml")
    fireEvent.click(screen.getByRole("button", { name: "Next" }))

    expect(within(screen.getByRole("alert")).getByText("Port 6379: tcp-6379-redis.yaml and cache.yaml")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Write 4 service(s)" })).toBeTruthy()
    expect(posts).toEqual([])
    fireEvent.click(screen.getByRole("checkbox", { name: "Overwrite tcp-3306.yaml" }))
    fireEvent.click(screen.getByRole("button", { name: "Write 5 service(s)" }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(posts).toEqual([{ files: expect.arrayContaining(["tcp-3306.yaml", "tcp-6379-redis.yaml"]), overwrite: ["tcp-3306.yaml"] }])
  })
})
