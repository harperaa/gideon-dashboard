// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UploadSample } from "@/components/upload-sample"
import { assertNoLiveMarkup, ATTR_BREAK, BINARY, BINARY_SHOWN, SCRIPT } from "./payloads"

// The "Upload sample" dialog: when it shows, what it sends, and that a hostile file name
// or type is only ever text.

const SHA = "ab".repeat(32)
const CONTENT = "EICAR-like harmless test string"
const RESULT = { sha256: SHA, md5: "cd".repeat(16), ssdeep: "3:a:b", size: 31, mimeType: "text/plain", stored: true, duplicate: false }

let status: { enabled: boolean; ready: boolean }
let answer: () => Promise<Response>
let sent: RequestInit[]

beforeEach(() => {
  status = { enabled: true, ready: true }
  answer = async () => Response.json(RESULT)
  sent = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/config/core") return Response.json({ config: { core: { artifacts: { maxArtifactBytes: 1024 } } } })
      if (url !== "/api/artifacts/upload") throw new Error(`unexpected request: ${url}`)
      if (init?.method !== "POST") return Response.json(status)
      sent.push(init)
      return answer()
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const submit = () => screen.getByRole<HTMLButtonElement>("button", { name: /^(Upload|Uploading…)$/ })
const outcome = () => document.querySelector("[data-slot=upload-outcome]")

async function openDialog(onUploaded?: () => void) {
  render(<UploadSample onUploaded={onUploaded} />)
  fireEvent.click(await screen.findByRole("button", { name: "Upload sample" }))
  await screen.findByRole("dialog")
}
const pick = (file: File) => fireEvent.change(screen.getByLabelText("Sample file"), { target: { files: [file] } })

describe("upload dialog", () => {
  it("is hidden when uploads are not set up", async () => {
    status = { enabled: false, ready: false }
    const { container } = render(<UploadSample />)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 20))
    expect(container.innerHTML).toBe("")
  })

  it("can't be used while misconfigured", async () => {
    status = { enabled: true, ready: false }
    await openDialog()
    expect(screen.getByText(/Uploads are misconfigured/)).toBeTruthy()
    expect(submit().disabled).toBe(true)
  })

  it("warns, shows the limit and refuses a file that is too large or empty", async () => {
    await openDialog()
    expect(screen.getByText(/treated as live malware/)).toBeTruthy()
    await screen.findByText(/Size limit: 1(\.0)? KB/)
    expect(submit().disabled).toBe(true)
    pick(new File(["x".repeat(1025)], "big.bin"))
    expect(screen.getByText(/larger than the size limit/)).toBeTruthy()
    expect(submit().disabled).toBe(true)
    pick(new File([], "empty.bin"))
    expect(screen.getByText(/The file is empty/)).toBeTruthy()
    expect(submit().disabled).toBe(true)
    expect(sent).toHaveLength(0)
  })

  it("sends the File itself and shows the result with an internal link", async () => {
    const onUploaded = vi.fn()
    let finish = () => {}
    answer = () => new Promise((ok) => (finish = () => ok(Response.json(RESULT))))
    await openDialog(onUploaded)
    await screen.findByText(/Size limit/)
    const file = new File([CONTENT], "样本 1.txt", { type: "text/html" })
    pick(file)
    fireEvent.click(submit())
    await waitFor(() => expect(submit().textContent).toContain("Uploading…"))
    expect(submit().disabled).toBe(true)
    expect(screen.getByLabelText<HTMLInputElement>("Sample file").disabled).toBe(true)
    finish()
    await screen.findByText("The file is in the quarantine")
    expect(sent).toHaveLength(1)
    expect(sent[0].body).toBe(file)
    expect(sent[0].headers).toEqual({ "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent("样本 1.txt") })
    for (const text of [SHA, RESULT.md5, RESULT.ssdeep, "text/plain", "31 B", "Stored", "New", "样本 1.txt"]) expect(outcome()?.textContent).toContain(text)
    expect(screen.getByRole("button", { name: "Copy SHA256" })).toBeTruthy()
    expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([`/artifacts?q=${SHA}`])
    expect(document.body.innerHTML).not.toContain(CONTENT)
    expect(onUploaded).toHaveBeenCalledOnce()
  })

  it("shows a hostile file name and type as escaped text", async () => {
    answer = async () => Response.json({ ...RESULT, mimeType: BINARY, ssdeep: ATTR_BREAK, md5: SCRIPT, duplicate: true })
    await openDialog()
    await screen.findByText(/Size limit/)
    pick(new File([CONTENT], `${ATTR_BREAK}\u202egnp.sh`))
    const dialog = screen.getByRole("dialog")
    expect(dialog.textContent).toContain(`${ATTR_BREAK}\\u{202e}gnp.sh`)
    fireEvent.click(submit())
    await screen.findByText(/already had a file/)
    for (const text of [BINARY_SHOWN, ATTR_BREAK, SCRIPT, "\\u{202e}gnp.sh", "Duplicate"]) expect(outcome()?.textContent).toContain(text)
    assertNoLiveMarkup(dialog)
  })

  it("shows why a file was refused, and the hashes when the quarantine is full", async () => {
    answer = async () => Response.json({ error: "x", code: "rate_limited", retryAfter: 7 }, { status: 429 })
    await openDialog()
    await screen.findByText(/Size limit/)
    pick(new File([CONTENT], "a.txt"))
    fireEvent.click(submit())
    expect((await screen.findByRole("alert")).textContent).toBe("Too many uploads. Try again later (try again in 7 s)")
    expect(submit().disabled).toBe(false)
    answer = async () => Response.json({ error: "x", code: "full", result: { ...RESULT, stored: false } }, { status: 507 })
    fireEvent.click(submit())
    await screen.findByText(/quarantine is full/)
    expect(outcome()?.textContent).toContain(SHA)
    expect(outcome()?.textContent).toContain("Not stored")
  })

  it("cancels the upload when it is closed", async () => {
    answer = () => new Promise(() => {})
    await openDialog()
    await screen.findByText(/Size limit/)
    pick(new File([CONTENT], "a.txt"))
    fireEvent.click(submit())
    await waitFor(() => expect(sent).toHaveLength(1))
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(sent[0].signal?.aborted).toBe(true))
  })
})
