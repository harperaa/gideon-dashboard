"use client"

import { useRef, useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

/** Events in the popup are React children of the trigger, which may be in a clickable row. */
const stop = (e: React.SyntheticEvent) => e.stopPropagation()

/**
 * A label that explains itself: `card` opens on hover, keyboard focus or tap, and links in it
 * can be reached with Tab. `slot` and `cardSlot` name the two parts, `name` is for screen readers.
 */
export function HoverCard({ slot, cardSlot, name, card, className, cardClassName, children }: {
  slot: string
  cardSlot: string
  name: string
  card: React.ReactNode
  className?: string
  cardClassName?: string
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  // Closing with the focus in the card gives it back to the label, which must not open it again.
  const popup = useRef<HTMLDivElement>(null)
  const returning = useRef(false)
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        returning.current = !next && !!popup.current?.contains(document.activeElement)
        setOpen(next)
      }}
    >
      <PopoverTrigger
        data-slot={slot}
        openOnHover
        delay={150}
        closeDelay={150}
        aria-label={name}
        onClick={stop}
        onFocus={(e) => {
          if (!returning.current && e.currentTarget.matches(":focus-visible")) setOpen(true)
          returning.current = false
        }}
        className={className}
      >
        {children}
      </PopoverTrigger>
      <PopoverContent ref={popup} data-slot={cardSlot} side="top" initialFocus={false} onClick={stop} className={cardClassName}>
        {card}
      </PopoverContent>
    </Popover>
  )
}
