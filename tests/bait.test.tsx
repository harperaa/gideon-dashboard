// @vitest-environment jsdom
import fs from "node:fs/promises"
import path from "node:path"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useState } from "react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import YAML from "yaml"
import { BaitBadge } from "@/components/bait-badge"
import { BaitCatalogue } from "@/components/decoys/bait-catalogue"
import { BaitContext } from "@/components/decoys/bait-select"
import { FtpEntryFields } from "@/components/decoys/ftp-entry"
import { HttpResponsesEditor, responseUpdate, type ResponseDraft } from "@/components/decoys/http-responses-editor"
import { CommandFields } from "@/components/service-editor/commands-editor"
import { BAIT_TEMPLATES } from "@/lib/bait"
import { baitTemplateOf, type BaitState } from "@/lib/bait/types"
import type { FtpFile } from "@/lib/decoys/content"
import { eventMatcher, parseFilter } from "@/lib/filters"
import { computeStats } from "@/lib/server/stats"
import type { Command, ServiceConfig } from "@/lib/types"
import { ATTR_BREAK, BINARY, BINARY_SHOWN, PAYLOADS, SCRIPT, assertNoLiveMarkup, evilEvent } from "./payloads"

// Bait templates: the catalogue, `bait:` in services, core.bait, and Metadata.bait_template.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

const SEED = "EXAMPLE-SEED"
const FTP = `# keep: top
protocol: ftp
address: ":2121"
futureKey: kept
plugin:
  openAISecretKey: synthetic-literal-key
ftp:
  anonymous: true # keep: inline
  files:
    # keep: entry
    - path: /.env
      content: hello
      owner: kept
    - path: /big.sql
      size: 16
`
const HTTP = `protocol: http
address: ":8080"
commands:
  # keep: rule
  - regex: ^/.env$
    handler: A=1
    statusCode: 200 # keep: status
    futureKey: kept
  - regex: ^/ai$
    plugin: LLMHoneypot
fallbackCommand:
  handler: nope
`

let dir: string
let services: string
let core: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "bait-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
beforeEach(async () => {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  services = path.join(d, "services")
  core = path.join(d, "gideon.yaml")
  await fs.mkdir(services)
  await fs.mkdir(path.join(d, "bait"))
  await Promise.all([
    fs.writeFile(path.join(services, "ftp.yaml"), FTP),
    fs.writeFile(path.join(services, "http.yaml"), HTTP),
    fs.writeFile(core, `core:\n  bait:\n    seed: ${SEED} # keep\n    templatesDirectory: ${path.join(d, "bait")}\n`),
    fs.writeFile(path.join(d, "bait", "own-notes.tmpl"), "PRIVATE-CONTENT"),
    ...["env.tmpl", "Bad Name.tmpl", "readme.md"].map((f) => fs.writeFile(path.join(d, "bait", f), "x")),
    fs.mkdir(path.join(d, "bait", "folder.tmpl")),
  ])
  vi.resetModules()
  vi.stubEnv("GIDEON_SERVICES_DIR", services)
  vi.stubEnv("GIDEON_CORE_CONFIG", core)
  vi.stubEnv("DASHBOARD_DATA_DIR", d)
  vi.stubEnv("GIDEON_ENV_FILE", undefined)
  vi.stubEnv("GIDEON_BAIT_TEMPLATES_DIRECTORY", undefined)
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const read = (file: string) => fs.readFile(path.join(services, file), "utf8")
const request = (body: unknown) =>
  new Request("http://localhost/api", {
    method: "PUT",
    headers: { origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as never
async function putContent(file: string, body: unknown) {
  const { PUT } = await import("@/app/api/config/services/[file]/content/route")
  const res = await PUT(request(body), { params: Promise.resolve({ file }) })
  return { status: res.status, text: await res.text() }
}
async function getBait() {
  const { GET } = await import("@/app/api/config/bait/route")
  const text = await (await GET()).text()
  return { text, state: JSON.parse(text) as BaitState }
}
const files = (): FtpFile[] => YAML.parse(FTP).ftp.files

describe("built-in templates", () => {
  it("are gideon's 19 in five categories, without the vendoring header", () => {
    expect(BAIT_TEMPLATES.size).toBe(19)
    const categories = [...new Set([...BAIT_TEMPLATES.values()].map((x) => x.category))]
    expect(categories).toEqual(["credentials-config", "databases", "documents", "source-devops", "logs-backups"])
    for (const x of BAIT_TEMPLATES.values()) {
      expect(x.source.length, x.name).toBeGreaterThan(20)
      expect(x.source, x.name).not.toMatch(/^# (Source|Commit):/)
      expect(x.file && x.description, x.name).toBeTruthy()
    }
  })
})

describe("GET /api/config/bait", () => {
  it("lists the operator's templates by name only and never returns the seed", async () => {
    const { text, state } = await getBait()
    expect(state).toMatchObject({ operator: ["own-notes"], directory: "ok", seed: true })
    expect(state.templates).toHaveLength(19)
    expect(text).not.toContain(SEED)
    expect(text).not.toContain("PRIVATE-CONTENT")
    expect(text).not.toContain(dir)
  })

  it("tells a missing directory, none, and one only gideon's env file knows apart", async () => {
    await fs.writeFile(core, "core:\n  bait:\n    templatesDirectory: ./nowhere\n")
    expect((await getBait()).state).toMatchObject({ operator: [], directory: "unreadable", seed: null })
    await fs.writeFile(core, "core: {}\n")
    expect((await getBait()).state.directory).toBe("none")
    const env = path.join(services, "..", ".env")
    await fs.writeFile(env, "GIDEON_BAIT_TEMPLATES_DIRECTORY=/data/bait\n")
    vi.resetModules()
    vi.stubEnv("GIDEON_ENV_FILE", env)
    const { text, state } = await getBait()
    expect(state).toMatchObject({ operator: [], directory: "env", seed: false })
    expect(text).not.toContain("/data/bait")
  })
})

it("hides core.bait.seed from the core config and keeps it when saving", async () => {
  const { GET, PUT } = await import("@/app/api/config/core/route")
  const text = await (await GET()).text()
  expect(text).not.toContain(SEED)
  const config = JSON.parse(text).config
  config.core.logging = { debug: true }
  const res = await PUT(request({ config }))
  expect(res.status).toBe(200)
  expect(await res.text()).not.toContain(SEED)
  expect(YAML.parse(await fs.readFile(core, "utf8")).core).toMatchObject({ bait: { seed: SEED }, logging: { debug: true } })
})

describe("saving bait on the Decoy Content page", () => {
  it("puts a template in an FTP entry and takes it out again, keeping everything else", async () => {
    const [a, b] = files()
    const next = [{ path: a.path, owner: "kept", bait: "env" }, { path: b.path, bait: "own-notes" }]
    const res = await putContent("ftp.yaml", { files: next, base: [a, b] })
    expect(res.status).toBe(200)
    expect(res.text).not.toContain("synthetic-literal-key")
    const text = await read("ftp.yaml")
    const was = YAML.parse(FTP)
    expect(YAML.parse(text)).toEqual({ ...was, ftp: { ...was.ftp, files: next } })
    expect(text.match(/# keep: .*/g)).toEqual(FTP.match(/# keep: .*/g))

    expect((await putContent("ftp.yaml", { files: [a, b], base: next })).status).toBe(200)
    expect(YAML.parse(await read("ftp.yaml"))).toEqual(was)
  })

  it("puts a template in an HTTP response and takes it out again, keeping everything else", async () => {
    const edit = { rule: 0, regex: "^/.env$", was: "A=1", bait: "env" }
    expect((await putContent("http.yaml", { responses: [edit, { rule: "fallback", was: "nope", bait: "own-notes" }] })).status).toBe(200)
    const text = await read("http.yaml")
    const was = YAML.parse(HTTP)
    expect(YAML.parse(text)).toEqual({
      ...was,
      commands: [{ regex: "^/.env$", statusCode: 200, futureKey: "kept", bait: "env" }, was.commands[1]],
      fallbackCommand: { bait: "own-notes" },
    })
    expect(text.match(/# keep: .*/g)).toEqual(HTTP.match(/# keep: .*/g))

    const back = [{ rule: 0, regex: "^/.env$", wasBait: "env", handler: "A=1" }, { rule: "fallback", wasBait: "own-notes", handler: "nope" }]
    expect((await putContent("http.yaml", { responses: back })).status).toBe(200)
    expect(YAML.parse(await read("http.yaml"))).toEqual(was)
  })

  it("refuses unknown names and forbidden combinations, and writes nothing", async () => {
    const [a, b] = files()
    const http = { rule: 0, regex: "^/.env$", was: "A=1" }
    const ftp = (file: FtpFile) => ({ files: [file, b], base: [a, b] })
    const cases: [string, unknown, string][] = [
      ["ftp.yaml", ftp({ path: "/x", bait: "nope" }), "Unknown bait template nope"],
      ["ftp.yaml", ftp({ path: "/x", bait: "../env" }), "Unknown bait template"],
      ["ftp.yaml", ftp({ path: "/x", bait: "constructor" }), "Unknown bait template"],
      ["ftp.yaml", ftp({ path: "/x", bait: "env", content: "x" }), "cannot be combined"],
      ["ftp.yaml", ftp({ path: "/x", bait: "env", size: 5 }), "cannot be combined"],
      ["ftp.yaml", ftp({ path: "/x", bait: "env", directory: true }), "cannot be combined"],
      ["ftp.yaml", ftp({ path: "/x", bait: { a: 1 } as never }), "Must be text"],
      ["http.yaml", { responses: [{ ...http, bait: "nope" }] }, "Unknown bait template nope"],
      ["http.yaml", { responses: [{ ...http, bait: ["env"] }] }, "Must be text"],
      ["http.yaml", { responses: [{ ...http, bait: "env", handler: "x" }] }, "cannot be combined"],
      ["http.yaml", { responses: [{ rule: 1, regex: "^/ai$", bait: "env" }] }, "cannot be combined"],
    ]
    for (const [file, body, message] of cases) {
      const res = await putContent(file, body)
      expect([body, res.status]).toEqual([body, 400])
      expect(res.text).toContain(message)
    }
    expect(await read("ftp.yaml")).toBe(FTP)
    expect(await read("http.yaml")).toBe(HTTP)
  })

  it("answers 409 when the template changed on the server", async () => {
    const changed = HTTP.replace("handler: A=1", "bait: env")
    await fs.writeFile(path.join(services, "http.yaml"), changed)
    for (const edit of [{ was: "A=1", handler: "x" }, { bait: "wp-config" }, { wasBait: "wp-config", handler: "x" }]) {
      expect((await putContent("http.yaml", { responses: [{ rule: 0, regex: "^/.env$", ...edit }] })).status).toBe(409)
    }
    expect(await read("http.yaml")).toBe(changed)
  })
})

describe("saving in the service editor", () => {
  const save = async (file: string, input: { raw: string }) => {
    const { writeService } = await import("@/lib/server/config")
    return writeService(file, input)
  }

  it("applies the same checks, for every protocol", async () => {
    await expect(save("http.yaml", { raw: HTTP.replace("handler: A=1", "bait: nope") })).rejects.toThrow("commands #1 bait: Unknown bait template nope")
    await expect(save("http.yaml", { raw: HTTP.replace("handler: nope", "handler: nope\n  bait: env") })).rejects.toThrow("fallbackCommand bait")
    const ssh = HTTP.replace("protocol: http", "protocol: ssh").replace("handler: A=1", "bait: env")
    await expect(save("http.yaml", { raw: ssh })).rejects.toThrow("only in HTTP responses and FTP files")
    expect(await read("http.yaml")).toBe(HTTP)
    await save("http.yaml", { raw: HTTP.replace("handler: A=1", "bait: env") })
    expect(YAML.parse(await read("http.yaml")).commands[0].bait).toBe("env")
  })

  it("keeps an unknown template the file already uses", async () => {
    await fs.writeFile(path.join(services, "http.yaml"), HTTP.replace("handler: A=1", "bait: elsewhere"))
    await save("http.yaml", { raw: HTTP.replace("handler: A=1", "bait: elsewhere").replace("nope", "changed") })
    expect(YAML.parse(await read("http.yaml")).fallbackCommand.handler).toBe("changed")
  })
})

describe("in the browser", () => {
  const state = (over: Partial<BaitState> = {}): BaitState => ({
    templates: [...BAIT_TEMPLATES.values()], operator: ["own-notes"], directory: "ok", seed: true, ...over,
  })
  const choose = async (select: HTMLElement, option: RegExp) => {
    fireEvent.click(select)
    const item = await screen.findByRole("option", { name: option })
    fireEvent.pointerDown(item)
    fireEvent.click(item)
  }
  const pick = (label: RegExp, option: RegExp) => choose(screen.getByLabelText(label), option)

  it("shows template sources and names from the log as text", async () => {
    const reads = [{ key: "env", count: 3 }, ...PAYLOADS.map((key) => ({ key, count: 1 }))]
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ baitReads: reads }))))
    const evil = { ...BAIT_TEMPLATES.get("env")!, name: "evil", source: SCRIPT + ATTR_BREAK, description: SCRIPT }
    const { container } = render(<BaitCatalogue bait={state({ templates: [...BAIT_TEMPLATES.values(), evil], operator: [ATTR_BREAK] })} />)
    const link = await screen.findByRole("link", { name: "3 read(s) in 7 days" })
    expect(link.getAttribute("href")).toBe("/events?bait=env&range=7d")
    for (const p of PAYLOADS) expect(container.textContent).toContain(p)
    fireEvent.click(screen.getByRole("button", { name: /^evil/ }))
    fireEvent.click(screen.getByRole("button", { name: /^wp-config/ }))
    await waitFor(() => expect(container.textContent).toContain(SCRIPT + ATTR_BREAK))
    expect(container.textContent).toContain("<?php")
    expect(container.textContent).toContain("not a generated file")
    assertNoLiveMarkup(container)
  })

  it("says so when there is no seed", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")))
    const { rerender } = render(<BaitCatalogue bait={state({ seed: false })} />)
    expect(screen.getByText(/core.bait.seed is not set/)).toBeTruthy()
    rerender(<BaitCatalogue bait={state({ seed: null })} />)
    expect(screen.queryByText(/core.bait.seed is not set/)).toBeNull()
  })

  it("swaps an FTP entry's content for a template and back", async () => {
    let file: FtpFile = { path: "/.env", content: "hello", owner: "kept" }
    function Entry() {
      const [f, set] = useState(file)
      return <BaitContext value={state()}><FtpEntryFields file={f} onChange={(x) => set((file = x))} /></BaitContext>
    }
    render(<Entry />)
    await pick(/^Bait template/, /^env · /)
    expect(JSON.parse(JSON.stringify(file))).toEqual({ path: "/.env", owner: "kept", bait: "env" })
    expect(screen.queryByLabelText(/^Content/)).toBeNull()
    expect(screen.queryByLabelText(/^Claimed size/)).toBeNull()
    await pick(/^Bait template/, /^Own content/)
    expect(JSON.parse(JSON.stringify(file))).toEqual({ path: "/.env", owner: "kept", content: "hello" })
  })

  it("swaps an HTTP body for a template and back, and offers none for a plugin", async () => {
    let draft: ResponseDraft | undefined
    const config: ServiceConfig = { protocol: "http", address: ":80", commands: [{ regex: "^/a$", handler: "body" }, { regex: "^/ai$", plugin: "LLMHoneypot" }] }
    function Editor() {
      const [d, set] = useState<ResponseDraft>()
      return <BaitContext value={state()}><HttpResponsesEditor config={config} draft={d} onDraft={(x) => set((draft = x))} /></BaitContext>
    }
    render(<Editor />)
    fireEvent.click(screen.getByRole("button", { name: /\/ai/ }))
    expect(await screen.findByText(/plugin generates this response/)).toBeTruthy()
    expect(screen.queryByLabelText(/^Bait template/)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /\^\/a\$/ }))
    await screen.findByLabelText(/handler/)
    await pick(/^Bait template/, /^own-notes/)
    expect(JSON.parse(JSON.stringify(responseUpdate(draft!)))).toEqual({ responses: [{ rule: 0, regex: "^/a$", was: "body", bait: "own-notes" }] })
    expect(screen.queryByLabelText(/handler/)).toBeNull()
    await pick(/^Bait template/, /^Own content/)
    expect(draft).toBeUndefined()
  })

  it("keeps a template in the service editor until another response is chosen", async () => {
    let cmd: Command = { regex: "^/a$", bait: "env" }
    render(<CommandFields cmd={cmd} protocol="http" onChange={(c) => (cmd = c)} />)
    expect(screen.queryByLabelText(/handler/)).toBeNull()
    expect(screen.getByText(/Uses the bait template env/)).toBeTruthy()
    await choose(screen.getAllByRole("combobox")[0], /handler/)
    expect(cmd).toEqual({ regex: "^/a$", bait: undefined, plugin: undefined })
  })
})

describe("Metadata.bait_template", () => {
  const event = (bait_template: unknown) => evilEvent({ DateTime: new Date().toISOString(), Metadata: { bait_template } as never })

  it("is text in the badge, whatever it holds", () => {
    for (const p of PAYLOADS) {
      const { container } = render(<BaitBadge event={event(p)} />)
      expect(container.textContent).toBe(p)
      assertNoLiveMarkup(container)
    }
    expect(render(<BaitBadge event={event(BINARY)} />).container.textContent).toBe(BINARY_SHOWN)
    for (const v of [undefined, null, "", 5, { a: 1 }, ["env"]]) {
      expect(render(<BaitBadge event={event(v)} />).container.innerHTML).toBe("")
    }
    expect(baitTemplateOf(evilEvent({ Metadata: null as never }))).toBe("")
  })

  it("filters and counts events", () => {
    const events = [event("env"), event("env"), event(SCRIPT), event({ a: 1 }), evilEvent()]
    const match = (q: string) => events.filter(eventMatcher(parseFilter(new URLSearchParams(q)))).length
    expect(match("bait=env")).toBe(2)
    expect(match(`bait=${encodeURIComponent(SCRIPT)}`)).toBe(1)
    expect(match("bait=en")).toBe(0)
    expect(computeStats(events, "24h", { source: "log", logFile: "x" }).baitReads).toEqual([
      { key: "env", count: 2 },
      { key: SCRIPT, count: 1 },
    ])
  })

  it("is marked in the events table and in the event's details", async () => {
    vi.doMock("next/navigation", () => ({
      useSearchParams: () => new URLSearchParams(),
      usePathname: () => "/events",
      useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
    }))
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    const items = [event(ATTR_BREAK)]
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ source: "log", total: 1, items, nextCursor: null }))))
    // Imported after the module reset above, so that all parts share their contexts.
    const [{ default: EventsPage }, { SidebarProvider }, { TooltipProvider }, rtl] = await Promise.all([
      import("@/app/events/page"), import("@/components/ui/sidebar"), import("@/components/ui/tooltip"), import("@testing-library/react"),
    ])
    rtl.render(<TooltipProvider><SidebarProvider><EventsPage /></SidebarProvider></TooltipProvider>)
    const icon = await rtl.screen.findByLabelText("Read a bait file")
    expect(icon.parentElement!.textContent).toBe(ATTR_BREAK)
    rtl.fireEvent.click(icon.closest("tr")!)
    const dialog = await rtl.screen.findByRole("dialog")
    expect(within(dialog).getByLabelText("Read a bait file").parentElement!.textContent).toBe(ATTR_BREAK)
    assertNoLiveMarkup(document.body)
    rtl.cleanup()
  })
})
