import { useCallback, useEffect, useRef, useState } from "react"

const SHOWN_MS = 1500

/** Whether something was copied just now, and what to call when it was. */
export function useCopied(): [copied: boolean, showCopied: () => void] {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(timer.current)
    }
  }, [])
  const showCopied = useCallback(() => {
    // The clipboard can answer after the button is gone.
    if (!mounted.current) return
    clearTimeout(timer.current)
    setCopied(true)
    timer.current = setTimeout(() => setCopied(false), SHOWN_MS)
  }, [])
  return [copied, showCopied]
}
