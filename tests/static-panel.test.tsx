// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DrillProvider, useDrill } from "@/components/drill/drill"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { parseReport } from "@/lib/static-analysis"
import type { GideonEvent } from "@/lib/types"
import { ATTR_BREAK, JS_URL, SCRIPT, assertNoLiveMarkup, evilEvent } from "./payloads"

// The static analysis in the event drawer, and the button that has a file analysed again.

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

const SHA = "ab".repeat(32)
const HOSTILE = `http://192.0.2.1/\u202e\u0007${SCRIPT}`
const SHOWN = `http://192.0.2.1/\\u{202e}\\x07${SCRIPT}`
const Static = {
  fileType: SCRIPT, mimeType: ATTR_BREAK, size: 2048, sha256: SHA, sha1: "cd".repeat(20), md5: "ef".repeat(16), ssdeep: "3:abc:def", entropy: 6.543,
  strings: [HOSTILE, JS_URL, ...Array.from({ length: 700 }, (_, i) => `string-${i}`)], stringsTotal: 900,
  iocs: { urls: [HOSTILE], ips: ["192.0.2.1"], domains: ["files.example.test"], keywords: [ATTR_BREAK] },
  riskScore: 82, riskReasons: [SCRIPT], riskFactors: [{ factor: ATTR_BREAK, points: 52 }, { factor: "url", points: 30 }],
  analyzedAt: "2026-12-19T10:00:00Z", analyzerVersion: SCRIPT,
}
const Artifact = { SHA256: SHA, Size: 2048, Source: "http_body", Stored: true }
const Analysis = { Status: "ok", Summary: "First summary", Risk: "low" }
const about = (over: Partial<GideonEvent>) => evilEvent({ Status: "Stateless", Command: "", Protocol: "", SourceIp: "", ID: "", ...over })
const captured = (over: Partial<GideonEvent> = {}) => about({ Msg: "Artifact captured", Artifact, ...over })
const analysed = (over: Partial<GideonEvent> = {}) => about({ Msg: "Artifact analysis", DateTime: "2026-12-19T10:00:05Z", Artifact, Analysis, Static, ...over })

const RERUN = `/api/analyst/artifacts/${SHA}/reanalyze`
/** The dashboard's API; `rerun` answers the button, `context` can change between reads. */
function serve({ context = {}, rerun, stored = () => null, problem, ready = true, enabled = true }: { context?: { analysis?: GideonEvent; detonationAnalysis?: GideonEvent }; rerun?: () => Response; stored?: () => unknown; problem?: string; ready?: boolean; enabled?: boolean } = {}) {
  const state = { context }
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost")
    if (pathname === RERUN && init?.method === "POST") return rerun!()
    if (pathname === `/api/analyst/artifacts/${SHA}/analysis`) return Response.json({ static: parseReport(stored()), problem })
    if (pathname === "/api/insights/context") return Response.json({ analysis: null, detonationAnalysis: null, enrichment: null, ...state.context })
    if (pathname === "/api/analyst/ask") return Response.json({ enabled, ready })
    return Response.json({ items: [] })
  })
  vi.stubGlobal("fetch", f)
  return {
    state,
    posts: () => f.mock.calls.filter(([, i]) => i?.method === "POST"),
    reads: () => f.mock.calls.filter(([u]) => String(u).startsWith(`/api/analyst/artifacts/${SHA}/analysis`)).length,
  }
}

function Opener({ event }: { event: GideonEvent }) {
  const d = useDrill()
  return <button type="button" onClick={() => d.openEvent(event)}>open</button>
}
async function open(event: GideonEvent) {
  render(
    <TooltipProvider>
      <SidebarProvider>
        <DrillProvider>
          <Opener event={event} />
        </DrillProvider>
      </SidebarProvider>
    </TooltipProvider>,
  )
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "open" }))
  })
  return screen.findByRole("dialog")
}
const slot = (root: ParentNode, name: string) => root.querySelector<HTMLElement>(`[data-slot=${name}]`)
const titles = (root: ParentNode) => [...root.querySelectorAll("h3")].map((h) => h.textContent)
const click = (el: HTMLElement) => act(async () => void fireEvent.click(el))

beforeEach(() => localStorage.setItem("lang", "en"))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("static analysis section", () => {
  it("shows an analysis event's own findings as text, above the analysis", async () => {
    serve({ enabled: false })
    const dialog = await open(analysed())
    const view = slot(dialog, "static-analysis")!
    for (const s of [SHA, Static.sha1, Static.md5, Static.ssdeep, SCRIPT, ATTR_BREAK, SHOWN, "192.0.2.1", "files.example.test", "2.0 KB", "82 / 100 · High", "6.54 / 8", "Showing 500 of 900"]) {
      expect(view.textContent).toContain(s)
    }
    for (const name of ["SHA256", "SHA1", "MD5", "SSDeep"]) expect(within(view).getByRole("button", { name: `Copy ${name}` })).toBeTruthy()
    expect(titles(dialog).indexOf("Static analysis")).toBeLessThan(titles(dialog).indexOf("Analysis"))
    expect(titles(dialog)).not.toContain("Artifacts") // the file is described once
    expect(dialog.querySelectorAll("a, [href], [role=link]")).toHaveLength(0)
    assertNoLiveMarkup(document.body)
    // Not repeated as raw JSON.
    expect([...dialog.querySelectorAll("dt")].map((e) => e.textContent)).not.toContain("Static")
  })

  it("keeps the strings closed until asked for, then shows at most 500 as text", async () => {
    serve({ enabled: false })
    const dialog = await open(analysed())
    expect(slot(dialog, "static-strings")).toBeNull()
    const toggle = within(dialog).getByRole("button", { name: "Extracted strings" })
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    await click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    const list = slot(dialog, "static-strings")!
    expect(list.children).toHaveLength(500)
    expect(list.children[0].textContent).toBe(SHOWN)
    expect(list.children[1].textContent).toBe(JS_URL)
    expect(dialog.querySelectorAll("a, [href]")).toHaveLength(0)
    assertNoLiveMarkup(dialog)
  })

  it("lists what makes up the score, and when and by which version it was made", async () => {
    serve({ enabled: false })
    const dialog = await open(analysed())
    const rows = () => [...slot(document.body, "risk-factors")!.querySelectorAll("tr")].map((r) => [...r.children].map((c) => c.textContent))
    expect(rows()).toEqual([["Factor", "Points"], [ATTR_BREAK, "52"], ["url", "30"], ["Total", "82"]])
    expect(slot(dialog, "analyzed")!.textContent).toMatch(/^Analysed 12\/19\/.* · Analyzer version /)
    expect(slot(dialog, "analyzed")!.textContent).toContain(SCRIPT)
    assertNoLiveMarkup(dialog)
    cleanup()
    // gideon's score stops at 100, so the points can add up to more.
    await open(analysed({ Static: { riskScore: 100, riskFactors: [{ factor: "url", points: 130 }] } }))
    expect(rows().at(-1)).toEqual(["Total (the score stops at 100)", "130"])
    expect(slot(document.body, "analyzed")).toBeNull()
  })

  it("tells the operator that gideon refused the token", async () => {
    serve({ problem: "unauthorized" })
    const dialog = await open(captured())
    await waitFor(() => expect(dialog.textContent).toContain("The analyst refused the access token. Check GIDEON_ANALYST_TOKEN"))
  })

  it("shows only the parts there are", async () => {
    serve({ enabled: false })
    const view = slot(await open(analysed({ Static: { riskScore: 3 } })), "static-analysis")!
    expect(view.textContent).toContain("3 / 100 · Low")
    for (const s of ["Entropy", "File type", "URLs", "Keywords", "Extracted strings", "SHA1"]) expect(view.textContent).not.toContain(s)
  })

  it("finds a captured file's static analysis by its hash", async () => {
    serve({ enabled: false, context: { analysis: analysed() } })
    const dialog = await open(captured())
    await waitFor(() => expect(slot(dialog, "static-analysis")?.textContent).toContain("82 / 100"))
    expect(slot(dialog, "static-analysis")!.textContent).toContain("http_body")
    expect(dialog.querySelectorAll("[data-slot=artifact]")).toHaveLength(1)
    expect(titles(dialog).indexOf("Static analysis")).toBeLessThan(titles(dialog).indexOf("Analysis"))
  })

  it("loads gideon's stored report when no event carries the findings", async () => {
    const report = {
      fileType: { type: "script", description: SCRIPT }, strings: ["one", "two"], stringsTruncated: true,
      iocs: [{ type: "wallet", value: "0xabc" }, { type: JS_URL, value: ATTR_BREAK }],
      rules: [{ name: "downloader", severity: "critical", description: SCRIPT }, { name: ATTR_BREAK, severity: JS_URL }],
    }
    serve({ enabled: false, context: { analysis: analysed({ Static: undefined }) }, stored: () => report })
    const dialog = await open(captured({ Artifact: { ...Artifact, SSDeep: "3:abc:def" } }))
    await waitFor(() => expect(slot(dialog, "static-analysis")).toBeTruthy())
    const view = slot(dialog, "static-analysis")!
    for (const s of [SCRIPT, "Wallets", "0xabc", "Other indicators", `${JS_URL}: ${ATTR_BREAK}`, "Matched rules", "downloader", "Critical", "Showing the first 2; the file has more", "3:abc:def"]) expect(view.textContent).toContain(s)
    expect(view.textContent).not.toContain("Risk score") // the report has none
    expect(dialog.querySelectorAll("a, [href]")).toHaveLength(0)
    assertNoLiveMarkup(dialog)
  })

  it("shows the alerts of a sandbox run with their severity as text", async () => {
    const run = { MaxSeverity: "critical", Alerts: [{ rule: "mass_file_changes", severity: "critical", title: SCRIPT, count: 140, firstTs: "2026-12-19T10:00:00Z" }, { rule: ATTR_BREAK, severity: "low" }] }
    serve({ enabled: false, context: { detonationAnalysis: about({ Msg: "Detonation analysis", Artifact, Analysis, ...run }) } })
    const dialog = await open(captured())
    await waitFor(() => expect(slot(dialog, "sandbox-alerts")).toBeTruthy())
    for (const s of ["Highest severity", "Critical", "Low", SCRIPT, "mass_file_changes", "×140", "First at"]) expect(slot(dialog, "sandbox-alerts")!.textContent).toContain(s)
    assertNoLiveMarkup(dialog)
    cleanup()
    // The run's own event shows them once, not again as raw JSON.
    const own = await open(about({ Msg: "Detonation", Artifact, Detonation: { Verdict: "suspicious" }, ...run }))
    expect(own.querySelectorAll("[data-slot=sandbox-alerts]")).toHaveLength(1)
    const raw = [...own.querySelectorAll("dt")].map((e) => e.textContent)
    expect(raw).toContain("Detonation")
    for (const name of ["Alerts", "MaxSeverity"]) expect(raw).not.toContain(name)
  })

  it("shows nothing without static data, and malformed data as raw text", async () => {
    serve({ enabled: false, context: { analysis: analysed({ Static: undefined }) } })
    const dialog = await open(captured())
    await waitFor(() => expect(dialog.textContent).toContain("First summary"))
    expect(slot(dialog, "static-analysis")).toBeNull()
    expect(titles(dialog)).toContain("Artifacts")
    cleanup()
    const raw = await open(analysed({ Static: [JS_URL] }))
    expect(slot(raw, "static-analysis")).toBeNull()
    expect(raw.textContent).toContain(`"${JS_URL}"`)
    assertNoLiveMarkup(raw)
  })
})

describe("re-run button", () => {
  const button = (root: HTMLElement) => within(root).findByRole("button", { name: "Re-run analysis" })
  async function confirm(dialog: HTMLElement) {
    await click(await button(dialog))
    const box = await screen.findByRole("alertdialog")
    expect(box.textContent).toContain("Ask gideon to analyse this file again?The analysis model gets the file's static report, not the file.")
    await click(within(box).getByRole("button", { name: "Re-run analysis" }))
  }

  it("asks first, and sends nothing when cancelled", async () => {
    const api = serve({ rerun: () => Response.json({ queued: true }, { status: 202 }) })
    const dialog = await open(captured())
    await click(await button(dialog))
    await click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }))
    expect(api.posts()).toHaveLength(0)
  })

  it("says the file is queued, then shows the new analysis next to an older one", async () => {
    const api = serve({ context: { analysis: analysed() }, rerun: () => Response.json({ queued: true }, { status: 202 }) })
    const dialog = await open(analysed())
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    await confirm(dialog)
    expect(api.posts().map(([u]) => u)).toEqual([RERUN])
    expect(within(dialog).getByRole("status").textContent).toBe("Queued; the result will appear here")
    expect(await button(dialog)).toHaveProperty("disabled", true)

    // Still the old one: keeps waiting. Live events are off here, so it is found by polling.
    await act(async () => void vi.advanceTimersByTime(10_000))
    expect(within(dialog).getByRole("status")).toBeTruthy()
    api.state.context = { analysis: analysed({ DateTime: "2026-12-19T10:09:00Z", Analysis: { ...Analysis, Summary: "Second summary" }, Static: { ...Static, riskScore: 11 } }) }
    await act(async () => void vi.advanceTimersByTime(10_000))
    vi.useRealTimers()
    await waitFor(() => expect(dialog.textContent).toContain("Second summary"))
    expect(dialog.textContent).toContain("First summary") // the open event's own
    expect(titles(dialog)).toContain("Newer analysis")
    expect(dialog.textContent).toContain("11 / 100 · Low")
    expect(within(dialog).queryByRole("status")).toBeNull()
    expect(await button(dialog)).toHaveProperty("disabled", false)
  })

  const fake = () => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] })
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const ok = () => Response.json({ queued: true }, { status: 202 })
  /** Clicks through the dialog without waiting, as the clock is stopped. */
  async function confirmNow(dialog: HTMLElement) {
    await click(within(dialog).getByRole("button", { name: "Re-run analysis" }))
    await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Re-run analysis" }))
    await pass(0)
  }

  it("looks for a stored report with another time, then stops", async () => {
    let report = Static
    const api = serve({ stored: () => report, rerun: ok })
    const dialog = await open(captured())
    await button(dialog)
    fake()
    await confirmNow(dialog)
    const before = api.reads()
    await pass(5_000)
    expect(api.reads()).toBe(before + 1)
    expect(within(dialog).getByRole("status").textContent).toBe("Queued; the result will appear here")
    report = { ...Static, riskScore: 11, analyzedAt: "2026-12-19T10:09:00Z" }
    await pass(5_000)
    expect(dialog.textContent).toContain("11 / 100 · Low")
    expect(within(dialog).queryByRole("status")).toBeNull()
    await pass(1) // once more as the polling ends
    const after = api.reads()
    await pass(300_000)
    expect(api.reads()).toBe(after)
    expect(within(dialog).queryByRole("status")).toBeNull()
  })

  it("gives up after 2 minutes, and can be used again", async () => {
    const api = serve({ stored: () => Static, rerun: ok })
    const dialog = await open(captured())
    await button(dialog)
    fake()
    await confirmNow(dialog)
    await pass(115_000)
    expect(within(dialog).getByRole("status").textContent).toBe("Queued; the result will appear here")
    await pass(5_000)
    expect(within(dialog).getByRole("status").textContent).toBe("No new result yet; try again later")
    expect(within(dialog).getByRole("button", { name: "Re-run analysis" })).toHaveProperty("disabled", false)
    await pass(1)
    const after = api.reads()
    await pass(300_000)
    expect(api.reads()).toBe(after)
    await confirmNow(dialog)
    expect(within(dialog).getByRole("status").textContent).toBe("Queued; the result will appear here")
  })

  it("stops looking when the panel is closed", async () => {
    const api = serve({ stored: () => Static, rerun: ok })
    const dialog = await open(captured())
    await button(dialog)
    fake()
    await confirmNow(dialog)
    await pass(5_000)
    await click(within(dialog).getByRole("button", { name: "Close" }))
    await pass(1_000)
    const after = api.reads()
    await pass(60_000)
    expect(api.reads()).toBe(after)
  })

  it.each([
    [501, { code: "unsupported", error: SCRIPT }, "status", "This gideon version can't re-run analyses", true],
    [409, { code: "in_progress" }, "status", "This file is being analysed already; the result will appear here", true],
    [404, { code: "not_stored" }, "alert", "gideon has not stored this file, so it can't be analysed again", false],
    [429, { code: "rate_limited", retryAfter: 42 }, "alert", "Too many re-runs. Try again later (try again in 42 s)", false],
    [503, { code: "queue_full", retryAfter: 60 }, "alert", "Too many files are waiting to be analysed. Try again later (try again in 60 s)", false],
    [503, { code: "analysis_unavailable" }, "alert", "gideon can't analyse files right now: gideon analyze isn't running, or no report directory is set", false],
    [502, { code: "unauthorized" }, "alert", "The analyst refused the access token. Check GIDEON_ANALYST_TOKEN", false],
    [500, null, "alert", "Can't reach the analyst", false],
  ])("answers %i %j with a %s", async (status, body, role, message, disabled) => {
    serve({ rerun: () => Response.json(body, { status }) })
    const dialog = await open(captured())
    await confirm(dialog)
    expect((await within(dialog).findByRole(role)).textContent).toBe(message)
    expect(await button(dialog)).toHaveProperty("disabled", disabled)
  })

  it("is only there for a stored file, with the analyst set up", async () => {
    const absent = async (event: GideonEvent, options: Parameters<typeof serve>[0] = {}) => {
      serve(options)
      const dialog = await open(event)
      await act(async () => void (await new Promise((r) => setTimeout(r, 30))))
      expect(slot(dialog, "reanalyze")).toBeNull()
      cleanup()
    }
    await absent(captured({ Artifact: { ...Artifact, Stored: false } }))
    await absent(captured({ Artifact: { SHA256: SHA } }))
    await absent(captured({ Artifact: { ...Artifact, SHA256: "../x" } }))
    await absent(captured(), { enabled: false })
    await absent(captured(), { ready: false })
    // A session, and its analysis.
    await absent(about({ Protocol: "SSH", Status: "Interaction", ID: "s-1", SourceIp: "192.0.2.1", Command: "id" }), { context: { analysis: about({ Msg: "Session analysis", Analysis }) } })
    await absent(about({ Msg: "Session analysis", Protocol: "SSH", ID: "s-1", Analysis }))
  })
})
