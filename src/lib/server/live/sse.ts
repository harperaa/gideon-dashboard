// Incremental Server-Sent Events parser (the WHATWG event-stream format): feed it
// decoded text in chunks of any size and it returns the complete messages so far.
// Lines end in LF, CRLF or CR, even when a CRLF is split across two chunks.
// Memory stays bounded: an over-long line, or an event whose data grows past the
// event cap before its blank line arrives, is discarded as it streams in.
import { MAX_LIVE_EVENT_BYTES } from "@/lib/live"

export interface SseMessage {
  event: string
  data: string
  id?: string
  retry?: number
}

/** A single line longer than this (without its end) is dropped: room for a full-size event plus its field name. */
export const MAX_LINE = MAX_LIVE_EVENT_BYTES + 1024
/** An event whose data lines add up to more than this many UTF-8 bytes is discarded. */
export const MAX_EVENT_DATA = MAX_LIVE_EVENT_BYTES

/** UTF-8 length of a string, without encoding it. */
function utf8Length(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4 // a surrogate pair
      i++
    } else n += 3
  }
  return n
}

export class SseParser {
  private buf = ""
  private skipLF = false
  private overflow = false
  private data: string[] = []
  /** UTF-8 bytes in `data`, counting the line breaks that will join it. */
  private dataBytes = 0
  /** The current event went over a limit: its lines are ignored until its blank line. */
  private discard = false
  private event = ""
  private id: string | undefined
  private retry: number | undefined
  private lastId: string | undefined
  /** Comment lines seen (keepalives), for liveness only. */
  comments = 0
  /** Events discarded for size (an over-long line or too much data). */
  discarded = 0

  /** Characters currently held for incomplete lines and events (bounded by MAX_LINE + MAX_EVENT_DATA). */
  get buffered(): number {
    return this.buf.length + this.data.reduce((n, d) => n + d.length, 0)
  }

  /** Parses `chunk` and returns the messages it completed. */
  push(chunk: string): SseMessage[] {
    const out: SseMessage[] = []
    let text = chunk
    if (this.skipLF) {
      if (text.startsWith("\n")) text = text.slice(1)
      this.skipLF = false
    }
    let start = 0
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      if (c !== 10 && c !== 13) continue
      const line = this.overflow ? null : this.buf + text.slice(start, i)
      this.buf = ""
      this.overflow = false
      if (line !== null) this.line(line, out)
      if (c === 13) {
        if (i + 1 < text.length) {
          if (text.charCodeAt(i + 1) === 10) i++
        } else this.skipLF = true // a CRLF split across chunks
      }
      start = i + 1
    }
    if (!this.overflow) {
      this.buf += text.slice(start)
      if (this.buf.length > MAX_LINE) {
        // The rest of this line is skipped, and the event it belongs to can't be whole.
        this.buf = ""
        this.overflow = true
        this.dropEvent()
      }
    }
    return out
  }

  private dropEvent() {
    this.discard = true
    this.data = []
    this.dataBytes = 0
  }

  private line(raw: string, out: SseMessage[]) {
    // A leading byte-order mark on the first line is ignored.
    const line = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
    if (line === "") return this.dispatch(out)
    if (line.startsWith(":")) {
      this.comments++
      return
    }
    if (this.discard) return
    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    switch (field) {
      case "data":
        this.dataBytes += utf8Length(value) + (this.data.length ? 1 : 0)
        if (this.dataBytes > MAX_EVENT_DATA) this.dropEvent()
        else this.data.push(value)
        break
      case "event":
        this.event = value
        break
      case "id":
        if (!value.includes("\0")) this.id = value
        break
      case "retry":
        if (/^\d+$/.test(value)) this.retry = Number(value)
        break
      default:
      // Unknown fields are ignored.
    }
  }

  private dispatch(out: SseMessage[]) {
    if (this.discard) {
      this.discarded++
      this.discard = false
    } else if (this.id !== undefined) this.lastId = this.id
    if (this.data.length) {
      const msg: SseMessage = { event: this.event || "message", data: this.data.join("\n") }
      if (this.lastId !== undefined) msg.id = this.lastId
      if (this.retry !== undefined) msg.retry = this.retry
      out.push(msg)
    }
    this.data = []
    this.dataBytes = 0
    this.event = ""
    this.id = undefined
    this.retry = undefined
  }
}
