"use client"

import { createContext, useCallback, useContext, useMemo } from "react"
import { toast } from "sonner"
import { api, useApi } from "@/lib/fetcher"
import type { InvestigationRow, NotebookIndex, NotebookOp } from "@/lib/notebook/types"

export interface NotebookApi {
  /** Null until it has loaded. */
  index: NotebookIndex | null
  error: string | null
  /** Saves one change and reloads the index. A failure is shown; the answer is then null. */
  change: (op: NotebookOp) => Promise<{ id?: string } | null>
}

const NotebookContext = createContext<NotebookApi | null>(null)

/** One copy of the notebook's index for every star, badge and "+" of the page. */
export function NotebookProvider({ children }: { children: React.ReactNode }) {
  const { data, error, reload } = useApi<NotebookIndex>("/api/notebook")
  const change = useCallback(
    async (op: NotebookOp) => {
      try {
        const done = await api<{ id?: string }>("/api/notebook", { method: "POST", body: JSON.stringify(op) })
        await reload()
        return done
      } catch (e) {
        toast.error((e as Error).message)
        return null
      }
    },
    [reload],
  )
  const value = useMemo(() => ({ index: data, error, change }), [data, error, change])
  return <NotebookContext.Provider value={value}>{children}</NotebookContext.Provider>
}

/** Null outside of the provider: a component shown on its own has no stars or "+". */
export const useNotebook = () => useContext(NotebookContext)

/** The investigations an item is in. */
export const membersOf = (index: NotebookIndex | null, key: string | null): InvestigationRow[] =>
  index && key && Object.hasOwn(index.members, key) ? index.members[key].map((n) => index.investigations[n]) : []
