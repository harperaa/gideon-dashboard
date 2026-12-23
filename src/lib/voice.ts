// Voice alerts: short spoken notices for notable live events, through the browser's
// own speechSynthesis (nothing is fetched, no external speech service).
//
// Safety rule: speech is built ONLY from fixed templates, or from a text the operator
// typed in this browser. Either way the values filled in are taken from closed sets (a
// known protocol kind, a validated two-letter country code turned into a name by the
// browser, a count), never from attacker-controlled text such as commands, usernames,
// passwords, paths or IPs.
import { artifactOf, artifactUrls } from "@/lib/artifacts"
import { canaryOf } from "@/lib/canary"
import type { LiveEvent } from "@/lib/live"
import type { T } from "@/lib/i18n"
import { kindOf, PROTOCOL_KINDS } from "@/lib/protocols"

/** What can trigger a voice alert, in priority order (most urgent first). */
export const VOICE_TRIGGERS = ["canary", "privesc", "fileDrop", "session"] as const
export type VoiceTrigger = (typeof VOICE_TRIGGERS)[number]

/** Ways of speaking. Picking one also sets the volume, which can then be adjusted. */
export const VOICE_PRESETS = {
  standard: { rate: 1, pitch: 1, volume: 0.8 },
  urgent: { rate: 1.25, pitch: 1.2, volume: 1 },
  quiet: { rate: 0.9, pitch: 0.9, volume: 0.4 },
} as const
export type VoicePreset = keyof typeof VOICE_PRESETS
export const VOICE_PRESET_NAMES = Object.keys(VOICE_PRESETS) as VoicePreset[]

export interface VoiceSettings {
  /** Off by default: nothing is ever spoken until the user turns it on. */
  enabled: boolean
  muted: boolean
  /** 0–1 */
  volume: number
  triggers: Record<VoiceTrigger, boolean>
  /** Sets rate and pitch. */
  preset: VoicePreset
  /** The voiceURI of a browser voice; "" is the browser's default. */
  voice: string
  /** The operator's own announcement per trigger; "" uses the fixed phrases. */
  custom: Record<VoiceTrigger, string>
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: false,
  muted: false,
  volume: VOICE_PRESETS.standard.volume,
  triggers: { canary: true, privesc: true, fileDrop: true, session: true },
  preset: "standard",
  voice: "",
  custom: { canary: "", privesc: "", fileDrop: "", session: "" },
}

export const VOICE_STORAGE_KEY = "gideon-dashboard.voice-alerts"

// ---- Custom announcement text (typed by the operator) ----

/** The only placeholders a custom text may use. */
export const VOICE_PLACEHOLDERS = ["protocol", "country", "n"] as const
export const MAX_CUSTOM_TEXT = 120
const MAX_VOICE_URI = 200

/** One line of plain text: control and invisible characters and runs of spaces become one space. */
export function cleanCustomText(text: string): string {
  return text.replace(/[\p{C}\s]+/gu, " ").trim()
}

/** Why a custom text can't be used, or null when it can. Any brace outside a known placeholder is refused. */
export function customTextProblem(text: string): "length" | "placeholder" | null {
  if (text.length > MAX_CUSTOM_TEXT) return "length"
  return /[{}]/.test(text.replace(/\{(?:protocol|country|n)\}/g, "")) ? "placeholder" : null
}

function savedCustomText(v: unknown): string {
  return typeof v === "string" && customTextProblem(v) === null ? cleanCustomText(v) : ""
}

/** Reads saved settings; anything missing or malformed falls back to the (off) defaults. */
export function parseVoiceSettings(raw: string | null | undefined): VoiceSettings {
  const d = DEFAULT_VOICE_SETTINGS
  let o: unknown
  try {
    o = raw ? JSON.parse(raw) : null
  } catch {
    o = null
  }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return { ...d, triggers: { ...d.triggers }, custom: { ...d.custom } }
  const r = o as Record<string, unknown>
  const tr = (typeof r.triggers === "object" && r.triggers !== null ? r.triggers : {}) as Record<string, unknown>
  const custom = (typeof r.custom === "object" && r.custom !== null ? r.custom : {}) as Record<string, unknown>
  const vol = typeof r.volume === "number" && Number.isFinite(r.volume) ? Math.min(1, Math.max(0, r.volume)) : d.volume
  return {
    enabled: r.enabled === true,
    muted: r.muted === true,
    volume: vol,
    triggers: Object.fromEntries(VOICE_TRIGGERS.map((k) => [k, typeof tr[k] === "boolean" ? tr[k] : d.triggers[k]])) as VoiceSettings["triggers"],
    preset: VOICE_PRESET_NAMES.find((p) => p === r.preset) ?? d.preset,
    voice: typeof r.voice === "string" && r.voice.length <= MAX_VOICE_URI ? r.voice : d.voice,
    custom: Object.fromEntries(VOICE_TRIGGERS.map((k) => [k, savedCustomText(custom[k])])) as VoiceSettings["custom"],
  }
}

// ---- Trigger classification (literal keyword lists; matched, never spoken) ----

/** Commands that try to gain or change privileges, matched as a command word (any path). */
export const PRIVESC_COMMANDS = ["su", "sudo", "doas", "pkexec", "passwd", "chpasswd", "usermod", "visudo", "setcap"] as const
/** Fragments that mean the same, matched in the whitespace-normalised, lower-case command. */
export const PRIVESC_PHRASES = [
  "chmod +s", "chmod u+s", "chmod g+s", "chmod ug+s", "chmod 4755", "chmod 4777", "chmod 2755", "chmod 6755",
  ">> /etc/sudoers", "> /etc/sudoers",
] as const
/** Commands that fetch a file onto the host, matched as a command word (any path). */
export const DOWNLOAD_COMMANDS = ["wget", "curl", "tftp", "ftp", "sftp", "scp", "rsync", "ftpget", "lwp-download"] as const
/** FTP commands that upload a file. */
export const FTP_UPLOAD_COMMANDS = ["stor", "appe", "stou"] as const

/** Programs that run another command: the word after them is a command too. */
const WRAPPERS = new Set(["sudo", "doas", "busybox", "env", "nohup", "exec", "command", "nice", "xargs", "time", "timeout", "sh", "bash", "dash", "ash", "zsh"])

/**
 * The program names in a shell command line: the first word of each command (after
 * `;`, `|`, `&`, a subshell or backtick), and the word after a wrapper such as sudo or
 * busybox, as basenames. Arguments (e.g. the path in `cat /etc/passwd`) aren't included.
 */
export function commandWords(cmd: string): Set<string> {
  const words = new Set<string>()
  for (const seg of cmd.toLowerCase().split(/[;|&\n\x60()]+|\$\(/)) {
    const toks = seg
      .trim()
      .split(/\s+/)
      .map((t) => t.replace(/^['"{]+|['"}]+$/g, ""))
      .filter(Boolean)
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i]
      // VAR=value prefixes, wrapper options and their numeric arguments.
      if (/^[a-z_][a-z0-9_]*=/.test(tok) || tok.startsWith("-") || /^\d+[smhd]?$/.test(tok)) continue
      const base = tok.slice(tok.lastIndexOf("/") + 1)
      if (!base) break
      words.add(base)
      if (!WRAPPERS.has(base)) break
    }
  }
  return words
}

const hasAny = (words: Set<string>, list: readonly string[]) => list.some((w) => words.has(w))

/** The voice triggers a live event matches (possibly none). */
export function classifyVoice(e: LiveEvent): Set<VoiceTrigger> {
  const out = new Set<VoiceTrigger>()
  const ev = e.event
  if (canaryOf(ev)) out.add("canary")
  if (ev.Status === "Start") out.add("session")
  const cmd = typeof ev.Command === "string" ? ev.Command.slice(0, 4096) : ""
  if (cmd) {
    const words = commandWords(cmd)
    const flat = cmd.toLowerCase().replace(/\s+/g, " ")
    if (hasAny(words, PRIVESC_COMMANDS) || PRIVESC_PHRASES.some((p) => flat.includes(p))) out.add("privesc")
    if (hasAny(words, DOWNLOAD_COMMANDS)) out.add("fileDrop")
    // A captured upload also sends an artifact event, which is the one that counts.
    if (ev.Protocol === "FTP" && hasAny(words, FTP_UPLOAD_COMMANDS) && ev.Metadata?.ftp_upload_captured !== "true") out.add("fileDrop")
  }
  if (artifactOf(ev) || artifactUrls(ev).length) out.add("fileDrop")
  return out
}

// ---- Templating (closed-set values only) ----

/** What a spoken alert may mention: both values come from closed sets, or are absent. */
export interface VoiceHit {
  trigger: VoiceTrigger
  /** A known protocol kind, spoken as e.g. "SSH LLM". */
  kind?: string
  /** A two-letter country code. */
  country?: string
}

/** Reduces an event to what may be spoken about it, dropping anything outside the allowed sets. */
export function voiceHit(trigger: VoiceTrigger, e: LiveEvent): VoiceHit {
  const kind = kindOf(e.event)
  const country = e.geo?.country
  return {
    trigger,
    ...(PROTOCOL_KINDS.includes(kind) ? { kind } : {}),
    ...(typeof country === "string" && /^[A-Z]{2}$/.test(country) ? { country } : {}),
  }
}

/** A protocol kind as spoken: "SSH-LLM" → "SSH LLM"; unknown kinds aren't spoken. */
export function spokenKind(kind: string | undefined): string | undefined {
  return kind && PROTOCOL_KINDS.includes(kind) ? kind.replace("-", " ") : undefined
}

export interface VoiceUtterance {
  trigger: VoiceTrigger
  /** Events coalesced into this utterance. */
  count: number
  /** The first of them, for the single-event wording. */
  hit: VoiceHit
  /** The coalesced events had different protocols / countries. */
  mixedKind?: boolean
  mixedCountry?: boolean
}

/** The spoken name of a validated country code, or undefined. */
function spokenCountry(country: string | undefined, regionName: (code: string) => string | undefined): string | undefined {
  const name = country && /^[A-Z]{2}$/.test(country) ? regionName(country) : undefined
  // Only a plain name from the browser's own region list is used.
  return name && /^[\p{L}\p{M} .\u0027\u2019()-]{1,60}$/u.test(name) ? name : undefined
}

/** Fills an operator's text in one pass, so a filled-in value is never expanded again. */
function customVoiceText(text: string, u: VoiceUtterance, t: T, regionName: (code: string) => string | undefined): string {
  const values: Record<string, string> = {
    protocol: u.mixedKind ? t("多种协议") : (spokenKind(u.hit.kind) ?? t("未知协议")),
    country: u.mixedCountry ? t("多个国家") : (spokenCountry(u.hit.country, regionName) ?? t("未知国家")),
    n: String(u.count),
  }
  return text.replace(/\{(protocol|country|n)\}/g, (_, k: string) => values[k])
}

/**
 * The sentence for an utterance: the operator's `custom` text if there is a usable one,
 * else a fixed phrase in the UI language. `regionName` turns a validated country code
 * into a name (the browser's Intl.DisplayNames); unknown codes are left out.
 */
export function voiceText(u: VoiceUtterance, t: T, regionName: (code: string) => string | undefined, custom = ""): string {
  const own = savedCustomText(custom)
  if (own) return customVoiceText(own, u, t, regionName)
  if (u.count > 1) {
    const n = u.count
    if (u.trigger === "session") return t("{n} 个新会话", { n })
    if (u.trigger === "privesc") return t("{n} 次提权尝试", { n })
    if (u.trigger === "canary") return t("{n} 次诱饵令牌使用", { n })
    return t("{n} 次文件投放尝试", { n })
  }
  const protocol = spokenKind(u.hit.kind)
  const country = spokenCountry(u.hit.country, regionName)
  if (u.trigger === "session") {
    if (protocol && country) return t("来自{country}的新 {protocol} 会话", { protocol, country })
    if (protocol) return t("新的 {protocol} 会话", { protocol })
    if (country) return t("来自{country}的新会话", { country })
    return t("新会话")
  }
  if (u.trigger === "privesc") return protocol ? t("{protocol} 上的提权尝试", { protocol }) : t("提权尝试")
  if (u.trigger === "canary") return protocol ? t("{protocol} 上的诱饵令牌被使用", { protocol }) : t("诱饵令牌被使用")
  return protocol ? t("{protocol} 上的文件投放尝试", { protocol }) : t("文件投放尝试")
}

/** Country code → name via the browser, in the given locale. */
export function regionNamer(locale: string): (code: string) => string | undefined {
  let names: Intl.DisplayNames | null = null
  try {
    names = new Intl.DisplayNames([locale], { type: "region", fallback: "none" })
  } catch {
    names = null
  }
  return (code) => {
    try {
      return names?.of(code) ?? undefined
    } catch {
      return undefined
    }
  }
}

// ---- Rate limiting and coalescing ----

export interface VoiceQueueOptions {
  /** At most one utterance per this many ms. */
  minGapMs?: number
  /** Alerts that waited longer than this are dropped instead of spoken late. */
  maxAgeMs?: number
}

/**
 * Collects hits and hands out at most one utterance every `minGapMs`. Hits of the
 * same trigger that pile up meanwhile are coalesced ("5 new sessions"), so the queue
 * never holds more than one entry per trigger; the most urgent trigger goes first.
 */
export class VoiceQueue {
  private readonly minGapMs: number
  private readonly maxAgeMs: number
  private pending = new Map<VoiceTrigger, Omit<VoiceUtterance, "trigger"> & { since: number }>()
  private last = -Infinity

  constructor(opts: VoiceQueueOptions = {}) {
    this.minGapMs = opts.minGapMs ?? 5_000
    this.maxAgeMs = opts.maxAgeMs ?? 60_000
  }

  /** Entries waiting (at most one per trigger). */
  get size() {
    return this.pending.size
  }

  add(hit: VoiceHit, now: number) {
    const cur = this.pending.get(hit.trigger)
    if (cur) {
      cur.count++
      if (hit.kind !== cur.hit.kind) cur.mixedKind = true
      if (hit.country !== cur.hit.country) cur.mixedCountry = true
    } else this.pending.set(hit.trigger, { count: 1, hit, since: now })
  }

  /** When the next utterance may be taken (epoch ms), or null when nothing waits. */
  dueAt(): number | null {
    return this.pending.size ? Math.max(this.last + this.minGapMs, 0) : null
  }

  /** The utterance due at `now`, if any; taking one starts the next gap. */
  take(now: number): VoiceUtterance | null {
    for (const [k, v] of this.pending) if (now - v.since > this.maxAgeMs) this.pending.delete(k)
    if (!this.pending.size || now - this.last < this.minGapMs) return null
    for (const trigger of VOICE_TRIGGERS) {
      const p = this.pending.get(trigger)
      if (!p) continue
      this.pending.delete(trigger)
      this.last = now
      return { trigger, count: p.count, hit: p.hit, mixedKind: p.mixedKind, mixedCountry: p.mixedCountry }
    }
    return null
  }

  clear() {
    this.pending.clear()
  }
}
