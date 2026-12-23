// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LiveProvider } from "@/components/live"
import { saveVoiceSettings, VoiceAlertsControl, VoiceAlertsEngine } from "@/components/voice-alerts"
import { SidebarProvider } from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DEFAULT_VOICE_SETTINGS, VOICE_STORAGE_KEY } from "@/lib/voice"
import { BINARY, SCRIPT, evilEvent } from "./payloads"

// Voice alerts in the browser: default off, speechSynthesis only, templated text, rate limit.

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))

class FakeEventSource {
  static CLOSED = 2
  static last: FakeEventSource | null = null
  readyState = 1
  onerror: (() => void) | null = null
  private handlers = new Map<string, ((m: MessageEvent<string>) => void)[]>()
  constructor(public url: string) {
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn])
  }
  emit(type: string, data: unknown) {
    for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) } as MessageEvent<string>)
  }
  close() {
    this.readyState = 2
  }
}

class FakeUtterance {
  lang = ""
  volume = 1
  rate = 1
  pitch = 1
  voice: { voiceURI: string } | null = null
  constructor(public text: string) {}
}

const VOICES = [
  { voiceURI: "local-en", name: "Example Local", lang: "en-GB", localService: true },
  { voiceURI: "online-fr", name: "Example Online", lang: "fr-FR", localService: false },
]

let spoken: FakeUtterance[] = []
const synth = { speaking: false, pending: false, speak: vi.fn((u: FakeUtterance) => spoken.push(u)), cancel: vi.fn() }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  spoken = []
  synth.speak.mockClear()
  synth.cancel.mockClear()
  localStorage.clear()
  saveVoiceSettings(DEFAULT_VOICE_SETTINGS)
  localStorage.clear()
  vi.stubGlobal("EventSource", FakeEventSource)
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance)
  vi.stubGlobal("speechSynthesis", synth)
  // No network at all: voice alerts must not fetch anything.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function mount() {
  const r = render(
    <TooltipProvider>
      <SidebarProvider>
        <LiveProvider>
          <VoiceAlertsControl />
          <VoiceAlertsEngine />
        </LiveProvider>
      </SidebarProvider>
    </TooltipProvider>,
  )
  const es = FakeEventSource.last!
  act(() => es.emit("status", { state: "connected" }))
  return { ...r, es }
}

const attack = (over = {}) => ({
  event: { ...evilEvent({ Command: `sudo ${SCRIPT}`, User: BINARY, SourceIp: "203.0.113.66" }), Status: "Start", Kind: "SSH", ...over },
  geo: { country: "DE", countryName: SCRIPT },
})

describe("voice alerts in the browser", () => {
  it("are off by default: nothing is spoken and nothing is fetched", async () => {
    const { es, container } = mount()
    expect(container.querySelector("[data-voice-state]")?.getAttribute("data-voice-state")).toBe("off")
    act(() => es.emit("event", attack()))
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(synth.speak).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(localStorage.getItem(VOICE_STORAGE_KEY)).toBeNull()
  })

  it("when on, speak templated text only, at most once per 5 s, coalescing bursts", async () => {
    const { es } = mount()
    act(() => saveVoiceSettings({ ...DEFAULT_VOICE_SETTINGS, enabled: true, volume: 0.4 }))
    act(() => es.emit("event", attack({ Status: "Start", Command: "" })))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(spoken.map((u) => u.text)).toEqual(["New SSH session from Germany"])
    expect(spoken[0].volume).toBe(0.4)
    expect(spoken[0].lang).toBe("en-US")
    for (let i = 0; i < 4; i++) act(() => es.emit("event", attack({ Status: "Start", Command: "" })))
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(spoken).toHaveLength(1)
    await act(() => vi.advanceTimersByTimeAsync(1_100))
    expect(spoken.map((u) => u.text)).toEqual(["New SSH session from Germany", "4 new sessions"])
    // An attack that trips several triggers: the most urgent first, then the rest, 5 s apart.
    act(() => es.emit("event", attack()))
    await act(() => vi.advanceTimersByTimeAsync(10_100))
    expect(spoken.slice(2).map((u) => u.text)).toEqual(["Privilege escalation attempt on SSH", "New SSH session from Germany"])
    for (const u of spoken) {
      expect(u.text).not.toContain("<")
      expect(u.text).not.toContain("203.0.113.66")
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it("speak the operator's text with the chosen preset and voice, never the event's own text", async () => {
    vi.stubGlobal("speechSynthesis", { ...synth, getVoices: () => VOICES })
    const { es } = mount()
    act(() =>
      saveVoiceSettings({ ...DEFAULT_VOICE_SETTINGS, enabled: true, preset: "urgent", voice: "local-en", custom: { ...DEFAULT_VOICE_SETTINGS.custom, session: "Visitor on {protocol} from {country}" } }),
    )
    act(() => es.emit("event", attack({ Command: "" })))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(spoken).toMatchObject([{ text: "Visitor on SSH from Germany", rate: 1.25, pitch: 1.2, lang: "en-GB", voice: { voiceURI: "local-en" } }])
    // A voice this browser doesn't have: its default, in the UI language.
    act(() => saveVoiceSettings({ ...DEFAULT_VOICE_SETTINGS, enabled: true, voice: "gone" }))
    act(() => es.emit("event", attack({ Command: "" })))
    await act(() => vi.advanceTimersByTimeAsync(5_100))
    expect(spoken[1]).toMatchObject({ text: "New SSH session from Germany", lang: "en-US", voice: null, rate: 1 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("offer presets, voices and a custom text that is saved only while valid", async () => {
    let list: typeof VOICES = []
    let changed = () => {}
    vi.stubGlobal("speechSynthesis", { ...synth, getVoices: () => list, addEventListener: (_: string, fn: () => void) => (changed = fn), removeEventListener: () => {} })
    mount()
    const saved = () => JSON.parse(localStorage.getItem(VOICE_STORAGE_KEY)!)
    await act(async () => fireEvent.click(document.querySelector("[data-voice-state]")!))
    fireEvent.change(screen.getByLabelText("Style"), { target: { value: "quiet" } })
    expect(saved()).toMatchObject({ enabled: false, preset: "quiet", volume: 0.4 })
    // Voices that arrive late.
    expect(screen.queryByText(/Example Local/)).toBeNull()
    list = VOICES
    act(() => changed())
    fireEvent.change(screen.getByLabelText("Voice"), { target: { value: "online-fr" } })
    expect(saved().voice).toBe("online-fr")
    expect(screen.getByText(/browser vendor's service/)).toBeTruthy()

    const input = screen.getByLabelText("New session", { selector: "input[type=text], input:not([type])" })
    const button = screen.getByRole("button", { name: "Speak custom text: New session", hidden: true }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.change(input, { target: { value: "{n} on {protocol} from {country}" } })
    expect(saved().custom.session).toBe("{n} on {protocol} from {country}")
    fireEvent.click(button)
    expect(spoken).toMatchObject([{ text: "3 on SSH from Germany", rate: 0.9, volume: 0.4, voice: { voiceURI: "online-fr" } }])
    fireEvent.change(input, { target: { value: "{command}" } })
    expect(button.disabled).toBe(true)
    expect(screen.getByRole("alert", { hidden: true }).textContent).toContain("placeholders")
    expect(saved().custom.session).toBe("{n} on {protocol} from {country}")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("respect the trigger checkboxes and mute", async () => {
    const { es } = mount()
    act(() => saveVoiceSettings({ ...DEFAULT_VOICE_SETTINGS, enabled: true, triggers: { session: false, privesc: true, fileDrop: true, canary: true } }))
    act(() => es.emit("event", attack({ Command: "" })))
    await act(() => vi.advanceTimersByTimeAsync(6_000))
    expect(spoken).toHaveLength(0)
    act(() => saveVoiceSettings({ ...DEFAULT_VOICE_SETTINGS, enabled: true, muted: true }))
    expect(synth.cancel).toHaveBeenCalled()
    act(() => es.emit("event", attack()))
    await act(() => vi.advanceTimersByTimeAsync(6_000))
    expect(spoken).toHaveLength(0)
  })
})
