"use client"

import { useEffect, useRef, useSyncExternalStore } from "react"
import { Volume2Icon, VolumeOffIcon, VolumeXIcon } from "lucide-react"
import { useLang, useLocale, useT } from "@/components/i18n"
import { useLiveEvents, useLiveStatus } from "@/components/live"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { Switch } from "@/components/ui/switch"
import { localeOf, type Lang, type T } from "@/lib/i18n"
import type { LiveEvent } from "@/lib/live"
import {
  classifyVoice,
  DEFAULT_VOICE_SETTINGS,
  parseVoiceSettings,
  regionNamer,
  VOICE_STORAGE_KEY,
  VOICE_TRIGGERS,
  voiceHit,
  VoiceQueue,
  voiceText,
  type VoiceSettings,
  type VoiceTrigger,
} from "@/lib/voice"

// Voice alerts in the browser: settings saved in localStorage (off by default), one
// engine per tab that turns live events into templated speech via speechSynthesis.

// ---- Settings store ----

const listeners = new Set<() => void>()
/** Used when localStorage is unavailable (private mode, blocked storage). */
let memory: string | null = null
let cache: { raw: string | null; value: VoiceSettings } | null = null

function readRaw(): string | null {
  try {
    return localStorage.getItem(VOICE_STORAGE_KEY) ?? memory
  } catch {
    return memory
  }
}

function snapshot(): VoiceSettings {
  const raw = readRaw()
  if (!cache || cache.raw !== raw) cache = { raw, value: parseVoiceSettings(raw) }
  return cache.value
}

function subscribe(cb: () => void) {
  listeners.add(cb)
  // Another tab changed the settings.
  const onStorage = (e: StorageEvent) => e.key === VOICE_STORAGE_KEY && cb()
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(cb)
    window.removeEventListener("storage", onStorage)
  }
}

export function saveVoiceSettings(next: VoiceSettings) {
  const raw = JSON.stringify(next)
  memory = raw
  try {
    localStorage.setItem(VOICE_STORAGE_KEY, raw)
  } catch {
    // kept in memory for this page
  }
  for (const cb of listeners) cb()
}

export function useVoiceSettings(): [VoiceSettings, (patch: Partial<VoiceSettings>) => void] {
  const s = useSyncExternalStore(subscribe, snapshot, () => DEFAULT_VOICE_SETTINGS)
  return [s, (patch) => saveVoiceSettings({ ...snapshot(), ...patch })]
}

const noop = () => () => {}
/** Whether this browser has speech synthesis at all. */
function useSpeechSupported() {
  return useSyncExternalStore(
    noop,
    () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined",
    () => false,
  )
}

function speak(text: string, volume: number, locale: string) {
  const u = new SpeechSynthesisUtterance(text)
  u.lang = locale
  u.volume = Math.min(1, Math.max(0, volume))
  window.speechSynthesis.speak(u)
}

// ---- Engine ----

interface EngineContext {
  settings: VoiceSettings
  t: T
  lang: Lang
}

/**
 * The speaking loop: queue hits, and speak at most one utterance per gap, waiting for
 * the previous sentence to finish rather than talking over it.
 */
function createEngine(ctx: () => EngineContext) {
  const queue = new VoiceQueue()
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (at: number) => {
    if (timer !== undefined) return
    timer = setTimeout(flush, Math.max(0, at - Date.now()))
  }
  function flush() {
    timer = undefined
    const now = Date.now()
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) return schedule(now + 1000)
    const u = queue.take(now)
    if (u) {
      const { settings, t, lang } = ctx()
      const locale = localeOf(lang)
      speak(voiceText(u, t, regionNamer(locale)), settings.volume, locale)
    }
    const due = queue.dueAt()
    if (due !== null) schedule(due)
  }
  return {
    /** Queues the alerts a live event triggers under the current settings. */
    onEvent(e: LiveEvent) {
      const { settings } = ctx()
      const now = Date.now()
      let added = false
      for (const trigger of classifyVoice(e)) {
        if (!settings.triggers[trigger]) continue
        queue.add(voiceHit(trigger, e), now)
        added = true
      }
      if (added) schedule(queue.dueAt() ?? now)
    },
    /** Drops whatever waits and stops speech in progress. */
    reset() {
      queue.clear()
      clearTimeout(timer)
      timer = undefined
      window.speechSynthesis.cancel()
    },
    dispose() {
      clearTimeout(timer)
      timer = undefined
    },
  }
}

/** Turns live events into spoken alerts; mount once (in the root layout). */
export function VoiceAlertsEngine() {
  const [settings] = useVoiceSettings()
  const supported = useSpeechSupported()
  const t = useT()
  const lang = useLang()
  const active = supported && settings.enabled && !settings.muted
  // The latest settings and translator, read by the engine's timers.
  const ctx = useRef<EngineContext>({ settings, t, lang })
  useEffect(() => {
    ctx.current = { settings, t, lang }
  })
  const engine = useRef<ReturnType<typeof createEngine> | null>(null)
  useEffect(() => {
    if (!active) return
    const e = createEngine(() => ctx.current)
    engine.current = e
    // Turning it off or muting drops whatever was waiting, and stops speech in progress.
    return () => {
      e.reset()
      if (engine.current === e) engine.current = null
    }
  }, [active])

  useLiveEvents((e) => engine.current?.onEvent(e))
  return null
}

// ---- Controls (sidebar footer) ----

const TRIGGER_LABELS: Record<VoiceTrigger, { label: string; hint: string }> = {
  session: { label: "新会话", hint: "攻击者开始一个新会话时" },
  privesc: { label: "提权尝试", hint: "命令中出现 su、sudo、chmod +s、passwd 等" },
  fileDrop: { label: "文件投放", hint: "wget、curl、tftp、scp 等下载命令" },
}

export function VoiceAlertsControl() {
  const t = useT()
  const locale = useLocale()
  const [s, update] = useVoiceSettings()
  const supported = useSpeechSupported()
  const live = useLiveStatus().state === "connected"
  const Icon = !s.enabled ? VolumeOffIcon : s.muted ? VolumeXIcon : Volume2Icon
  const state = !s.enabled ? t("未开启") : s.muted ? t("已静音") : t("已开启")
  const test = () => speak(t("语音提醒测试：新的 {protocol} 会话", { protocol: "SSH" }), s.volume, locale)

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Popover>
          <PopoverTrigger render={<SidebarMenuButton aria-label={[t("语音提醒"), state].join(": ")} data-voice-state={!s.enabled ? "off" : s.muted ? "muted" : "on"} />}>
            <Icon />
            <span>{t("语音提醒")}</span>
            <span className="ml-auto text-xs text-muted-foreground">{state}</span>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="grid gap-3">
            <div className="grid gap-1">
              <PopoverTitle>{t("语音提醒")}</PopoverTitle>
              <PopoverDescription>{t("用浏览器自带的语音朗读实时事件提醒，只读固定模板，不朗读命令、用户名或 IP。")}</PopoverDescription>
            </div>
            {!supported ? (
              <p className="text-xs text-destructive">{t("此浏览器不支持语音合成")}</p>
            ) : (
              <>
                <label className="flex items-center justify-between gap-3 text-sm">
                  {t("启用语音提醒")}
                  <Switch checked={s.enabled} onCheckedChange={(v) => update({ enabled: v })} aria-label={t("启用语音提醒")} />
                </label>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="icon-sm"
                    onClick={() => update({ muted: !s.muted })}
                    aria-pressed={s.muted}
                    aria-label={s.muted ? t("取消静音") : t("静音")}
                    title={s.muted ? t("取消静音") : t("静音")}
                  >
                    {s.muted ? <VolumeXIcon /> : <Volume2Icon />}
                  </Button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={Math.round(s.volume * 100)}
                    onChange={(e) => update({ volume: Number(e.target.value) / 100 })}
                    aria-label={t("音量")}
                    className="h-1.5 flex-1 cursor-pointer accent-primary"
                  />
                  <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{Math.round(s.volume * 100)}%</span>
                </div>
                <fieldset className="grid gap-1.5">
                  <legend className="mb-1 text-xs font-medium text-muted-foreground">{t("提醒内容")}</legend>
                  {VOICE_TRIGGERS.map((k) => (
                    <label key={k} className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-3.5 accent-primary"
                        checked={s.triggers[k]}
                        onChange={(e) => update({ triggers: { ...s.triggers, [k]: e.target.checked } })}
                      />
                      <span className="grid">
                        {t(TRIGGER_LABELS[k].label)}
                        <span className="text-xs text-muted-foreground">{t(TRIGGER_LABELS[k].hint)}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <div className="flex items-center justify-between gap-2">
                  <Button variant="outline" size="sm" onClick={test}>
                    {t("测试语音")}
                  </Button>
                  {s.enabled && !live && <span className="text-xs text-muted-foreground">{t("实时事件未连接，暂无提醒")}</span>}
                </div>
                <p className="text-[11px] text-muted-foreground">{t("每 5 秒最多播报一次，短时间内的多个事件会合并播报。设置只保存在此浏览器。")}</p>
              </>
            )}
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
