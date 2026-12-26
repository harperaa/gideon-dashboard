"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { LinkIcon, SearchIcon, XIcon } from "lucide-react"
import { AttackText } from "@/components/attack"
import { useT } from "@/components/i18n"
import { Input } from "@/components/ui/input"
import { GLOSSARY, GROUPS, PLACES, termAnchor } from "@/lib/docs/glossary"
import { PAGE_TEXT as P } from "@/lib/docs/guide"
import { searchGlossary } from "@/lib/docs/search"
import type { GlossaryEntry } from "@/lib/docs/types"

/** The id of the term a URL hash points to, if there is one. */
function hashTerm(): string | undefined {
  const hash = window.location.hash.slice(1)
  return GLOSSARY.find((e) => termAnchor(e.id) === hash)?.id
}

export function Glossary() {
  const t = useT()
  const [query, setQuery] = useState("")
  const [target, setTarget] = useState<{ id: string } | null>(null)
  const found = useMemo(() => searchGlossary(query), [query])

  // A link to a term that the search hides: show it. Also marks the term, for links that
  // don't reload the page.
  useEffect(() => {
    const follow = () => {
      const id = hashTerm()
      if (!id) return setTarget(null)
      setQuery("")
      setTarget({ id })
    }
    follow()
    window.addEventListener("hashchange", follow)
    return () => window.removeEventListener("hashchange", follow)
  }, [])
  useEffect(() => {
    if (!target) return
    const scroll = () => document.getElementById(termAnchor(target.id))?.scrollIntoView()
    scroll()
    if (typeof ResizeObserver === "undefined") return
    // The question box above it on narrow screens appears a moment later and moves it:
    // follow for a few seconds, until the reader takes over.
    const observer = new ResizeObserver(scroll)
    observer.observe(document.body)
    const stop = () => observer.disconnect()
    const timer = setTimeout(stop, 3000)
    const INPUT = ["wheel", "touchstart", "pointerdown", "keydown"] as const
    for (const type of INPUT) window.addEventListener(type, stop, { passive: true })
    return () => {
      stop()
      clearTimeout(timer)
      for (const type of INPUT) window.removeEventListener(type, stop)
    }
  }, [target])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-80">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            aria-label={t(P.search[0])}
            placeholder={t(P.searchHint[0])}
            className="pr-7 pl-8 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={t(P.clear[0])}
            >
              <XIcon className="size-3.5" />
            </button>
          )}
        </div>
        <p role="status" className="text-xs text-muted-foreground">
          {query.trim() ? t(P.matches[0], { n: found.length, total: GLOSSARY.length }) : t(P.count[0], { n: GLOSSARY.length })}
        </p>
      </div>
      {found.length === 0 && <p className="text-sm text-muted-foreground">{t(P.none[0])}</p>}
      {GROUPS.map((g) => {
        const entries = found.filter((e) => e.group === g.id)
        if (!entries.length) return null
        return (
          <section key={g.id} aria-labelledby={`group-${g.id}`} className="space-y-2">
            <h3 id={`group-${g.id}`} className="scroll-mt-20 pt-2 text-sm font-semibold">{t(g.title[0])}</h3>
            <div className="grid gap-2 lg:grid-cols-2">
              {entries.map((e) => <Entry key={e.id} entry={e} marked={target?.id === e.id} />)}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function Entry({ entry: e, marked }: { entry: GlossaryEntry; marked: boolean }) {
  const t = useT()
  const term = t(e.term[0])
  // Labels that only repeat the term say nothing new.
  const labels = [...new Set(e.labels.map((l) => t(l).trim()))].filter((l) => l && l.toLowerCase() !== term.toLowerCase())
  return (
    <article id={termAnchor(e.id)} data-marked={marked || undefined} className="group min-w-0 scroll-mt-20 space-y-1.5 rounded-lg border bg-card px-3 py-2.5 text-sm data-marked:border-chart-1 data-marked:ring-2 data-marked:ring-chart-1/30">
      <h4 className="flex items-center gap-1.5 font-medium">
        <span className="min-w-0 break-words">{term}</span>
        <a href={`#${termAnchor(e.id)}`} aria-label={t(P.permalink[0], { term })} className="rounded p-0.5 text-muted-foreground opacity-60 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100">
          <LinkIcon className="size-3.5" />
        </a>
      </h4>
      <p><AttackText text={t(e.def[0])} /></p>
      <p className="text-muted-foreground"><span className="font-medium text-foreground">{t(P.why[0])}</span> · <AttackText text={t(e.why[0])} /></p>
      <dl className="space-y-0.5 text-xs text-muted-foreground">
        <div>
          <dt className="inline font-medium">{t(P.where[0])}</dt>
          <dd className="inline">
            {e.places.map((id, i) => {
              const p = PLACES[id]
              return (
                <span key={id}>
                  {i === 0 ? " · " : ", "}
                  {p.href ? <Link href={p.href} className="underline decoration-border underline-offset-2 hover:text-foreground">{t(p.title[0])}</Link> : t(p.title[0])}
                </span>
              )
            })}
          </dd>
        </div>
        {labels.length > 0 && (
          <div>
            <dt className="inline font-medium">{t(P.labels[0])}</dt>
            <dd className="inline"> · {labels.join(", ")}</dd>
          </div>
        )}
      </dl>
    </article>
  )
}
