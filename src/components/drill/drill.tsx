"use client"

import { createContext, useCallback, useContext, useMemo, useState } from "react"
import { ArrowLeftIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { useT } from "@/components/i18n"
import type { GideonEvent } from "@/lib/types"
import { EventPanel } from "./event-panel"
import { IpPanel } from "./ip-panel"
import { SessionPanel } from "./session-panel"

export type Drill = { kind: "ip"; ip: string } | { kind: "session"; id: string } | { kind: "event"; event: GideonEvent }

export interface DrillApi {
  openIp: (ip: string) => void
  openSession: (id: string) => void
  openEvent: (event: GideonEvent) => void
  close: () => void
}

const DrillContext = createContext<DrillApi | null>(null)

/** Opens IP / session / event drill-downs in one side drawer with a back stack. */
export function useDrill(): DrillApi {
  const ctx = useContext(DrillContext)
  if (!ctx) throw new Error("useDrill outside DrillProvider")
  return ctx
}

/**
 * Provides the drill-down drawer. Nested providers pass through to the outer one,
 * so pages can include their own (for standalone rendering) without a second drawer.
 */
export function DrillProvider({ children }: { children: React.ReactNode }) {
  const parent = useContext(DrillContext)
  const [stack, setStack] = useState<Drill[]>([])
  const push = useCallback((d: Drill) => setStack((s) => [...s, d].slice(-12)), [])
  const close = useCallback(() => setStack([]), [])
  const api = useMemo<DrillApi>(
    () => ({
      openIp: (ip) => push({ kind: "ip", ip }),
      openSession: (id) => push({ kind: "session", id }),
      openEvent: (event) => push({ kind: "event", event }),
      close,
    }),
    [push, close],
  )
  if (parent) return <>{children}</>
  return (
    <DrillContext.Provider value={api}>
      {children}
      <DrillSheet stack={stack} onBack={() => setStack((s) => s.slice(0, -1))} onClose={close} />
    </DrillContext.Provider>
  )
}

function DrillSheet({ stack, onBack, onClose }: { stack: Drill[]; onBack: () => void; onClose: () => void }) {
  const t = useT()
  const top = stack.at(-1)
  const title = !top ? "" : top.kind === "ip" ? t("攻击者画像") : top.kind === "session" ? t("会话回放") : t("事件详情")
  const subtitle = !top ? "" : top.kind === "ip" ? top.ip : top.kind === "session" ? top.id : top.event.Msg
  return (
    <Sheet open={!!top} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full gap-0 data-[side=right]:sm:max-w-2xl">
        <SheetHeader className="border-b pr-12">
          <div className="flex items-center gap-2">
            {stack.length > 1 && (
              <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label={t("返回")}>
                <ArrowLeftIcon />
              </Button>
            )}
            <div className="min-w-0">
              <SheetTitle>{title}</SheetTitle>
              <SheetDescription className="truncate font-mono text-xs">{subtitle}</SheetDescription>
            </div>
          </div>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto">
          {top?.kind === "ip" && <IpPanel key={top.ip} ip={top.ip} />}
          {top?.kind === "session" && <SessionPanel key={top.id} id={top.id} />}
          {top?.kind === "event" && <EventPanel event={top.event} />}
        </div>
      </SheetContent>
    </Sheet>
  )
}
