import { Badge } from "@/components/ui/badge"
import { isLlmKind, LLM_SUFFIX, protocolColor } from "@/lib/protocols"
import { cn } from "cn"

/** Small "LLM" tag marking an LLM-backed protocol kind (SSH-LLM, …). */
export function LlmTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-[4px] bg-violet-500/15 px-1 py-px font-mono text-[9px] leading-none font-semibold tracking-wide text-violet-700 dark:text-violet-300",
        className,
      )}
    >
      LLM
    </span>
  )
}

/**
 * A protocol kind as text: "SSH", or for LLM-backed services the base protocol followed
 * by an LLM tag. The text content stays "SSH-LLM" (the hyphen is visually hidden).
 */
export function KindLabel({ kind, className }: { kind: string; className?: string }) {
  const k = String(kind ?? "")
  if (!isLlmKind(k)) return <span className={className}>{k}</span>
  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {k.slice(0, -LLM_SUFFIX.length)}
      <span className="sr-only">-</span>
      <LlmTag />
    </span>
  )
}

export function ProtocolBadge({ protocol }: { protocol: string }) {
  return (
    <Badge variant="outline" className="gap-1.5 font-mono text-[11px] uppercase">
      <span className="size-2 rounded-full" style={{ background: protocolColor(protocol) }} aria-hidden />
      <KindLabel kind={protocol} />
    </Badge>
  )
}
