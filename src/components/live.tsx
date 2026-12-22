"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { useT } from "@/components/i18n"
import { useSearchQuery, withSearch } from "@/components/search"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { LiveEvent, LiveState, LiveStatus } from "@/lib/live"
import { cn } from "cn"

// Live events in the browser: one EventSource per tab to /api/live (the server shares a
// single upstream connection between all of them). While the stream isn't connected,
// pages keep polling exactly as before; `useLive()` tells them which mode they're in.

type Listener = (e: LiveEvent) => void

interface LiveContext {
  status: LiveStatus
  subscribe: (fn: Listener) => () => void
}

// Outside the provider (and in tests) everything behaves as with the stream off.
const Ctx = createContext<LiveContext>({ status: { state: "off" }, subscribe: () => () => {} })

/** How long to wait before opening a new stream after the server refused one (e.g. the stream cap). */
const REOPEN_MS = 30_000

export function LiveProvider({ children }: { children: React.ReactNode }) {
  const q = useSearchQuery()
  const [status, setStatus] = useState<LiveStatus>({ state: "off" })
  const listeners = useRef(new Set<Listener>())
  const subscribe = useCallback((fn: Listener) => {
    listeners.current.add(fn)
    return () => {
      listeners.current.delete(fn)
    }
  }, [])
  const ctx = useMemo(() => ({ status, subscribe }), [status, subscribe])

  useEffect(() => {
    if (typeof EventSource === "undefined") return
    let source: EventSource | null = null
    let reopen: ReturnType<typeof setTimeout> | undefined
    let last: LiveState = "off"
    const set = (s: LiveStatus) => {
      last = s.state
      setStatus(s)
    }
    const open = () => {
      // The search is applied on the server, which can also match it against the IPs' locations.
      source = new EventSource(withSearch("/api/live", q))
      source.addEventListener("status", (m) => {
        try {
          const s = JSON.parse((m as MessageEvent<string>).data) as LiveStatus
          if (typeof s?.state === "string") set(s)
        } catch {
          // ignore a malformed frame
        }
      })
      source.addEventListener("event", (m) => {
        let e: LiveEvent
        try {
          e = JSON.parse((m as MessageEvent<string>).data) as LiveEvent
        } catch {
          return
        }
        if (!e?.event || typeof e.event !== "object") return
        for (const fn of listeners.current) {
          try {
            fn(e)
          } catch {
            // one failing consumer must not starve the others
          }
        }
      })
      source.onerror = () => {
        if (!source) return
        // "off" ends the stream on purpose; the browser checks back after the server's retry delay.
        if (source.readyState === EventSource.CLOSED) {
          // Refused outright (e.g. too many streams): the browser won't retry on its own.
          source.close()
          source = null
          if (last !== "off") set({ state: "reconnecting", retryAt: Date.now() + REOPEN_MS })
          reopen = setTimeout(open, REOPEN_MS)
        } else if (last !== "off") {
          set({ state: "reconnecting" })
        }
      }
    }
    open()
    return () => {
      clearTimeout(reopen)
      source?.close()
      source = null
    }
  }, [q])

  return <Ctx.Provider value={ctx}>{children}</Ctx.Provider>
}

export function useLiveStatus(): LiveStatus {
  return useContext(Ctx).status
}

/** True while live events are streaming; pages then stop (or slow) their polling. */
export function useLive(): boolean {
  return useContext(Ctx).status.state === "connected"
}

/** Calls `fn` for every live event (already limited to the global search). */
export function useLiveEvents(fn: Listener) {
  const { subscribe } = useContext(Ctx)
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  useEffect(() => subscribe((e) => ref.current(e)), [subscribe])
}

const LOOK: Record<LiveState, { label: string; tip: string; dot: string; ping?: boolean }> = {
  connected: { label: "实时", tip: "实时事件已连接，新事件即时显示", dot: "bg-chart-3", ping: true },
  connecting: { label: "连接中", tip: "正在连接实时事件流；期间页面按原方式定时刷新", dot: "bg-chart-2" },
  reconnecting: { label: "重连中", tip: "实时事件流已断开，正在重连；期间页面按原方式定时刷新", dot: "bg-chart-2" },
  unauthorized: { label: "未开启", tip: "实时事件认证失败（令牌无效）；页面按原方式定时刷新", dot: "bg-destructive" },
  misconfigured: { label: "未开启", tip: "实时事件配置有误；页面按原方式定时刷新", dot: "bg-destructive" },
  off: { label: "未开启", tip: "未配置实时事件；页面按原方式定时刷新", dot: "bg-muted-foreground/50" },
}

/** Header badge: Live / Reconnecting / Off, with the reason in a tooltip. */
export function LiveIndicator({ className }: { className?: string }) {
  const t = useT()
  const { state } = useLiveStatus()
  const look = LOOK[state] ?? LOOK.off
  return (
    <Tooltip>
      <TooltipTrigger
        type="button"
        className={cn("inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs text-muted-foreground", className)}
        aria-label={[t("实时事件"), t(look.label), t(look.tip)].join(": ")}
        data-live-state={state}
      >
        <span className="relative flex size-2">
          {look.ping && <span className="absolute inline-flex size-full animate-ping rounded-full bg-chart-3 opacity-60 motion-reduce:hidden" />}
          <span className={cn("relative inline-flex size-2 rounded-full", look.dot)} />
        </span>
        <span className="hidden sm:inline">{t(look.label)}</span>
      </TooltipTrigger>
      <TooltipContent>{t(look.tip)}</TooltipContent>
    </Tooltip>
  )
}
