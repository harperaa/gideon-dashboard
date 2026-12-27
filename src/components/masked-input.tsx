"use client"

import { createContext, useContext, useRef, useState, type FocusEvent } from "react"
import { EyeIcon, EyeOffIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { useT } from "@/components/i18n"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { api } from "@/lib/fetcher"
import { canReveal, isMasked, LOCKED, shown } from "@/lib/mask"
import { cn } from "@/lib/utils"

/** Changes with every save: a field then no longer goes back to the value from before it. */
export const SavedContext = createContext(0)

/** The real value of a masked text, until the element with `bind` loses the focus. */
export function useReveal() {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const [value, setValue] = useState<string | null>(null)
  const hide = () => setValue(null)
  return {
    value,
    hide,
    /** The field gets the focus at once, so that leaving it always hides the value again. */
    show: async (text: string, field: HTMLElement | null) => {
      field?.focus()
      try {
        const r = await api<{ value: string }>("/api/config/reveal", { method: "POST", body: JSON.stringify({ text }) })
        if (box.current?.contains(document.activeElement)) setValue(r.value)
      } catch (e) {
        toast.error(t("无法显示实际值"), { description: t((e as Error).message) })
      }
    },
    bind: {
      ref: box,
      onBlur: (e: FocusEvent) => {
        if (!box.current?.contains(e.relatedTarget)) hide()
      },
    },
  }
}

export function RevealButton({ pressed, onClick, className }: { pressed: boolean; onClick: () => void; className?: string }) {
  const t = useT()
  const label = t(pressed ? "隐藏实际值" : "显示实际值")
  return (
    <Button type="button" variant="ghost" size="icon-xs" className={className} aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
      {pressed ? <EyeOffIcon /> : <EyeIcon />}
    </Button>
  )
}

interface Props {
  id?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: string
  className?: string
  disabled?: boolean
  "aria-label"?: string
  "aria-invalid"?: boolean
  /** Makes it a text area. */
  rows?: number
}

/**
 * An input whose value can be masked. It is then empty, with the mask as the placeholder:
 * typing replaces the value, and an empty field keeps the stored one.
 */
export function MaskedInput({ value, onChange, placeholder, className, rows, ...props }: Props) {
  const t = useT()
  const epoch = useContext(SavedContext)
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const reveal = useReveal()
  // `stored` is the masked value to go back to; `last` tells changes from outside from the own ones.
  const [state, setState] = useState({ stored: isMasked(value) ? value : null, last: value, epoch })
  let { stored } = state
  if (value !== state.last || epoch !== state.epoch) {
    stored = isMasked(value) ? value : null
    setState({ stored, last: value, epoch })
    if (reveal.value !== null) reveal.hide()
  }

  const change = (next: string, keep: string | null) => {
    setState({ stored: keep, last: next, epoch })
    reveal.hide()
    onChange(next)
  }
  const masked = isMasked(value)
  const mask = stored?.startsWith(LOCKED) && shown(stored) === "••••" ? t("•••• 已设置") : shown(stored ?? "")
  const inputProps = {
    ...props,
    ref: field,
    value: masked ? (reveal.value ?? "") : value,
    placeholder: stored === null ? placeholder : mask,
    spellCheck: stored === null ? undefined : false,
    onChange: (e: { target: { value: string } }) => change(e.target.value === "" && stored !== null ? stored : e.target.value, stored),
    className: cn(className, stored !== null && "pr-14 placeholder:text-foreground/80"),
  }
  const control = rows === undefined ? <Input {...inputProps} /> : <Textarea {...inputProps} rows={rows} />
  return (
    <div {...reveal.bind} className="relative min-w-0 flex-1">
      {control}
      {stored !== null && !props.disabled && (
        <div className={cn("absolute right-1 flex", rows === undefined ? "inset-y-0 items-center" : "top-1")}>
          {masked && canReveal(value) && (
            <RevealButton pressed={reveal.value !== null} onClick={() => (reveal.value === null ? void reveal.show(value, field.current) : reveal.hide())} />
          )}
          <Button type="button" variant="ghost" size="icon-xs" aria-label={t("清空此字段")} title={t("清空此字段")} onClick={() => change("", null)}>
            <XIcon />
          </Button>
        </div>
      )}
    </div>
  )
}
