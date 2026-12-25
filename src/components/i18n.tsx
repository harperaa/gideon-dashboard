"use client"

import { useEffect, useMemo, useSyncExternalStore } from "react"
import { DEFAULT_LANG, isLang, localeOf, translator, type Lang } from "@/lib/i18n"

const listeners = new Set<() => void>()

/**
 * The UI is English unless this page load asked otherwise with `?lang=en|zh`. Nothing
 * is persisted, and a stored choice or the browser language is ignored, so nobody can
 * get stuck in another language without a way back: a plain reload is English again.
 */
let current: Lang | null = null

function read(): Lang {
  return current ?? DEFAULT_LANG
}

function subscribe(cb: () => void) {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

export function setLang(lang: Lang) {
  current = lang
  for (const cb of listeners) cb()
}

/** Current UI language: `?lang=` on this page load, else English. */
export function useLang(): Lang {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_LANG)
}

export function useT() {
  const lang = useLang()
  return useMemo(() => translator(lang), [lang])
}

/** The translator for code outside of components. Text made with it does not follow a later language change. */
export const currentT = () => translator(read())

export function useLocale() {
  return localeOf(useLang())
}

/** Keeps <html lang> in step with the UI language; `?lang=en|zh` in the URL sets it. */
export function LangSync() {
  const lang = useLang()
  useEffect(() => {
    const fromUrl = new URLSearchParams(location.search).get("lang")
    if (isLang(fromUrl) && fromUrl !== current) setLang(fromUrl)
  }, [])
  useEffect(() => {
    document.documentElement.lang = localeOf(lang)
  }, [lang])
  return null
}
