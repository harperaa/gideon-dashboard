import { cn } from "cn"

export const toggled = <T extends string>(list: readonly T[], id: T): T[] => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])

/** A filter that is on or off, usually with the number of sessions it would leave. */
export function FilterChip({ on, onToggle, title, children }: { on: boolean; onToggle: () => void; title?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={onToggle}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
        on && "border-primary bg-primary text-primary-foreground hover:bg-primary/85",
      )}
    >
      {children}
    </button>
  )
}
