import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en"
import { translate } from "@/lib/i18n"
import { DEFAULT_VOICE_SETTINGS } from "@/lib/voice"

// Every UI string of the voice alerts (labels, hints, state names, spoken templates)
// must have an English translation, so nothing shows or is spoken as an untranslated key.

const FILES = ["src/components/voice-alerts.tsx", "src/lib/voice.ts"]
const CJK = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/

/** String literals in a source file (double-quoted, as the translation keys are written). */
function literals(file: string): string[] {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "..", file), "utf8")
  return [...src.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string)
}

describe("voice alerts i18n", () => {
  const keys = FILES.flatMap((f) => literals(f).filter((s) => CJK.test(s)).map((key) => ({ f, key })))

  it("finds the keys it checks: t() calls and the TRIGGER_LABELS table", () => {
    const all = keys.map((k) => k.key)
    // The default (off) state label, trigger labels and hints, and a spoken template.
    for (const k of ["未开启", "已开启", "已静音", "新会话", "攻击者开始一个新会话时", "文件投放", "提权尝试", "{n} 个新会话"]) expect(all).toContain(k)
    expect(keys.length).toBeGreaterThan(30)
  })

  it("translates every Chinese literal in voice-alerts.tsx and voice.ts to English", () => {
    const missing = keys.filter(({ key }) => !Object.hasOwn(en, key) || !en[key])
    expect(missing).toEqual([])
    for (const { key } of keys) expect(CJK.test(translate("en", key, { n: 2, protocol: "SSH", country: "Germany" })), key).toBe(false)
  })

  it("shows the default (off) state in English", () => {
    expect(DEFAULT_VOICE_SETTINGS.enabled).toBe(false)
    expect(translate("en", "未开启")).toBe("Off")
  })
})
