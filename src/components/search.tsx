"use client"

// The global search: one query, kept in the URL as `q`, that filters every view.
// Pages read it with useSearchQuery() and pass it to their API calls (withSearch);
// SearchSync carries it across navigation, SearchBar / SearchChip edit and clear it.
import { useEffect, useState, useSyncExternalStore } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { SearchIcon, XIcon } from "lucide-react"
import { useT } from "@/components/i18n"
import { Input } from "@/components/ui/input"
import { MAX_QUERY, normalizeQuery } from "@/lib/search"

const listeners = new Set<() => void>()
// Read the URL once on load so the first data requests already carry the query.
let current = typeof window === "undefined" ? "" : normalizeQuery(new URLSearchParams(window.location.search).get("q"))

function setCurrent(q: string) {
  if (q === current) return
  current = q
  for (const cb of listeners) cb()
}

function subscribe(cb: () => void) {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** The active search query ("" when none). */
export function useSearchQuery(): string {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => "",
  )
}

/** Adds the search query to an API URL (unchanged when there is none). */
export function withSearch(url: string, q: string): string {
  if (!q) return url
  return `${url}${url.includes("?") ? "&" : "?"}${new URLSearchParams({ q })}`
}

type Router = ReturnType<typeof useRouter>

/** Sets (or with "" clears) the query and writes it to the current URL. */
function applyQuery(router: Router, q: string) {
  setCurrent(q) // before the URL changes, so SearchSync doesn't put the old one back
  const sp = new URLSearchParams(window.location.search)
  if (q) sp.set("q", q)
  else sp.delete("q")
  const s = sp.toString()
  router.replace(`${window.location.pathname}${s ? `?${s}` : ""}`, { scroll: false })
}

// When the last back/forward (popstate) happened, until SearchSync has seen the URL it led
// to. A stale one (a popstate that changed nothing SearchSync watches) is ignored.
let historyNavAt = 0
const HISTORY_NAV_WINDOW = 3_000
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    historyNavAt = Date.now()
  })
}

/**
 * Keeps the query and the URL in step. The URL is the source of truth: a `q` in it
 * (typed, shared, or from a link) wins, and back/forward to a URL without one clears the
 * search. Only a new navigation (a sidebar or drill-down link) to a URL without `q`
 * carries the active query over, by writing it into that URL.
 */
export function SearchSync() {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const hasQ = params.has("q")
  const urlQ = normalizeQuery(params.get("q"))
  const paramStr = params.toString()
  useEffect(() => {
    const fromHistory = Date.now() - historyNavAt < HISTORY_NAV_WINDOW
    historyNavAt = 0
    if (hasQ || fromHistory) {
      setCurrent(hasQ ? urlQ : "")
      return
    }
    if (current) {
      const sp = new URLSearchParams(paramStr)
      sp.set("q", current)
      router.replace(`${pathname}?${sp}`, { scroll: false })
    }
  }, [hasQ, urlQ, paramStr, pathname, router])
  return null
}

/** The header search field; applies what is typed after a 300 ms pause. */
export function SearchBar() {
  const t = useT()
  const router = useRouter()
  const q = useSearchQuery()
  const [text, setText] = useState(q)
  // Follow changes made elsewhere (chip cleared, link followed, back/forward).
  const [seen, setSeen] = useState(q)
  if (q !== seen) {
    setSeen(q)
    setText(q)
  }
  useEffect(() => {
    const next = normalizeQuery(text)
    if (next === q) return
    const timer = setTimeout(() => applyQuery(router, next), 300)
    return () => clearTimeout(timer)
  }, [text, q, router])

  return (
    <div role="search" className="relative w-36 sm:w-56 lg:w-72">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        value={text}
        maxLength={MAX_QUERY}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") applyQuery(router, normalizeQuery(text)) // no need to wait for the pause
          if (e.key === "Escape") {
            setText("")
            applyQuery(router, "")
          }
        }}
        placeholder={t("搜索 IP、主机名、UA、用户名…")}
        aria-label={t("全局搜索")}
        className="h-8 pr-7 pl-8 [&::-webkit-search-cancel-button]:hidden"
      />
      {text && (
        <button
          type="button"
          onClick={() => (setText(""), applyQuery(router, ""))}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={t("清除搜索")}
        >
          <XIcon className="size-3.5" />
        </button>
      )}
    </div>
  )
}

/** A visible reminder that every view is filtered, with a way to clear it. */
export function SearchChip() {
  const t = useT()
  const router = useRouter()
  const q = useSearchQuery()
  if (!q) return null
  return (
    <div className="flex items-center gap-2 border-t bg-muted/30 px-4 py-1.5 text-xs">
      <span className="shrink-0 text-muted-foreground">{t("所有视图仅显示匹配搜索的数据")}</span>
      <span className="inline-flex h-6 min-w-0 items-center gap-1 rounded-full border bg-background pr-0.5 pl-2.5">
        <SearchIcon className="size-3 shrink-0 text-muted-foreground" />
        <span className="truncate font-mono" title={q}>
          {q}
        </span>
        <button type="button" onClick={() => applyQuery(router, "")} className="rounded-full p-0.5 hover:bg-muted" aria-label={t("清除搜索")}>
          <XIcon className="size-3" />
        </button>
      </span>
    </div>
  )
}
