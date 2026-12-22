// Incremental Server-Sent Events parser (the WHATWG event-stream format): feed it
// decoded text in chunks of any size and it returns the complete messages so far.
// Lines end in LF, CRLF or CR, even when a CRLF is split across two chunks.

export interface SseMessage {
  event: string
  data: string
  id?: string
  retry?: number
}

/** A single line longer than this (without its end) is dropped, so a stream without line breaks can't grow memory. */
const MAX_LINE = 1024 * 1024

export class SseParser {
  private buf = ""
  private skipLF = false
  private overflow = false
  private data: string[] = []
  private event = ""
  private id: string | undefined
  private retry: number | undefined
  private lastId: string | undefined
  /** Comment lines seen (keepalives), for liveness only. */
  comments = 0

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
        this.buf = ""
        this.overflow = true
      }
    }
    return out
  }

  private line(raw: string, out: SseMessage[]) {
    // A leading byte-order mark on the first line is ignored.
    const line = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
    if (line === "") return this.dispatch(out)
    if (line.startsWith(":")) {
      this.comments++
      return
    }
    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    switch (field) {
      case "data":
        this.data.push(value)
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
    if (this.id !== undefined) this.lastId = this.id
    if (this.data.length) {
      const msg: SseMessage = { event: this.event || "message", data: this.data.join("\n") }
      if (this.lastId !== undefined) msg.id = this.lastId
      if (this.retry !== undefined) msg.retry = this.retry
      out.push(msg)
    }
    this.data = []
    this.event = ""
    this.id = undefined
    this.retry = undefined
  }
}
