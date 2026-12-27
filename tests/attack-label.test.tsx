// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AttackChips, AttackLabel, AttackText } from "@/components/attack"
import { ATTR_BREAK, JS_URL, SCRIPT, assertNoLiveMarkup } from "./payloads"

beforeEach(() => localStorage.setItem("lang", "en"))
afterEach(cleanup)

const label = (name: RegExp) => screen.findByRole("button", { name })
const tooltip = () => document.querySelector<HTMLElement>("[data-slot=attack-tooltip]")

async function expectDetails() {
  await waitFor(() => expect(tooltip()).not.toBeNull())
  const tip = tooltip()!
  expect(tip.textContent).toContain("T1059.004 Command and Scripting Interpreter: Unix Shell")
  expect(tip.textContent).toContain("Tactics: Execution")
  expect(tip.textContent).toContain("Adversaries may abuse Unix shell commands")
  expect(tip.textContent).toContain("MITRE ATT&CK Enterprise v20.2. © 2026 The MITRE Corporation.")
  const links = [...tip.querySelectorAll("a")]
  expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://attack.mitre.org/techniques/T1059/004"])
  expect(links[0].target).toBe("_blank")
  expect(links[0].rel).toBe("noopener noreferrer")
}

describe("AttackLabel", () => {
  it("shows the details on hover", async () => {
    render(<AttackLabel id="T1059.004" />)
    const el = await label(/^T1059\.004 Command and Scripting Interpreter: Unix Shell$/)
    expect(el.textContent).toBe("T1059.004")
    expect(document.querySelector("a")).toBeNull()
    fireEvent.pointerEnter(el, { pointerType: "mouse" })
    fireEvent.mouseEnter(el)
    fireEvent.mouseMove(el)
    await expectDetails()
  })

  it("shows the details on keyboard focus, keeps the focus, and closes with Escape", async () => {
    render(<AttackLabel id="T1059.004" />)
    const el = await label(/^T1059\.004/)
    fireEvent.keyDown(document.body, { key: "Tab" })
    act(() => el.focus())
    await expectDetails()
    expect(document.activeElement).toBe(el)
    fireEvent.keyDown(el, { key: "Escape" })
    await waitFor(() => expect(tooltip()).toBeNull())
  })

  it("opens on focus after it was opened and closed by the pointer, and stays closed when Escape on the link gives the focus back", async () => {
    render(<AttackLabel id="T1059.004" />)
    const el = await label(/^T1059\.004/)
    fireEvent.pointerEnter(el, { pointerType: "mouse" })
    fireEvent.mouseEnter(el)
    fireEvent.mouseMove(el)
    await expectDetails()
    fireEvent.mouseLeave(el, { relatedTarget: document.body })
    fireEvent.mouseMove(document.body)
    await waitFor(() => expect(tooltip()).toBeNull())
    fireEvent.keyDown(document.body, { key: "Tab" })
    act(() => el.focus())
    await expectDetails()
    const link = tooltip()!.querySelector("a")!
    act(() => link.focus())
    fireEvent.keyDown(link, { key: "Escape" })
    await waitFor(() => expect(tooltip()).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(el))
    await new Promise((r) => setTimeout(r, 50))
    expect(tooltip()).toBeNull()
  })

  it("does not click the row it is in", async () => {
    const onClick = vi.fn()
    render(<div onClick={onClick}><AttackLabel id="AML.T0051" /></div>)
    fireEvent.click(await label(/^AML\.T0051 LLM Prompt Injection$/))
    await waitFor(() => expect(tooltip()?.textContent).toContain("MITRE ATLAS v2026.12"))
    fireEvent.click(tooltip()!.querySelector("a")!)
    expect(onClick).not.toHaveBeenCalled()
  })

  it("shows a revoked ID with the current one, and leaves a sentence as it was", async () => {
    const { container } = render(<><AttackLabel id="T1562.001" /><p><AttackText text="Used T1562.001." /></p></>)
    const [el] = await screen.findAllByRole("button", { name: "T1562.001 → T1685 Disable or Modify Tools" })
    expect(el.textContent).toBe("T1562.001 → T1685")
    expect(container.querySelector("p")!.textContent).toBe("Used T1562.001.")
    fireEvent.click(el)
    await waitFor(() => expect(tooltip()?.textContent).toContain("MITRE revoked T1562.001 and replaced it with T1685."))
    expect(tooltip()!.querySelector("a")!.getAttribute("href")).toBe("https://attack.mitre.org/techniques/T1685")
  })

  it.each([["T9999", "ATT&CK v20.2"], ["T1108", "ATT&CK v20.2"], ["AML.T9999", "ATLAS v2026.12"], ["__proto__", "ATT&CK v20.2"], [SCRIPT, "ATT&CK v20.2"], [ATTR_BREAK, "ATT&CK v20.2"], [JS_URL, "ATT&CK v20.2"]])(
    "shows the unknown ID %s as plain text", async (id, version) => {
      const { container } = render(<AttackLabel id={id} />)
      await waitFor(() => expect(container.textContent).toBe(`${id} (not in bundled ${version})`))
      expect(container.querySelector("a, button")).toBeNull()
      assertNoLiveMarkup(container)
    })
})

describe("lists and texts", () => {
  it("shows the first few and the rest on request", async () => {
    render(<AttackChips ids={["T1033", "T1082", "T1105"]} max={1} />)
    await label(/^T1033/)
    expect(screen.queryByRole("button", { name: /^T1105/ })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more technique(s)" }))
    await label(/^T1105/)
  })

  it("labels the IDs within a text and escapes the rest", async () => {
    const { container } = render(<p><AttackText text={`${SCRIPT}\u0007 used T1105, then T9999.`} /></p>)
    await label(/^T1105 Ingress Tool Transfer$/)
    expect(container.textContent).toBe(`${SCRIPT}\\x07 used T1105, then T9999.`)
    expect(screen.getAllByRole("button")).toHaveLength(1)
    assertNoLiveMarkup(container)
  })
})
