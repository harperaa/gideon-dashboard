"use client"

import { Fragment, useRef, useState, useSyncExternalStore } from "react"
import { ExternalLinkIcon } from "lucide-react"
import { useT } from "@/components/i18n"
import { AddToInvestigation } from "@/components/notebook/add-to-investigation"
import { Printable } from "@/components/printable"
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { splitTechniques } from "@/lib/attack/ids"
import { valueItem } from "@/lib/notebook/items"
import { cn } from "cn"

// Every ATT&CK and ATLAS technique ID the dashboard shows goes through AttackLabel. IDs are
// untrusted (a model that read attacker input wrote them): one that isn't in the bundled data
// stays plain text, and names, texts and links come from that data only.

type Catalogue = typeof import("@/lib/attack/catalogue")

// The data is a chunk of its own, loaded once, when the first label is on the page.
let catalogue: Catalogue | null = null
let loading = false
const waiting = new Set<() => void>()
function subscribe(done: () => void) {
  waiting.add(done)
  if (!catalogue && !loading) {
    loading = true
    import("@/lib/attack/catalogue")
      .then((m) => {
        catalogue = m
        for (const f of waiting) f()
      })
      .catch(() => {}) // the IDs stay plain text; the next label tries again
      .finally(() => (loading = false))
  }
  return () => void waiting.delete(done)
}
/** The bundled ATT&CK and ATLAS data, or null until it is there. */
export const useCatalogue = (): Catalogue | null => useSyncExternalStore(subscribe, () => catalogue, () => null)

/** Events in the popup are React children of the label, which may be in a clickable row. */
const stop = (e: React.SyntheticEvent) => e.stopPropagation()

/**
 * AttackTerm with a "+" that puts the technique in an investigation: beside the ID, or for
 * one within a sentence in its popup.
 */
export function AttackLabel(props: { id: string; inText?: boolean; className?: string }) {
  const title = useCatalogue()?.findTechnique(props.id)?.fullName
  const add = <AddToInvestigation item={valueItem("technique", props.id, title ? { title } : undefined)} />
  return (
    <>
      <AttackTerm {...props} extra={props.inText && add} />
      {!props.inText && add}
    </>
  )
}

/**
 * A technique ID, with its name, tactics and description on hover, keyboard focus or tap, and
 * a link to its page on MITRE's site. The link can be reached with Tab. `inText` is for IDs
 * within a sentence: no note when it is unknown.
 */
function AttackTerm({ id, inText = false, className, extra }: { id: string; inText?: boolean; className?: string; extra?: React.ReactNode }) {
  const t = useT()
  const data = useCatalogue()
  const [open, setOpen] = useState(false)
  // Closing with the focus on the link gives it back to the label, which must not open it again.
  const popup = useRef<HTMLDivElement>(null)
  const returning = useRef(false)
  const technique = data?.findTechnique(id)

  if (!technique) {
    const info = data?.infoFor(id)
    return (
      <span data-slot="attack-unknown" className={cn("font-mono text-xs break-all", inText && "text-[length:inherit]", className)}>
        <Printable text={id} />
        {info && !inText && (
          <span className="font-sans text-[11px] text-muted-foreground"> ({t("不在内置的 {name} v{version} 中", { name: info.label, version: info.version })})</span>
        )}
      </span>
    )
  }
  const info = data!.infoFor(id)
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        returning.current = !next && !!popup.current?.contains(document.activeElement)
        setOpen(next)
      }}
    >
      <PopoverTrigger
        data-slot="attack-label"
        openOnHover
        delay={150}
        closeDelay={150}
        aria-label={`${technique.id} ${technique.fullName}`}
        onClick={stop}
        onFocus={(e) => {
          if (!returning.current && e.currentTarget.matches(":focus-visible")) setOpen(true)
          returning.current = false
        }}
        className={cn(
          "cursor-help rounded font-mono text-xs underline decoration-dotted decoration-muted-foreground/60 underline-offset-2 outline-none hover:text-chart-1 focus-visible:ring-2 focus-visible:ring-ring",
          inText && "text-[length:inherit]",
          className,
        )}
      >
        {technique.id}
      </PopoverTrigger>
      <PopoverContent ref={popup} data-slot="attack-tooltip" side="top" initialFocus={false} onClick={stop} className="w-80 space-y-2 text-left font-sans whitespace-normal">
        <PopoverTitle className="text-sm">
          <span className="font-mono text-xs text-muted-foreground">{technique.id}</span> <span lang="en">{technique.fullName}</span> {extra}
        </PopoverTitle>
        <p className="text-xs">
          <span className="text-muted-foreground">{t("战术")}: </span>
          <span lang="en">{technique.tactics.map((x) => x.name).join(", ")}</span>
        </p>
        <PopoverDescription lang="en" className="text-foreground">{technique.text}</PopoverDescription>
        <a href={technique.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded text-xs font-medium underline underline-offset-2 outline-none hover:text-chart-1 focus-visible:ring-2 focus-visible:ring-ring">
          {t("在 MITRE 网站上查看")} <ExternalLinkIcon aria-hidden className="size-3" />
        </a>
        <p lang="en" className="border-t pt-2 text-[10px] leading-snug text-muted-foreground">
          {info.name} v{info.version}. {info.notice}
        </p>
      </PopoverContent>
    </Popover>
  )
}

/** A list of technique IDs; past `max`, the rest are behind a button. */
export function AttackChips({ ids, max = Infinity, className }: { ids: readonly string[]; max?: number; className?: string }) {
  const t = useT()
  const [all, setAll] = useState(false)
  const shown = all ? ids : ids.slice(0, max)
  return (
    <ul className={cn("flex flex-wrap items-center gap-1", className)}>
      {shown.map((id, i) => (
        <li key={i} className="rounded-md border bg-muted/30 px-1.5 py-0.5 leading-none">
          <AttackLabel id={id} />
        </li>
      ))}
      {shown.length < ids.length && (
        <li>
          <button
            type="button"
            className="rounded px-1 text-xs text-muted-foreground tabular-nums hover:text-foreground"
            aria-label={t("再显示 {n} 项技术", { n: ids.length - shown.length })}
            onClick={(e) => {
              e.stopPropagation()
              setAll(true)
            }}
          >
            +{ids.length - shown.length}
          </button>
        </li>
      )}
    </ul>
  )
}

/** Text from the log or a model, escaped as by Printable, with the technique IDs in it as labels. */
export function AttackText({ text, multiline }: { text: string; multiline?: boolean }) {
  return splitTechniques(text).map((p, i) => <Fragment key={i}>{p.id ? <AttackLabel id={p.text} inText /> : <Printable text={p.text} multiline={multiline} />}</Fragment>)
}
