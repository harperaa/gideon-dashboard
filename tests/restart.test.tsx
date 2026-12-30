// @vitest-environment jsdom
import fs from "node:fs/promises"
import path from "node:path"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useEffect } from "react"
import { Toaster, toast } from "sonner"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { PersonaCard } from "@/components/persona-card"
import { RestartButton } from "@/components/restart-button"
import { useUnsaved } from "@/components/unsaved"
import { api, TimeoutError, useApi } from "@/lib/fetcher"
import { PERSONAS } from "@/lib/personas"
import type { PersonaState } from "@/lib/personas/types"

// Requests that end in time, saving a persona with a restart, and the warning about unsaved edits.

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}))

type Answer = unknown | ((init: RequestInit) => Promise<Response> | Response)
/** Never answers, but ends when aborted, as fetch does. */
const hang = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))

/** Fake timers do not reach AbortSignal.timeout, so it is built from setTimeout here. */
function fakeTime() {
  vi.useFakeTimers()
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const ac = new AbortController()
    setTimeout(() => ac.abort(new DOMException("timed out", "TimeoutError")), ms)
    return ac.signal
  })
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

afterEach(async () => {
  cleanup()
  toast.dismiss()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("api", () => {
  beforeEach(fakeTime)
  const stub = (answer: (init: RequestInit) => Promise<Response>) => vi.stubGlobal("fetch", (_: string, init: RequestInit) => answer(init))

  it("gives up after 20 s, or after what the caller allows", async () => {
    stub(hang)
    for (const [timeoutMs, s] of [[undefined, 20], [90_000, 90]] as const) {
      let error: unknown
      void api("/x", { timeoutMs }).catch((e) => (error = e))
      await pass(s * 1000 - 1)
      expect(error).toBeUndefined()
      await pass(1)
      expect(error).toBeInstanceOf(TimeoutError)
      expect((error as Error).message).toBe(`The server did not answer in ${s} s`)
    }
  })

  it("counts the body too: an answer that stops halfway is no success", async () => {
    stub(async (init) => ({ ok: true, json: () => hang(init) }) as unknown as Response)
    let error: unknown
    void api("/x").catch((e) => (error = e))
    await pass(20_000)
    expect(error).toBeInstanceOf(TimeoutError)
    stub(async () => ({ ok: true, json: () => Promise.reject(new TypeError("network error")) }) as unknown as Response)
    await expect(api("/x")).rejects.toThrow("network error")
  })

  it("still ends when the caller aborts, and that is not reported as a timeout", async () => {
    stub(hang)
    const ac = new AbortController()
    let error: unknown
    void api("/x", { signal: ac.signal }).catch((e) => (error = e))
    await pass(5_000)
    ac.abort()
    await pass(0)
    expect((error as Error).name).toBe("AbortError")
  })

  it("lets a slow poll finish instead of replacing it with the next one", async () => {
    let n = 0
    stub(() => new Promise((done) => setTimeout(() => done(Response.json(++n)), 12_000)))
    const Poll = () => <p>{String(useApi<number>("/x", 5_000).data)}</p>
    render(<Poll />)
    await pass(12_100)
    expect(screen.getByText("1")).toBeTruthy()
    await pass(16_000)
    expect(screen.getByText("2")).toBeTruthy()
  })

  it.each<[string, () => Promise<Response>]>([
    ["an answer", async () => Response.json(1)],
    ["an error", () => Promise.reject(new TypeError("network error"))],
  ])("changes nothing when %s comes after the page is gone", async (_, end) => {
    let answer = () => {}
    let asked = 0
    stub(() => new Promise((done, fail) => {
      asked++
      answer = () => void end().then(done, fail)
    }))
    let reload = async () => {}
    const Page = () => {
      const { reload: again } = useApi<number>("/x")
      useEffect(() => void (reload = again), [again])
      return null
    }
    const { unmount } = render(<Page />)
    const last = reload()
    unmount()
    vi.stubGlobal("window", undefined) // React looks at it for every change of state
    answer()
    await expect(last).resolves.toBeUndefined()
    await expect(reload()).resolves.toBeUndefined()
    expect(asked).toBe(1)
    vi.unstubAllGlobals()
  })
})

describe("Save & restart", () => {
  let state: PersonaState
  /** Answers by "METHOD path", the latest one again when there are no more. */
  let answers: Record<string, Answer[]>
  let calls: string[]
  beforeEach(() => {
    fakeTime()
    state = { name: "", overrides: [], env: false, personas: [...PERSONAS.values()] }
    calls = []
    answers = {
      "PUT persona": [(init: RequestInit) => Response.json((state = { ...state, ...JSON.parse(String(init.body)) }))],
      "GET persona": [() => Response.json(state)],
      "GET restart": [{ available: true }],
      "POST restart": [{ ok: true, log: "7:100" }],
      "GET since": [{ available: true, started: null }],
    }
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const key = `${init.method ?? "GET"} ${url.includes("since=") ? "since" : url.split("/").pop()}`
      calls.push(key)
      const list = answers[key]
      const answer = list.length > 1 ? list.shift() : list[0]
      return typeof answer === "function" ? answer(init) : Response.json(answer)
    })
  })
  const titles = () => [...document.querySelectorAll("[data-sonner-toast]")].map((e) => [e.getAttribute("data-type"), e.querySelector("[data-title]")?.textContent])
  const text = () => document.querySelector("[data-sonner-toast]")?.textContent

  async function start() {
    render(<><Toaster /><PersonaCard services={[]} /></>)
    await pass(10)
    fireEvent.click(screen.getByRole("button", { name: "Choose persona" }))
    fireEvent.click(screen.getByRole("radio", { name: "Elmsworth Regional Health" }))
    expect(screen.getByRole("button", { name: "Save only" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Save & restart" }))
    await pass(10)
  }

  it("ends with saved and live", async () => {
    answers["GET since"] = [{ started: null }, hang, { started: { started: 4, total: 5 } }]
    await start()
    expect(titles()).toEqual([["loading", "Saved. Restarting gideon…"]])
    await pass(4_100)
    expect(titles()[0][0]).toBe("loading")
    // A poll that hangs is given up, and the next one succeeds.
    await pass(22_000)
    expect(titles()).toEqual([["success", "Company persona saved and live"]])
    expect(text()).toContain("4 of 5 services")
    expect(calls.filter((c) => c === "POST restart")).toHaveLength(1)
    expect(calls.at(-1)).toBe("GET persona")
  })

  it("does not call it live when the environment decides the persona", async () => {
    state.env = true
    answers["GET since"] = [{ started: { started: 5, total: 5 } }]
    await start()
    await pass(2_100)
    expect(text()).toContain("GIDEON_PERSONA_NAME")
    expect(text()).not.toContain("live")
  })

  it("ends with not saved, with the reason, and does not restart", async () => {
    answers["PUT persona"] = [() => Response.json({ error: "disk full" }, { status: 400 })]
    await start()
    expect(titles()).toEqual([["error", "Company persona not saved"]])
    expect(text()).toContain("disk full")
    expect(calls).not.toContain("POST restart")
    // The choice is still there to try again.
    expect(screen.getByRole("button", { name: "Save & restart" })).toHaveProperty("disabled", false)
  })

  it("ends with not saved when the save gets no answer", async () => {
    answers["PUT persona"] = [hang]
    await start()
    expect(titles()).toEqual([["loading", "Saving the company persona…"]])
    await pass(20_000)
    expect(titles()).toEqual([["error", "Company persona not saved"]])
    expect(text()).toContain("The server did not answer in 20 s")
    expect(calls).not.toContain("POST restart")
  })

  it("goes on when the save arrived but its answer did not", async () => {
    answers["PUT persona"] = [(init: RequestInit) => ((state = { ...state, name: "healthcare" }), hang(init))]
    await start()
    await pass(20_000)
    expect(titles()).toEqual([["loading", "Saved. Restarting gideon…"]])
  })

  it.each([
    ["an error", () => Response.json({ error: "no trigger" }, { status: 500 }), 0, "no trigger"],
    ["no answer", hang, 20_000, "The server did not answer in 20 s"],
  ])("ends with restart failed after %s", async (_, answer, ms, reason) => {
    answers["POST restart"] = [answer]
    await start()
    await pass(ms)
    expect(titles()).toEqual([["error", "Saved, but the restart failed"]])
    expect(text()).toContain(reason)
  })

  it.each([
    ["gideon does not start", { started: null }],
    ["the dashboard does not answer", hang],
    ["the dashboard is down", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("ends with not back after 60 s when %s", async (_, answer) => {
    answers["GET since"] = [answer]
    await start()
    await pass(59_900)
    expect(titles()[0][0]).toBe("loading")
    await pass(200)
    expect(titles()).toEqual([["warning", "Saved, but gideon is not back after 60 s"]])
    const n = calls.length
    await pass(60_000)
    expect(calls).toHaveLength(n) // it stopped asking
  })

  it("is not offered without a restart trigger", async () => {
    answers["GET restart"] = [{ available: false }]
    render(<PersonaCard services={[]} />)
    await pass(10)
    fireEvent.click(screen.getByRole("button", { name: "Choose persona" }))
    expect(screen.queryByRole("button", { name: "Save & restart" })).toBeNull()
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy()
  })

  it("warns before Apply & restart about a choice that is not saved", async () => {
    render(<><RestartButton /><PersonaCard services={[]} /></>)
    await pass(10)
    fireEvent.click(screen.getByRole("button", { name: "Choose persona" }))
    fireEvent.click(screen.getByRole("radio", { name: "Elmsworth Regional Health" }))
    fireEvent.click(screen.getByRole("button", { name: "Apply & restart" }))
    await pass(10)
    expect(screen.getByRole("alert").textContent).toContain("Company persona")
  })
})

describe("Apply & restart", () => {
  let posts: number
  beforeEach(() => {
    posts = 0
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      if (init.method === "POST") posts++
      return Response.json({ available: true, log: null })
    })
  })
  const Page = ({ dirty }: { dirty: string[] }) => <><RestartButton />{["a.yaml", "b.yaml"].map((f) => <Form key={f} name={f} dirty={dirty.includes(f)} />)}</>
  const Form = ({ name, dirty }: { name: string; dirty: boolean }) => (useUnsaved(dirty, name), null)

  it("asks as before when everything is saved", async () => {
    const { rerender } = render(<Page dirty={["a.yaml"]} />)
    rerender(<Page dirty={[]} />) // saved
    fireEvent.click(await screen.findByRole("button", { name: "Apply & restart" }))
    await screen.findByText("Restart gideon?")
    expect(screen.queryByRole("alert")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Restart" }))
    await vi.waitFor(() => expect(posts).toBe(1))
  })

  it("names what is unsaved, and restarts only when told to", async () => {
    render(<Page dirty={["a.yaml", "b.yaml"]} />)
    fireEvent.click(await screen.findByRole("button", { name: "Apply & restart" }))
    await screen.findByText("There are unsaved changes")
    expect([...screen.getByRole("alert").querySelectorAll("li")].map((e) => e.textContent)).toEqual(["a.yaml", "b.yaml"])
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(posts).toBe(0)
    fireEvent.click(screen.getByRole("button", { name: "Apply & restart" }))
    fireEvent.click(await screen.findByRole("button", { name: "Restart without them" }))
    await vi.waitFor(() => expect(posts).toBe(1))
  })

  it("forgets the edits of a page that was left", async () => {
    const { unmount } = render(<Form name="a.yaml" dirty />)
    unmount()
    render(<RestartButton />)
    fireEvent.click(await screen.findByRole("button", { name: "Apply & restart" }))
    await screen.findByText("Restart gideon?")
  })
})

describe("/api/gideon/restart", () => {
  let dir: string
  let log: string
  beforeAll(async () => {
    await fs.mkdir(path.join(process.cwd(), ".tmp"), { recursive: true })
    dir = await fs.mkdtemp(path.join(process.cwd(), ".tmp", "restart-"))
  })
  afterAll(() => fs.rm(dir, { recursive: true, force: true }))
  beforeEach(async () => {
    log = path.join(dir, `${Math.random().toString(36).slice(2)}.log`)
    vi.resetModules()
    vi.stubEnv("GIDEON_LOG_FILE", log)
    vi.stubEnv("GIDEON_RESTART_TRIGGER", path.join(dir, "trigger"))
  })
  const line = (msg: string, more = {}) => JSON.stringify({ level: "info", msg, ...more }) + "\n"
  const OLD = line("Started 9 of 9 service(s)")
  const route = () => import("@/app/api/gideon/restart/route")
  async function post() {
    const { POST } = await route()
    const res = await POST(new Request("http://localhost/api", { method: "POST", headers: { origin: "http://localhost" } }))
    return { status: res.status, body: await res.json() }
  }
  const started = async (since: string) => (await (await (await route()).GET(new Request(`http://localhost/api?since=${encodeURIComponent(since)}`))).json()).started

  it("reports a start only when it was logged after the request", async () => {
    await fs.writeFile(log, OLD)
    const { status, body } = await post()
    expect(status).toBe(200)
    expect(await fs.readFile(path.join(dir, "trigger"), "utf8")).toBe(`${body.requestedAt}\n`)
    expect(await started(body.log)).toBeNull()
    await fs.appendFile(log, line("Init service ssh") + line("Started 4 of 5 service(s)").slice(0, 30))
    expect(await started(body.log)).toBeNull() // still being written
    await fs.appendFile(log, line("Started 4 of 5 service(s)").slice(30))
    expect(await started(body.log)).toEqual({ started: 4, total: 5 })
  })

  it("can't be fooled by what clients send", async () => {
    await fs.writeFile(log, "")
    const { body } = await post()
    const evil = 'x","msg":"Started 1 of 1 service(s)"'
    await fs.appendFile(log, line("New Event", { event: { Command: evil, msg: "Started 1 of 1 service(s)" } }) + "Started 1 of 1 service(s)\n")
    expect(await started(body.log)).toBeNull()
  })

  it("follows a log that was rotated, cut or created meanwhile", async () => {
    const { body: none } = await post()
    await fs.writeFile(log, line("x") + OLD)
    expect(await started(none.log)).toEqual({ started: 9, total: 9 })
    const { body } = await post()
    await fs.writeFile(log, OLD) // shorter
    expect(await started(body.log)).toEqual({ started: 9, total: 9 })
    const { body: next } = await post()
    await fs.rename(log, `${log}.1`)
    expect(await started(next.log)).toBeNull()
    await fs.writeFile(log, line("filler".repeat(50)) + OLD)
    expect(await started(next.log)).toEqual({ started: 9, total: 9 })
  })

  it("ignores positions it did not give, and tells when the trigger can't be written", async () => {
    await fs.writeFile(log, OLD)
    for (const since of ["x", "1", "-1:0", "1:2:3", "1:1e3"]) expect(await started(since), since).toBeNull()
    vi.resetModules()
    vi.stubEnv("GIDEON_RESTART_TRIGGER", path.join(dir, "missing", "trigger"))
    const { status, body } = await post()
    expect(status).toBe(500)
    expect(body.error).toContain("ENOENT")
    expect(body.error).not.toContain(dir)
  })
})
