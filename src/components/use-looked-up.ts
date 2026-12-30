"use client"

import { useState } from "react"
import { useApi } from "@/lib/fetcher"

const WAIT_MS = 10_000
/** In one request, so that its URL doesn't get too long. The rest has its turn when the page loads again. */
const MAX_VALUES = 100

type By<T> = Record<string, T>
/** The one way to read what is known of a value: a source in the log can be any text, "constructor" too. */
export const lookedUp =<T>(all: By<T> | undefined, value: string): T | undefined => (all && Object.hasOwn(all, value) ? all[value] : undefined)

/**
 * What another service knows about the values of a page: what came with the page (`given`), and what was
 * looked up since. The page doesn't wait for it. `urlOf`: where the values that are missing are read.
 */
export function useLookedUp<T>(
  given: By<T> | undefined,
  { urlOf, foundIn, isMissing }: { urlOf: (values: string[]) => string; foundIn: (answer: object) => By<T> | undefined; isMissing: (known: T) => boolean },
): (value: string) => T | undefined {
  const missing = Object.keys(given ?? {}).filter((v) => isMissing(given![v])).slice(0, MAX_VALUES)
  const url = missing.length ? urlOf(missing) : null
  const [doneFor, setDoneFor] = useState<string | null>(null)
  const { data } = useApi<object>(url, doneFor === url ? 0 : WAIT_MS)
  const found = data ? foundIn(data) : undefined
  const isDone = (known: T | undefined) => known !== undefined && !isMissing(known)
  if (url && found && doneFor !== url && missing.every((v) => isDone(lookedUp(found, v)))) setDoneFor(url)
  return (value) => (missing.includes(value) ? lookedUp(found, value) : undefined) ?? lookedUp(given, value)
}
