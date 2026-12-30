"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { currentT } from "@/components/i18n"
import { linkUrl } from "@/lib/mask-ref"

/** How long a request may take, answer included, unless the caller allows more. */
export const TIMEOUT_MS = 20_000

export interface RequestOptions extends RequestInit {
  /** For work that is slow on the server. */
  timeoutMs?: number
}

/** The server gave no complete answer in time. It may still have done what was asked. */
export class TimeoutError extends Error {
  constructor(ms: number) {
    super(currentT()("服务器在 {n} 秒内没有响应", { n: Math.round(ms / 1000) }))
    this.name = "TimeoutError"
  }
}

/**
 * Sends a request and reads its JSON answer (null when it is not JSON). Always ends:
 * with TimeoutError after `timeoutMs`, or as fetch does when the caller's signal aborts.
 */
export async function request(url: string, { timeoutMs = TIMEOUT_MS, signal, ...init }: RequestOptions = {}): Promise<{ res: Response; body: unknown }> {
  const timeout = AbortSignal.timeout(timeoutMs)
  try {
    const res = await fetch(linkUrl(url), { ...init, cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    const body: unknown = await res.json().catch((e) => {
      if ((e as Error).name === "SyntaxError") return null
      throw e // the connection broke, or the time was up, while reading
    })
    return { res, body }
  } catch (e) {
    if (timeout.aborted && !signal?.aborted) throw new TimeoutError(timeoutMs)
    throw e
  }
}

export async function api<T>(url: string, init?: RequestOptions): Promise<T> {
  const { res, body } = await request(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } })
  if (!res.ok) throw new Error((body as { error?: string } | null)?.error ?? res.statusText)
  return (body ?? {}) as T
}

/** Minimal polling fetch hook (keeps previous data while refreshing). */
export function useApi<T>(url: string | null, intervalMs = 0) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const seq = useRef(0)
  const pending = useRef(false)
  const mounted = useRef(true)

  const reload = useCallback(async () => {
    if (!url || !mounted.current) return
    const id = ++seq.current
    const counts = () => mounted.current && id === seq.current
    pending.current = true
    setLoading(true)
    try {
      const d = await api<T>(url)
      if (counts()) {
        setData(d)
        setError(null)
      }
    } catch (e) {
      if (counts()) setError((e as Error).message)
    } finally {
      if (counts()) {
        pending.current = false
        setLoading(false)
      }
    }
  }, [url])

  // An answer that comes after the component is gone changes nothing.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    const first = setTimeout(reload, 0)
    // A newer request makes the answer of an older one count for nothing. When answers take
    // longer than the interval, none would ever be shown.
    const t = intervalMs ? setInterval(() => !pending.current && void reload(), intervalMs) : undefined
    return () => {
      clearTimeout(first)
      clearInterval(t)
    }
  }, [reload, intervalMs])

  return { data, error, loading, reload, setData }
}
