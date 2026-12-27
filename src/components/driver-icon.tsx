import type { DriverId } from "@/lib/threads/automation-report"
import { cn } from "cn"

// Icons of our own, one per driver, drawn like the other icons: no third-party logos.
const SHAPES: Record<DriverId, React.ReactNode> = {
  // A person
  human: <><circle cx="12" cy="7.5" r="4" /><path d="M4 21c.5-4.7 3.6-7 8-7s7.5 2.3 8 7" /></>,
  // A gear
  script: <><circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="2.25" /><path d="M12 5.5v-3M12 21.5v-3M5.5 12h-3M21.5 12h-3M7.4 7.4 5.3 5.3M18.7 18.7l-2.1-2.1M7.4 16.6l-2.1 2.1M18.7 5.3l-2.1 2.1" /></>,
  // A robot's head
  llm_agent: <><rect x="4" y="8" width="16" height="12" rx="3.5" /><path d="M12 8V4.5M9 13v2M15 13v2M1.5 13v3M22.5 13v3" /><circle cx="12" cy="3" r="1.25" /></>,
  // A question mark
  unknown: <><circle cx="12" cy="12" r="9.5" /><path d="M9.2 9.4a2.9 2.9 0 1 1 4.3 2.6c-1 .6-1.5 1.2-1.5 2.2M12 17.4v.1" /></>,
}

export function DriverIcon({ id, className }: { id: DriverId; className?: string }) {
  return (
    <svg data-icon-for={id} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn("size-3 shrink-0", id === "unknown" && "text-muted-foreground", className)}>
      {SHAPES[id]}
    </svg>
  )
}
