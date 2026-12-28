// Highlights in the texts of the notebook, and the parts of a text that comments are about.
// Shared by the browser and /api/notebook. Where they are kept: src/lib/server/notebook/marks.ts.
//
// The browser only knows positions in the text as it was sent, which has masks in it. The
// server works them out for each answer, and turns those of a request back into its own.
import { refParts } from "@/lib/mask-ref"
import { escapeChar, isHidden } from "@/lib/printable"
import { splitTechniques } from "@/lib/attack/ids"
import { itemLabel, type Entry, type Investigation, type Item } from "./types"

/** The first is what a new highlight gets. */
export const MARK_COLORS = ["yellow", "green", "blue", "pink"] as const
export const COLOR_LABELS = ["黄色", "绿色", "蓝色", "粉色"] as const
/** Said beside a comment. */
export const TEXT_GONE = "此评论所针对的文字已更改"
export const isColor = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < MARK_COLORS.length

/** Highlights of one item, one note with answers, or one summary. */
export const MAX_HIGHLIGHTS = 50
/** Highlights and commented texts, all together. */
export const MAX_MARKS = 4000
export const MAX_MARKS_BYTES = 2 * 1024 * 1024

/** `text` is what an item shows as its name: its value or its title. */
export const MARK_FIELDS = ["text", "service", "question", "answer", "summary"] as const
export type MarkField = (typeof MARK_FIELDS)[number]

/** One text of a record. */
export interface TextSpot {
  field: MarkField
  /** Of an answer: its position. */
  n?: number
}

/** A selection, as the browser sends it. */
export interface TextRange extends TextSpot {
  from: number
  to: number
  /** textCheck of the text the positions are in, so that they are never used on another one. */
  check: number
}

/** A highlight (`id` and `color`), or the text that a comment is about (`comment`). */
export interface TextMark extends TextSpot {
  id?: string
  color?: number
  /** ID of the comment, or of the note that is one. */
  comment?: string
  /** In UTF-16 units of the text in the same answer. */
  from: number
  to: number
  /** The text is no longer the one the comment was on. There are no positions then. */
  gone?: true
}

/** A record with texts to mark: an item (without `inv` a bookmark), an entry, or else the summary of `inv`. */
export interface Place {
  inv?: Pick<Investigation, "id" | "summary" | "entries">
  item?: Item
  entry?: Entry
}

/** The text of a record in a field, or undefined when it has none. Browser and server have to agree on it. */
export function textAt({ inv, item, entry }: { inv?: { summary: string }; item?: Pick<Item, "type" | "value" | "snapshot">; entry?: Pick<Entry, "body" | "answers"> }, { field, n }: TextSpot): string | undefined {
  if (item) return field === "text" ? itemLabel(item.type, item.value, item.snapshot) : field === "service" ? item.snapshot.service : undefined
  if (entry) return !entry.answers ? undefined : field === "question" ? entry.body : field === "answer" && n !== undefined ? entry.answers[n]?.answer : undefined
  return field === "summary" ? inv?.summary : undefined
}

export const sameSpot = (a: TextSpot, b: TextSpot) => a.field === b.field && a.n === b.n

/** A short check of a text (FNV-1a). It only tells whether browser and server have the same one. */
export function textCheck(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return h >>> 0
}

// ---- Showing them ----

/** A piece of a text as it is drawn. */
export interface Piece {
  text: string
  /** Where it is in the source. */
  from: number
  to: number
  /** `plain` has the characters of the source, one for one. The others are marked as a whole. */
  kind: "plain" | "escaped" | "break" | "mask" | "technique"
}

function plainPieces(text: string, at: number, multiline: boolean, out: Piece[]) {
  let start = 0
  const flush = (end: number) => {
    if (end > start) out.push({ text: text.slice(start, end), from: at + start, to: at + end, kind: "plain" })
  }
  for (let i = 0; i < text.length; ) {
    const c = String.fromCodePoint(text.codePointAt(i)!)
    const crlf = multiline && c === "\r" && text[i + 1] === "\n"
    if (crlf || (isHidden(c) && !(multiline && (c === "\n" || c === "\t")))) {
      flush(i)
      const to = i + (crlf ? 2 : c.length)
      out.push({ text: crlf ? "\n" : escapeChar(c), from: at + i, to: at + to, kind: crlf ? "break" : "escaped" })
      start = i = to
    } else i += c.length
  }
  flush(text.length)
}

/** A text in the pieces that Printable and AttackText would draw, each with its place in the source. */
export function piecesOf(text: string, { multiline = false, techniques = false } = {}): Piece[] {
  const out: Piece[] = []
  let at = 0
  for (const part of techniques ? splitTechniques(text) : [{ text, id: false }]) {
    if (part.id) out.push({ text: part.text, from: at, to: (at += part.text.length), kind: "technique" })
    else {
      for (const p of refParts(part.text)) {
        if (p.id) out.push({ text: p.text, from: at, to: at + p.text.length, kind: "mask" })
        else plainPieces(p.text, at, multiline, out)
        at += p.text.length
      }
    }
  }
  return out
}

/** Neighbouring pieces with the same marks. */
export interface Run {
  marks: TextMark[]
  pieces: Piece[]
}

/** The pieces, cut where a mark starts or ends. */
export function runsOf(pieces: Piece[], marks: readonly TextMark[]): Run[] {
  const live = marks.filter((m) => !m.gone && m.to > m.from)
  const cuts = [...new Set(live.flatMap((m) => [m.from, m.to]))].sort((a, b) => a - b)
  const runs: Run[] = []
  const add = (piece: Piece) => {
    const on = live.filter((m) => m.from < piece.to && m.to > piece.from)
    const last = runs.at(-1)
    if (last && last.marks.length === on.length && last.marks.every((m, i) => m === on[i])) last.pieces.push(piece)
    else runs.push({ marks: on, pieces: [piece] })
  }
  for (const piece of pieces) {
    let from = piece.from
    // A name of a technique that is cut is no link, just text.
    if (piece.kind === "plain" || piece.kind === "technique") {
      for (const cut of cuts) {
        if (cut <= from || cut >= piece.to) continue
        add({ text: piece.text.slice(from - piece.from, cut - piece.from), from, to: cut, kind: "plain" })
        from = cut
      }
    }
    add(from === piece.from ? piece : { text: piece.text.slice(from - piece.from), from, to: piece.to, kind: "plain" })
  }
  return runs
}
