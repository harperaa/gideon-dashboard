"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { ExternalLinkIcon, HighlighterIcon, MessageSquareIcon, Trash2Icon } from "lucide-react"
import { AttackLabel } from "@/components/attack"
import { useT } from "@/components/i18n"
import { Printable } from "@/components/printable"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { plainMasks } from "@/lib/mask-ref"
import { COLOR_LABELS, piecesOf, runsOf, sameSpot, TEXT_GONE, textCheck, type Piece, type TextMark, type TextRange, type TextSpot } from "@/lib/notebook/marks"
import type { NotebookOp } from "@/lib/notebook/types"
import { cn } from "cn"
import { NoteForm } from "./note-form"

// Highlights and comments on a part of a text. Each text that can have them is drawn by
// MarkedText, in pieces that know where they are in the text as the server sent it. A selection
// is turned into such positions here, and the server turns those into ones in its own text.

/** Which record a text is in, and which of its texts it is. */
export interface Source {
  /** An item, an entry, or else the summary. */
  record: { key?: string; entry?: string }
  spot: TextSpot
  text: string
  /** Items that a note about this text refers to. */
  refs?: string[]
  /** Opens the page about the item, when a highlight leaves no text to click for that. */
  onOpen?: () => void
}

interface Selected {
  source: Source
  from: number
  to: number
}
/** What the popup is for: a selection, a highlight that was clicked, or writing a comment. */
type Popup = Selected & { mode: "select" | "menu" | "form"; anchor: Element | { getBoundingClientRect: () => DOMRect }; marks: TextMark[] }

interface MarkingApi {
  locked: boolean
  /** A click on a marked text. */
  press: (el: Element, source: Source, marks: TextMark[]) => void
  /** The comment to show; a new object each time. */
  shown: { comment: string } | null
  showComment: (comment: string) => void
  showText: (comment: string) => void
}
const MarkingContext = createContext<MarkingApi | null>(null)
export const useMarking = () => useContext(MarkingContext)

// What is behind the elements. Not in attributes: the values in it are attacker text.
const sources = new WeakMap<Element, Source>()
const pieces = new WeakMap<Element, Piece>()
const marked = new WeakMap<Element, TextMark[]>()

const TEXT = "[data-slot=record-text]"
const PIECE = "[data-slot=text-piece]"
const MARK = "[data-slot=text-mark]"
const TOOLBAR = "[data-slot=mark-toolbar]"

/** Scrolls to an element and points it out. */
function pointAt(el: HTMLElement) {
  el.scrollIntoView?.({ block: "center", behavior: "smooth" })
  el.classList.add("mark-flash")
  setTimeout(() => el.classList.remove("mark-flash"), 1800)
}

const elementOf = (n: Node) => (n instanceof Element ? n : n.parentElement)

/** The part of a record's text that is selected, or null when that is nothing, or more than one text. */
export function selectedText(): (Selected & { range: Range; root: Element }) | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  const root = [range.startContainer, range.endContainer].map((n) => elementOf(n)?.closest(TEXT)).find((e) => !!e)
  const source = root && sources.get(root)
  if (!source) return null
  let from = -1
  let to = -1
  let inside = ""
  for (const el of root.querySelectorAll(PIECE)) {
    const piece = pieces.get(el)
    const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = nodes.nextNode(); piece && node; node = nodes.nextNode()) {
      if (!range.intersectsNode(node)) continue
      const { data } = node as Text
      const a = node === range.startContainer ? range.startOffset : 0
      const b = node === range.endContainer ? range.endOffset : data.length
      if (b <= a) continue
      inside += data.slice(a, b)
      // A mask starts and ends with characters nobody sees. A selection that only has those is beside it.
      if (piece.kind === "mask" && (b <= 2 || a >= 2 + plainMasks(data).length)) continue
      if (from < 0) from = piece.kind === "plain" ? piece.from + a : piece.from
      to = piece.kind === "plain" ? piece.from + b : piece.to
    }
  }
  // Three clicks also select up to the start of what follows. Anything more is not about this text only.
  if (from < 0 || range.toString().trim() !== inside.trim()) return null
  while (from < to && /\s/.test(source.text[from])) from++
  while (to > from && /\s/.test(source.text[to - 1])) to--
  return to > from ? { source, from, to, range, root } : null
}

/** Whether a click ended a selection in the element. That is no click on what it is a link to. */
export function endsSelection(e: React.MouseEvent): boolean {
  const s = window.getSelection()
  return e.detail > 0 && !!s && !s.isCollapsed && s.rangeCount > 0 && s.getRangeAt(0).intersectsNode(e.currentTarget)
}

/**
 * Lets the texts inside be highlighted and commented on. `change` saves a change and says whether
 * that worked. A comment on an item goes to its thread, and one on another text is a note.
 */
export function Marking({ investigation, locked = false, change, children }: { investigation?: string; locked?: boolean; change: (op: NotebookOp) => Promise<boolean>; children: React.ReactNode }) {
  const [popup, setPopup] = useState<Popup | null>(null)
  const [shown, setShown] = useState<{ comment: string } | null>(null)
  const area = useRef<HTMLDivElement>(null)

  const showComment = useCallback((comment: string) => {
    setPopup(null)
    setShown({ comment })
  }, [])
  const showText = useCallback((comment: string) => {
    const el = [...(area.current?.querySelectorAll<HTMLElement>(MARK) ?? [])].find((e) => marked.get(e)?.some((m) => m.comment === comment))
    if (!el) return
    pointAt(el)
    el.focus({ preventScroll: true })
  }, [])
  const press = useCallback(
    (el: Element, source: Source, marks: TextMark[]) => {
      const highlight = marks.find((m) => m.id)
      const comment = marks.find((m) => m.comment)?.comment
      if (highlight && !locked) setPopup({ mode: "menu", anchor: el, source, from: highlight.from, to: highlight.to, marks })
      else if (comment) showComment(comment)
    },
    [locked, showComment],
  )

  useEffect(() => {
    if (locked) return
    let held = false // while the mouse still draws the selection
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      if (held) return
      const found = selectedText()
      const inArea = found && area.current?.contains(found.root)
      setPopup((now) => {
        if (now && now.mode !== "select") return now
        if (!inArea) return null
        if (now && now.source === found.source && now.from === found.from && now.to === found.to) return now
        // Not everything that shows a page can measure a range.
        const box = () => found.range.getBoundingClientRect?.() ?? found.root.getBoundingClientRect()
        return { mode: "select", anchor: { getBoundingClientRect: box }, source: found.source, from: found.from, to: found.to, marks: [] }
      })
    }
    // Waits for the end of it, and for the click on the toolbar: a tap takes the selection away first.
    const later = () => {
      clearTimeout(timer)
      timer = setTimeout(look, 250)
    }
    const down = (e: PointerEvent) => {
      if (e.pointerType !== "touch" && !(e.target instanceof Element && e.target.closest(TOOLBAR))) held = true
    }
    const up = () => {
      held = false
      later()
    }
    document.addEventListener("selectionchange", later)
    document.addEventListener("pointerdown", down, true)
    document.addEventListener("pointerup", up, true)
    document.addEventListener("pointercancel", up, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("selectionchange", later)
      document.removeEventListener("pointerdown", down, true)
      document.removeEventListener("pointerup", up, true)
      document.removeEventListener("pointercancel", up, true)
    }
  }, [locked])

  const api = useMemo(() => ({ locked, press, shown, showComment, showText }), [locked, press, shown, showComment, showText])
  return (
    <MarkingContext.Provider value={api}>
      <div ref={area} className="contents">{children}</div>
      {popup && !locked && <Toolbar popup={popup} setPopup={setPopup} investigation={investigation} change={change} showComment={showComment} />}
    </MarkingContext.Provider>
  )
}

/** Keys while a text is selected, for those who select with the keyboard: the toolbar is not next to the text in the order of Tab. */
const KEYS = { highlight: "h", comment: "c" } as const

function Toolbar({ popup, setPopup, investigation, change, showComment }: {
  popup: Popup
  setPopup: (p: Popup | null) => void
  investigation?: string
  change: (op: NotebookOp) => Promise<boolean>
  showComment: (comment: string) => void
}) {
  const t = useT()
  const { mode, source, from, to, marks, anchor } = popup
  const at = investigation === undefined ? {} : { investigation }
  const range = (): TextRange => ({ ...source.spot, from, to, check: textCheck(source.text) })
  const highlight = marks.find((m) => m.id)
  const comments = [...new Set(marks.flatMap((m) => m.comment ?? []))]
  const close = () => {
    if (mode !== "menu") window.getSelection()?.removeAllRanges()
    setPopup(null)
  }
  const paint = (color: number) => {
    close()
    void change(highlight ? { op: "recolor", ...at, ...source.record, mark: highlight.id!, color } : { op: "highlight", ...at, ...source.record, ...range(), color })
  }
  const write = () => setPopup({ ...popup, mode: "form" })
  const save = async (body: string) => {
    const { key, entry } = source.record
    const ok = await change(
      key !== undefined
        ? { op: "addComment", ...at, key, body, on: range() }
        : { op: "addEntry", investigation: investigation!, body, refs: source.refs ?? [], on: { ...range(), ...(entry === undefined ? {} : { entry }) } },
    )
    if (ok) setPopup(null)
    return ok
  }

  const keys = useRef({ paint, write })
  useEffect(() => {
    keys.current = { paint, write }
  })
  useEffect(() => {
    if (mode !== "select") return
    const press = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]"))) return
      const key = e.key.toLowerCase()
      if (key !== KEYS.highlight && key !== KEYS.comment) return
      e.preventDefault()
      if (key === KEYS.highlight) keys.current.paint(0)
      else keys.current.write()
    }
    document.addEventListener("keydown", press)
    return () => document.removeEventListener("keydown", press)
  }, [mode])

  return (
    <Popover
      open
      onOpenChange={(open, { reason }) => {
        // A comment that is being written is not lost by a click beside it.
        if (!open && !(mode === "form" && reason !== "escape-key")) setPopup(null)
      }}
    >
      <PopoverContent
        data-slot="mark-toolbar"
        anchor={anchor}
        sideOffset={8}
        initialFocus={mode === "select" ? false : undefined}
        aria-label={t(mode === "form" ? "评论这段文字" : "标记文字")}
        className={mode === "form" ? "w-80 space-y-2" : "flex w-auto flex-wrap items-center gap-1 p-1.5"}
      >
        {mode === "form" ? (
          <>
            <Quote text={source.text.slice(from, to)} />
            <NoteForm autoFocus label={t("写评论")} action={t("发表评论")} onSave={save} onCancel={() => setPopup(null)} />
          </>
        ) : (
          // The selection has to stay until the click is there.
          <div role="toolbar" aria-label={t("标记文字")} className="contents" onMouseDown={(e) => e.preventDefault()}>
            {!highlight && <Button type="button" size="xs" variant="ghost" aria-keyshortcuts={KEYS.highlight} title={KEYS.highlight.toUpperCase()} onClick={() => paint(0)}><HighlighterIcon /> {t("高亮")}</Button>}
            {COLOR_LABELS.map((name, color) => (
              <button
                key={color}
                type="button"
                aria-label={t("高亮：{color}", { color: t(name) })}
                title={t(name)}
                aria-pressed={highlight ? highlight.color === color : undefined}
                className={cn("size-6 rounded-full border border-foreground/30 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-8", COLORS[color], highlight?.color === color && "ring-2 ring-foreground")}
                onClick={() => paint(color)}
              />
            ))}
            <Button type="button" size="xs" variant="ghost" aria-keyshortcuts={highlight ? undefined : KEYS.comment} title={highlight ? undefined : KEYS.comment.toUpperCase()} onClick={write}><MessageSquareIcon /> {t("评论")}</Button>
            {comments.map((id, n) => (
              <Button key={id} type="button" size="xs" variant="ghost" onClick={() => showComment(id)}>{comments.length > 1 ? t("查看评论 {n}", { n: n + 1 }) : t("查看评论")}</Button>
            ))}
            {highlight && source.onOpen && <Button type="button" size="xs" variant="ghost" onClick={() => (setPopup(null), source.onOpen!())}><ExternalLinkIcon /> {t("打开此项")}</Button>}
            {highlight && (
              <Button type="button" size="xs" variant="ghost" onClick={() => (close(), void change({ op: "unhighlight", ...at, ...source.record, mark: highlight.id! }))}><Trash2Icon /> {t("移除高亮")}</Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

const COLORS = ["bg-mark-yellow", "bg-mark-green", "bg-mark-blue", "bg-mark-pink"]

function PieceView({ piece, inMark }: { piece: Piece; inMark: boolean }) {
  return (
    <span data-slot="text-piece" ref={(el) => void (el && pieces.set(el, piece))} {...(piece.kind === "escaped" ? { "data-escaped": "", className: inMark ? undefined : "text-muted-foreground" } : {})}>
      {/* In a marked text it is no button: that is what the text is itself. */}
      {piece.kind === "technique" && !inMark ? <AttackLabel id={piece.text} inText /> : piece.text}
    </span>
  )
}

/**
 * A text of a record with its marks. Drawn as Printable draws it, and with `techniques` as
 * AttackText does. `passive`: only drawn, inside a link or button that takes the clicks. `wrap`
 * makes a link of the text around the marks: a mark in a link would be a button in a button.
 */
export function MarkedText({ source, marks, multiline, techniques, passive = false, wrap = (text) => text }: {
  source: Source
  marks?: readonly TextMark[]
  multiline?: boolean
  techniques?: boolean
  passive?: boolean
  wrap?: (text: React.ReactNode, n: number) => React.ReactNode
}) {
  const t = useT()
  const marking = useMarking()
  const { text, spot } = source
  const runs = useMemo(() => runsOf(piecesOf(text, { multiline, techniques }), (marks ?? []).filter((m) => sameSpot(m, spot))), [text, spot, marks, multiline, techniques])
  let links = 0
  return (
    <span data-slot={passive ? undefined : "record-text"} ref={(el) => void (el && !passive && sources.set(el, source))}>
      {runs.map((run, i) => {
        const inner = run.pieces.map((p, n) => <PieceView key={n} piece={p} inMark={run.marks.length > 0} />)
        if (!run.marks.length) return <span key={i}>{passive ? inner : wrap(inner, links++)}</span>
        const highlight = run.marks.find((m) => m.id)
        const comment = run.marks.some((m) => m.comment)
        const look = cn("rounded-[3px] box-decoration-clone text-inherit", highlight ? [COLORS[highlight.color ?? 0], "text-foreground"] : "bg-transparent", comment && "border-b-2 border-dotted border-chart-1")
        const title = [highlight && t("高亮：{color}", { color: t(COLOR_LABELS[highlight.color ?? 0]) }), comment && t("有评论的文字")].filter(Boolean).join(" · ")
        if (passive || !marking || (marking.locked && !comment)) return <mark key={i} title={title} className={look}>{inner}</mark>
        return (
          <mark
            key={i}
            data-slot="text-mark"
            ref={(el) => void (el && marked.set(el, run.marks))}
            role="button"
            tabIndex={0}
            title={title}
            className={cn(look, "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring")}
            onClick={(e) => {
              e.stopPropagation()
              if (!endsSelection(e)) marking.press(e.currentTarget, source, run.marks)
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return
              e.preventDefault()
              e.stopPropagation()
              marking.press(e.currentTarget, source, run.marks)
            }}
          >
            {inner}
          </mark>
        )
      })}
    </span>
  )
}

function Quote({ text }: { text: string }) {
  return <blockquote className="line-clamp-3 border-l-2 border-chart-1 pl-2 font-mono text-xs break-all text-muted-foreground"><Printable text={text} /></blockquote>
}

/** The text that a comment is about, from the record as it is now. A click leads to it. */
export function CommentQuote({ comment, marks, textOf }: { comment: string; marks?: readonly TextMark[]; textOf: (spot: TextSpot) => string | undefined }) {
  const t = useT()
  const marking = useMarking()
  const mark = marks?.find((m) => m.comment === comment)
  if (!mark) return null
  if (mark.gone) return <p data-slot="comment-quote" className="text-xs text-muted-foreground italic">{t(TEXT_GONE)}</p>
  return (
    <button type="button" data-slot="comment-quote" title={t("查看这段文字")} className="block w-full rounded text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring" onClick={() => marking?.showText(comment)}>
      <Quote text={(textOf(mark) ?? "").slice(mark.from, mark.to)} />
    </button>
  )
}

/** For the element of a comment: brings it into view when its text was clicked. */
export function useArrival<E extends HTMLElement>(comment: string) {
  const ref = useRef<E>(null)
  const shown = useMarking()?.shown
  useEffect(() => {
    if (shown?.comment === comment && ref.current) pointAt(ref.current)
  }, [shown, comment])
  return ref
}
