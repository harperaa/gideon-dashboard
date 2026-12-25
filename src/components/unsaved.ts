"use client"

import { useEffect, useId, useSyncExternalStore } from "react"

// What on the open page has edits that are not saved, so that a restart can warn about them.

let entries: ReadonlyMap<string, string> = new Map()
const listeners = new Set<() => void>()

function set(id: string, label: string | null) {
  const next = new Map(entries)
  if (label === null) next.delete(id)
  else next.set(id, label)
  entries = next
  for (const cb of listeners) cb()
}

const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
const NONE: ReadonlyMap<string, string> = new Map()

/** Asks before the page is closed while there are unsaved edits. `label` names them for the warning before a restart. */
export function useUnsaved(dirty: boolean, label: string) {
  const id = useId()
  useEffect(() => {
    if (!dirty) return
    set(id, label)
    const h = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener("beforeunload", h)
    return () => {
      set(id, null)
      window.removeEventListener("beforeunload", h)
    }
  }, [dirty, id, label])
}

/** The labels of everything unsaved on the page. */
export function useUnsavedLabels(): string[] {
  return [...useSyncExternalStore(subscribe, () => entries, () => NONE).values()]
}
